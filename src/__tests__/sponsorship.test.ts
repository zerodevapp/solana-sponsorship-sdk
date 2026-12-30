import { describe, it, expect, beforeEach, afterEach, mock } from "bun:test";
import {
  createSponsorshipRpc,
  sponsorTransaction,
  SponsorshipError,
  SponsorshipUnavailable,
  type SponsorshipResponse,
} from "../sponsorship";
import {
  blockhash,
  lamports,
  generateKeyPairSigner,
  createTransactionMessage,
  setTransactionMessageFeePayerSigner,
  createNoopSigner,
  appendTransactionMessageInstructions,
  setTransactionMessageLifetimeUsingBlockhash,
  partiallySignTransactionMessageWithSigners,
  getBase64EncodedWireTransaction,
  pipe,
} from "@solana/kit";
import { getTransferSolInstruction } from "@solana-program/system";

// --- Test constants ---
const TEST_ENDPOINT = "http://127.0.0.1:8080/devnet";
// System program address - valid 32-byte base58 Solana address
const TEST_FEE_PAYER = "11111111111111111111111111111111";
// 64 zero-bytes as base58 (64 leading '1's = 64 zero bytes in base58 encoding)
// Server returns signatures in base58 format via getSignatureFromTransaction
const MOCK_SIGNATURE_BASE58 = "1".repeat(64);

// --- Helpers ---
let originalFetch: typeof globalThis.fetch;

/**
 * Mocks globalThis.fetch to intercept JSON-RPC requests.
 * Returns different responses based on the `method` field in the request body.
 */
function mockFetchForRpc(responseMap: Record<string, unknown>) {
  const fetchMock = mock(
    async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse((init?.body as string) || "{}");
      const method = body.method;
      const result = responseMap[method];

      if (result === undefined) {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            error: {
              code: -32601,
              message: `Method not found: ${method}`,
            },
          })
        );
      }

      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result,
        })
      );
    }
  );

  globalThis.fetch = fetchMock as typeof fetch;
  return fetchMock;
}

/**
 * Creates a real Transaction object for testing using @solana/kit.
 * Uses a noop signer for the fee payer (matching the real sponsorship flow)
 * and a generated keypair as the transaction source.
 *
 * Returns both the transaction and the fee payer address, since the fee payer
 * must be a unique address (not a program address like the system program).
 */
async function createTestTransaction() {
  const signer = await generateKeyPairSigner();
  // Generate a separate keypair for the fee payer to avoid address conflicts
  // with invoked programs (e.g. system program can't be both invoked and fee payer)
  const feePayerKeypair = await generateKeyPairSigner();
  const feePayerAddr = feePayerKeypair.address;
  const feePayerSigner = createNoopSigner(feePayerAddr);

  const message = pipe(
    createTransactionMessage({ version: "legacy" }),
    (m) => setTransactionMessageFeePayerSigner(feePayerSigner, m),
    (m) =>
      appendTransactionMessageInstructions(
        [
          getTransferSolInstruction({
            source: signer,
            destination: signer.address,
            amount: lamports(0n),
          }),
        ],
        m
      ),
    (m) =>
      setTransactionMessageLifetimeUsingBlockhash(
        {
          blockhash: blockhash(
            "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi"
          ),
          lastValidBlockHeight: 100n,
        },
        m
      )
  );

  const tx = await partiallySignTransactionMessageWithSigners(message);
  return { tx, feePayerAddress: feePayerAddr };
}

