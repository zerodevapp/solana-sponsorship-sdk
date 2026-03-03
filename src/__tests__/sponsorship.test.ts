import { describe, it, expect, beforeEach, afterEach, mock } from "bun:test";
import {
  createSponsorshipRpc,
  estimateSponsorCost,
  sponsorTransaction,
  setTransactionMessageSponsorFeePayer,
  setTransactionMessageSponsorFeePayerNoopSigner,
  type SponsorshipResponse,
  type EstimateCostResponse,
} from "../sponsorship";
import {
  address,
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
    it("returns an RPC client with getFeePayer, requestSponsorship, and estimateSponsorCost methods", () => {
      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT });
      expect(rpc).toBeDefined();
      expect(typeof rpc.getFeePayer).toBe("function");
      expect(typeof rpc.requestSponsorship).toBe("function");
      expect(typeof rpc.estimateSponsorCost).toBe("function");
    });

    it("getFeePayer returns a pending request with send()", () => {
      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT });
      const pending = rpc.getFeePayer();
      expect(typeof pending.send).toBe("function");
    });

    it("requestSponsorship returns a pending request with send()", () => {
      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT });
      const pending = rpc.requestSponsorship([
        "dGVzdA==" as any, // "test" in base64
      ]);
      expect(typeof pending.send).toBe("function");
    });

    it("estimateSponsorCost returns a pending request with send()", () => {
      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT });
      const pending = rpc.estimateSponsorCost([
        "dGVzdA==" as any,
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

      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT });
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
        fee: 5000,
        message: "encodedResponse" as any,
      };

      const fetchMock = mockFetchForRpc({
        zd_sponsorSolanaTransaction: mockResponse,
      });

      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT });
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

    it("returns the full sponsorship response with signature, feePayer, fee, message", async () => {
      const mockResponse: SponsorshipResponse = {
        signature: MOCK_SIGNATURE_BASE58,
        feePayer: TEST_FEE_PAYER,
        fee: 5000,
        message: "base64WireTransaction" as any,
      };

      mockFetchForRpc({
        zd_sponsorSolanaTransaction: mockResponse,
      });

      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT });
      const result = await rpc.requestSponsorship(["tx" as any]).send();

      expect(result.signature).toBe(MOCK_SIGNATURE_BASE58);
      expect(result.feePayer).toBe(TEST_FEE_PAYER);
      expect(result.fee).toBe(5000);
      expect(result.message).toBe("base64WireTransaction");
    });
  });

  // =========================================================================
  // sponsorTransaction
  // =========================================================================
  describe("sponsorTransaction", () => {
    it("encodes the transaction, calls the server, and merges the sponsor signature", async () => {
      const { tx, feePayerAddress } = await createTestTransaction();
      const encodedTx = getBase64EncodedWireTransaction(tx);

      const fetchMock = mockFetchForRpc({
        zd_sponsorSolanaTransaction: {
          signature: MOCK_SIGNATURE_BASE58,
          feePayer: feePayerAddress,
          fee: 5000,
          message: encodedTx,
        },
      });

      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT });
      const result = await sponsorTransaction(rpc, tx);

      // Should have called the server
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Verify the request sent the encoded transaction
      const callArgs = fetchMock.mock.calls[0] as [RequestInfo | URL, RequestInit];
      const body = JSON.parse(callArgs[1].body as string);
      expect(body.params).toEqual([encodedTx]);

      // The sponsor's signature should be present in the result
      expect(result.signatures[feePayerAddress]).toBeDefined();
      expect(result.signatures[feePayerAddress]).not.toBeNull();
    });

    it("sponsor signature is a Uint8Array of correct length", async () => {
      const { tx, feePayerAddress } = await createTestTransaction();

      mockFetchForRpc({
        zd_sponsorSolanaTransaction: {
          signature: MOCK_SIGNATURE_BASE58,
          feePayer: feePayerAddress,
          fee: 5000,
          message: getBase64EncodedWireTransaction(tx),
        },
      });

      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT });
      const result = await sponsorTransaction(rpc, tx);

      const sig = result.signatures[feePayerAddress];
      expect(sig).toBeInstanceOf(Uint8Array);
      expect((sig as Uint8Array).length).toBe(64);
    });

    it("preserves existing signatures from the original transaction", async () => {
      const { tx, feePayerAddress } = await createTestTransaction();
      const existingSignerAddresses = Object.keys(tx.signatures);

      mockFetchForRpc({
        zd_sponsorSolanaTransaction: {
          signature: MOCK_SIGNATURE_BASE58,
          feePayer: feePayerAddress,
          fee: 5000,
          message: getBase64EncodedWireTransaction(tx),
        },
      });

      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT });
      const result = await sponsorTransaction(rpc, tx);

      // All original signer addresses should still exist in the result
      for (const addr of existingSignerAddresses) {
        expect(addr in result.signatures).toBe(true);
      }
    });

    it("does not mutate the original transaction object", async () => {
      const { tx, feePayerAddress } = await createTestTransaction();
      const originalSignatureKeys = Object.keys(tx.signatures);

      mockFetchForRpc({
        zd_sponsorSolanaTransaction: {
          signature: MOCK_SIGNATURE_BASE58,
          feePayer: feePayerAddress,
          fee: 5000,
          message: getBase64EncodedWireTransaction(tx),
        },
      });

      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT });
      const result = await sponsorTransaction(rpc, tx);

      // Result should be a different object reference
      expect(result).not.toBe(tx);
      expect(result.signatures).not.toBe(tx.signatures);

      // Original should be unchanged
      expect(Object.keys(tx.signatures)).toEqual(originalSignatureKeys);
    });

    it("returns frozen signatures (immutable)", async () => {
      const { tx, feePayerAddress } = await createTestTransaction();

      mockFetchForRpc({
        zd_sponsorSolanaTransaction: {
          signature: MOCK_SIGNATURE_BASE58,
          feePayer: feePayerAddress,
          fee: 5000,
          message: getBase64EncodedWireTransaction(tx),
        },
      });

      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT });
      const result = await sponsorTransaction(rpc, tx);

      expect(Object.isFrozen(result.signatures)).toBe(true);
    });
  });

  // =========================================================================
  // setTransactionMessageSponsorFeePayer
  // =========================================================================
  describe("setTransactionMessageSponsorFeePayer", () => {
    it("fetches fee payer from server and sets it on the message", async () => {
      mockFetchForRpc({
        zd_getFeePayer: { feePayer: TEST_FEE_PAYER },
      });

      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT });
      const message = createTransactionMessage({ version: "legacy" });

      const result = await setTransactionMessageSponsorFeePayer(rpc, message);

      expect(result.feePayer).toBe(address(TEST_FEE_PAYER));
    });

    it("preserves existing message properties (version, instructions)", async () => {
      mockFetchForRpc({
        zd_getFeePayer: { feePayer: TEST_FEE_PAYER },
      });

      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT });
      const message = createTransactionMessage({ version: "legacy" });

      const result = await setTransactionMessageSponsorFeePayer(rpc, message);

      expect(result.version).toBe("legacy");
      expect(result.instructions).toEqual([]);
    });

    it("does not mutate the original message", async () => {
      mockFetchForRpc({
        zd_getFeePayer: { feePayer: TEST_FEE_PAYER },
      });

      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT });
      const message = createTransactionMessage({ version: "legacy" });

      const result = await setTransactionMessageSponsorFeePayer(rpc, message);

      // Original message should not have feePayer
      expect((message as any).feePayer).toBeUndefined();
      // Result should be a different reference
      expect(result).not.toBe(message);
    });
  });

  // =========================================================================
  // setTransactionMessageSponsorFeePayerNoopSigner
  // =========================================================================
  describe("setTransactionMessageSponsorFeePayerNoopSigner", () => {
    it("fetches fee payer and creates a noop signer with correct address", async () => {
      mockFetchForRpc({
        zd_getFeePayer: { feePayer: TEST_FEE_PAYER },
      });

      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT });
      const message = createTransactionMessage({ version: "legacy" });

      const result =
        await setTransactionMessageSponsorFeePayerNoopSigner(rpc, message);

      // feePayer is set to the address
      expect(result.feePayer).toBe(address(TEST_FEE_PAYER));
      // feePayerSigner is set and has the correct address
      expect(result.feePayerSigner).toBeDefined();
      expect(result.feePayerSigner.address).toBe(address(TEST_FEE_PAYER));
    });

    it("noop signer has signMessages and signTransactions methods", async () => {
      mockFetchForRpc({
        zd_getFeePayer: { feePayer: TEST_FEE_PAYER },
      });

      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT });
      const message = createTransactionMessage({ version: "legacy" });

      const result =
        await setTransactionMessageSponsorFeePayerNoopSigner(rpc, message);

      expect(typeof result.feePayerSigner.signMessages).toBe("function");
      expect(typeof result.feePayerSigner.signTransactions).toBe("function");
    });

    it("preserves existing message properties", async () => {
      mockFetchForRpc({
        zd_getFeePayer: { feePayer: TEST_FEE_PAYER },
      });

      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT });
      const message = createTransactionMessage({ version: "legacy" });

      const result =
        await setTransactionMessageSponsorFeePayerNoopSigner(rpc, message);

      expect(result.version).toBe("legacy");
      expect(result.instructions).toEqual([]);
    });

    it("does not mutate the original message", async () => {
      mockFetchForRpc({
        zd_getFeePayer: { feePayer: TEST_FEE_PAYER },
      });

      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT });
      const message = createTransactionMessage({ version: "legacy" });

      const result =
        await setTransactionMessageSponsorFeePayerNoopSigner(rpc, message);

      expect((message as any).feePayer).toBeUndefined();
      expect((message as any).feePayerSigner).toBeUndefined();
      expect(result).not.toBe(message);
    });
  });

  // =========================================================================
  // RPC Protocol: estimateSponsorCost
  // =========================================================================
  describe("estimateSponsorCost (via RPC)", () => {
    it("sends zd_estimateSponsorCost with the encoded transaction", async () => {
      const mockResponse: EstimateCostResponse = { totalCost: 5000 };

      const fetchMock = mockFetchForRpc({
        zd_estimateSponsorCost: mockResponse,
      });

      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT });
      const result = await rpc
        .estimateSponsorCost(["dGVzdEJhc2U2NA==" as any])
        .send();

      expect(result).toEqual(mockResponse);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const callArgs = fetchMock.mock.calls[0] as [RequestInfo | URL, RequestInit];
      const body = JSON.parse(callArgs[1].body as string);
      expect(body.method).toBe("zd_estimateSponsorCost");
      expect(body.params).toEqual(["dGVzdEJhc2U2NA=="]);
      expect(body.jsonrpc).toBe("2.0");
    });

    it("returns the totalCost field", async () => {
      mockFetchForRpc({
        zd_estimateSponsorCost: { totalCost: 2_044_280 },
      });

      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT });
      const result = await rpc.estimateSponsorCost(["tx" as any]).send();

      expect(result.totalCost).toBe(2_044_280);
    });
  });

  // =========================================================================
  // estimateSponsorCost (function)
  // =========================================================================
  describe("estimateSponsorCost", () => {
    it("encodes the transaction and calls the server", async () => {
      const { tx } = await createTestTransaction();
      const encodedTx = getBase64EncodedWireTransaction(tx);

      const fetchMock = mockFetchForRpc({
        zd_estimateSponsorCost: { totalCost: 5000 },
      });

      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT });
      const result = await estimateSponsorCost(rpc, tx);

      expect(fetchMock).toHaveBeenCalledTimes(1);

      const callArgs = fetchMock.mock.calls[0] as [RequestInfo | URL, RequestInit];
      const body = JSON.parse(callArgs[1].body as string);
      expect(body.method).toBe("zd_estimateSponsorCost");
      expect(body.params).toEqual([encodedTx]);
    });

    it("returns the EstimateCostResponse with totalCost", async () => {
      const { tx } = await createTestTransaction();

      mockFetchForRpc({
        zd_estimateSponsorCost: { totalCost: 2_044_280 },
      });

      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT });
      const result = await estimateSponsorCost(rpc, tx);

      expect(result.totalCost).toBe(2_044_280);
    });

    it("throws SponsorshipError when server returns an error", async () => {
      const { tx } = await createTestTransaction();

      globalThis.fetch = mock(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse((init?.body as string) || "{}");
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            error: {
              code: -32002,
              message: "Transaction simulation failed",
            },
          })
        );
      }) as typeof fetch;

      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT });
      await expect(estimateSponsorCost(rpc, tx)).rejects.toThrow(
        "Transaction simulation failed"
      );
    });
  });

  // =========================================================================
  // Error handling
  // =========================================================================
  describe("error handling", () => {
    it("throws when server returns a JSON-RPC error response", async () => {
      globalThis.fetch = mock(async () => {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: "1",
            error: { code: -32603, message: "Internal error" },
          })
        );
      }) as typeof fetch;

      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT });

      // The proxy accesses response.result which will be undefined,
      // causing a TypeError when accessing .feePayer on undefined
      await expect(rpc.getFeePayer().send()).rejects.toThrow();
    });

    it("throws when network request fails", async () => {
      globalThis.fetch = mock(async () => {
        throw new Error("Network error");
      }) as typeof fetch;

      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT });

      await expect(rpc.getFeePayer().send()).rejects.toThrow();
    });

    it("throws when server returns non-200 HTTP status", async () => {
      globalThis.fetch = mock(async () => {
        return new Response("Internal Server Error", { status: 500 });
      }) as typeof fetch;

      const rpc = createSponsorshipRpc({ endpoint: TEST_ENDPOINT });

      await expect(rpc.getFeePayer().send()).rejects.toThrow();
    });
  });
});