// --- Tests ---
describe("solana-sponsorship-sdk", () => {
  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  // =========================================================================
  // createSponsorshipRpc
  // =========================================================================
  describe("createSponsorshipRpc", () => {
    it("returns an RPC client with getFeePayer and requestSponsorship methods", () => {
      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT, mode: "sign-only" });
      expect(rpc).toBeDefined();
      expect(typeof rpc.getFeePayer).toBe("function");
      expect(typeof rpc.requestSponsorship).toBe("function");
    });

    it("getFeePayer returns a pending request with send()", () => {
      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT, mode: "sign-only" });
      const pending = rpc.getFeePayer();
      expect(typeof pending.send).toBe("function");
    });

    it("requestSponsorship returns a pending request with send()", () => {
      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT, mode: "sign-only" });
      const pending = rpc.requestSponsorship([
        "dGVzdA==" as any, // "test" in base64
      ]);
      expect(typeof pending.send).toBe("function");
    });
  });

  // =========================================================================
  // RPC Protocol: getFeePayer
  // =========================================================================
  describe("getFeePayer (via RPC)", () => {
    it("sends zd_getFeePayer JSON-RPC request and returns the address", async () => {
      const fetchMock = mockFetchForRpc({
        zd_getFeePayer: { feePayer: TEST_FEE_PAYER },
      });

      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT, mode: "sign-only" });
      const result = await rpc.getFeePayer().send();

      // Should return the fee payer address
      expect(result).toBe(TEST_FEE_PAYER);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Verify the JSON-RPC request payload
      const callArgs = fetchMock.mock.calls[0] as [RequestInfo | URL, RequestInit];
      const body = JSON.parse(callArgs[1].body as string);
      expect(body.method).toBe("zd_getFeePayer");
      expect(body.params).toEqual([]);
      expect(body.jsonrpc).toBe("2.0");
      expect(body.id).toBeDefined();
    });

    it("sends request to the configured endpoint URL", async () => {
      const fetchMock = mockFetchForRpc({
        zd_getFeePayer: { feePayer: TEST_FEE_PAYER },
      });

      const customEndpoint = "http://custom-server:9090/mainnet";
      const rpc = createSponsorshipRpc({ endpoint: customEndpoint });
      await rpc.getFeePayer().send();

      const callArgs = fetchMock.mock.calls[0] as [RequestInfo | URL, RequestInit];
      expect(callArgs[0].toString()).toBe(customEndpoint);
    });
  });

  // =========================================================================
  // RPC Protocol: requestSponsorship
  // =========================================================================
  describe("requestSponsorship (via RPC)", () => {
    it("sends zd_sponsorSolanaTransaction with the encoded transaction", async () => {
      const mockResponse: SponsorshipResponse = {
        signature: MOCK_SIGNATURE_BASE58,
        feePayer: TEST_FEE_PAYER,
        feeLamports: 5000,
        signedTransaction: "encodedResponse" as any,
      };

      const fetchMock = mockFetchForRpc({
        zd_sponsorSolanaTransaction: mockResponse,
      });

      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT, mode: "sign-only" });
      const result = await rpc
        .requestSponsorship(["dGVzdEJhc2U2NA==" as any])
        .send();

      expect(result).toEqual(mockResponse);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Verify the request includes the encoded tx as params
      const callArgs = fetchMock.mock.calls[0] as [RequestInfo | URL, RequestInit];
      const body = JSON.parse(callArgs[1].body as string);
      expect(body.method).toBe("zd_sponsorSolanaTransaction");
      expect(body.params).toEqual(["dGVzdEJhc2U2NA=="]);
    });

    it("returns the full sponsorship response with signature, feePayer, feeLamports, signedTransaction", async () => {
      const mockResponse: SponsorshipResponse = {
        signature: MOCK_SIGNATURE_BASE58,
        feePayer: TEST_FEE_PAYER,
        feeLamports: 5000,
        signedTransaction: "base64WireTransaction" as any,
      };

      mockFetchForRpc({
        zd_sponsorSolanaTransaction: mockResponse,
      });

      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT, mode: "sign-only" });
      const result = await rpc.requestSponsorship(["tx" as any]).send();

      expect(result.signature).toBe(MOCK_SIGNATURE_BASE58);
      expect(result.feePayer).toBe(TEST_FEE_PAYER);
      expect(result.feeLamports).toBe(5000);
      expect(result.signedTransaction).toBe("base64WireTransaction");
    });

    it("rejects a response from the other deployment mode", async () => {
      const signed = {
        signature: MOCK_SIGNATURE_BASE58,
        feePayer: TEST_FEE_PAYER,
        feeLamports: 5000,
        signedTransaction: "base64WireTransaction",
      };
      mockFetchForRpc({ zd_sponsorSolanaTransaction: signed });
      const legacy = createSponsorshipRpc({ endpoint: TEST_ENDPOINT, mode: "legacy-broadcast" });
      await expect(legacy.requestSponsorship(["tx" as any]).send()).rejects.toThrow(/legacy-broadcast deployment/);

      const old = {
        signature: MOCK_SIGNATURE_BASE58,
        feePayer: TEST_FEE_PAYER,
        fee: 5000,
        message: "base64WireTransaction",
      };
      mockFetchForRpc({ zd_sponsorSolanaTransaction: old });
      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT, mode: "sign-only" });
      await expect(rpc.requestSponsorship(["tx" as any]).send()).rejects.toThrow(/sign-only deployment/);
    });

    it("accepts the deployed legacy response with just the signature and payer", async () => {
      const result = { signature: MOCK_SIGNATURE_BASE58, feePayer: TEST_FEE_PAYER };
      mockFetchForRpc({ zd_sponsorSolanaTransaction: result });
      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT });
      const { tx } = await createTestTransaction();
      expect(await sponsorTransaction(rpc, tx)).toEqual(result);
    });

    it.each([[-32007, SponsorshipUnavailable], [-32003, SponsorshipError]] as const)(
      "distinguishes fee-only upstream loss from policy refusal (%s)",
      async (code, errorType) => {
        globalThis.fetch = mock(async () => new Response(JSON.stringify({
          jsonrpc: "2.0", id: "1", error: { code, message: "fee-only request failed" },
        }))) as typeof fetch;
        const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT, mode: "sign-only" });
        const { tx } = await createTestTransaction();
        await expect(sponsorTransaction(rpc, tx)).rejects.toBeInstanceOf(errorType);
      },
    );
  });

  // =========================================================================
  // sponsorTransaction
  // =========================================================================
  describe("sponsorTransaction", () => {
    it("encodes the transaction, calls the server, and returns the SponsorshipResponse", async () => {
      const { tx, feePayerAddress } = await createTestTransaction();
      const encodedTx = getBase64EncodedWireTransaction(tx);

      const fetchMock = mockFetchForRpc({
        zd_sponsorSolanaTransaction: {
          signature: MOCK_SIGNATURE_BASE58,
          feePayer: feePayerAddress,
          feeLamports: 5000,
          signedTransaction: encodedTx,
        },
      });

      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT, mode: "sign-only" });
      const result = await sponsorTransaction(rpc, tx);

      // Should have called the server
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Verify the request sent the encoded transaction
      const callArgs = fetchMock.mock.calls[0] as [RequestInfo | URL, RequestInit];
      const body = JSON.parse(callArgs[1].body as string);
      expect(body.params).toEqual([encodedTx]);

      // Result should be a SponsorshipResponse
      expect(result.signature).toBe(MOCK_SIGNATURE_BASE58);
      expect(result.feePayer).toBe(feePayerAddress);
      expect(result.feeLamports).toBe(5000);
      expect(result.signedTransaction).toBe(encodedTx);
    });

    it("does not mutate the original transaction object", async () => {
      const { tx, feePayerAddress } = await createTestTransaction();
      const originalSignatureKeys = Object.keys(tx.signatures);

      mockFetchForRpc({
        zd_sponsorSolanaTransaction: {
          signature: MOCK_SIGNATURE_BASE58,
          feePayer: feePayerAddress,
          feeLamports: 5000,
          signedTransaction: getBase64EncodedWireTransaction(tx),
        },
      });

      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT, mode: "sign-only" });
      await sponsorTransaction(rpc, tx);

      // Original should be unchanged
      expect(Object.keys(tx.signatures)).toEqual(originalSignatureKeys);
    });
  });

  // =========================================================================
  // Error handling
  // =========================================================================
  describe("error handling", () => {
    it("throws SponsorshipError when server returns a JSON-RPC error object", async () => {
      globalThis.fetch = mock(async () => {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: "1",
            error: { code: -32603, message: "Internal error" },
          })
        );
      }) as typeof fetch;

      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT, mode: "sign-only" });

      try {
        await rpc.getFeePayer().send();
        throw new Error("Expected getFeePayer to throw");
      } catch (error) {
        expect(error).toBeInstanceOf(SponsorshipError);
        expect((error as SponsorshipError).code).toBe(-32603);
        expect((error as SponsorshipError).message).toBe("Internal error");
      }
    });

    it("normalizes plain string JSON-RPC errors into SponsorshipError", async () => {
      const { tx } = await createTestTransaction();

      globalThis.fetch = mock(async () => {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: "1",
            error: "policy check failed",
          }),
          { status: 403 }
        );
      }) as typeof fetch;

      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT, mode: "sign-only" });

      try {
        await sponsorTransaction(rpc, tx);
        throw new Error("Expected sponsorTransaction to throw");
      } catch (error) {
        expect(error).toBeInstanceOf(SponsorshipError);
        expect((error as SponsorshipError).code).toBe(-1);
        expect((error as SponsorshipError).message).toBe("policy check failed");
      }
    });

    it("throws when network request fails", async () => {
      globalThis.fetch = mock(async () => {
        throw new Error("Network error");
      }) as typeof fetch;

      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT, mode: "sign-only" });

      await expect(rpc.getFeePayer().send()).rejects.toThrow();
    });

    it("throws when server returns a non-JSON error body", async () => {
      globalThis.fetch = mock(async () => {
        return new Response("Internal Server Error", { status: 500 });
      }) as typeof fetch;

      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT, mode: "sign-only" });

      await expect(rpc.getFeePayer().send()).rejects.toThrow();
    });
  });
});
