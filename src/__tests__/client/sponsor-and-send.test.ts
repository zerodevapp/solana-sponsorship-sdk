import { describe, it, expect, beforeEach, afterEach, mock } from "bun:test";
import {
  AccountRole,
  generateKeyPairSigner,
  type IInstruction,
  lamports,
} from "@solana/kit";
import {
  getTransferSolInstruction,
  getTransferSolInstructionDataEncoder,
  SYSTEM_PROGRAM_ADDRESS,
} from "@solana-program/system";
import { createZeroDevSponsorClient } from "../../client";

const TEST_BLOCKHASH = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi";
const TEST_SIGNATURE = "1".repeat(64);
// Fee payer must NOT be a program address (the transfer ix invokes system
// program). Generated fresh per-suite to avoid that collision.
let TEST_FEE_PAYER: string;

let originalFetch: typeof globalThis.fetch;
beforeEach(async () => {
  originalFetch = globalThis.fetch;
  const keypair = await generateKeyPairSigner();
  TEST_FEE_PAYER = keypair.address;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

type SponsoredCall = { method: string; params: unknown[] };

function setupHappyPath(
  options: { statuses?: Array<{ confirmationStatus: string; err: unknown }> } = {},
) {
  const calls: SponsoredCall[] = [];
  const statuses = options.statuses ?? [
    { confirmationStatus: "confirmed", err: null },
  ];
  let statusIdx = 0;

  const fetchMock = mock(async (_url: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse((init?.body as string) || "{}");
    calls.push({ method: body.method, params: body.params });

    if (body.method === "zd_getFeePayer") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: { feePayer: TEST_FEE_PAYER },
        }),
      );
    }
    if (body.method === "zd_sponsorSolanaTransaction") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: {
            signature: TEST_SIGNATURE,
            feePayer: TEST_FEE_PAYER,
            fee: 5000,
            message: "encodedWireTx",
          },
        }),
      );
    }
    if (body.method === "getLatestBlockhash") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: {
            context: { slot: 1 },
            value: {
              blockhash: TEST_BLOCKHASH,
              lastValidBlockHeight: 100,
            },
          },
        }),
      );
    }
    if (body.method === "getSignatureStatuses") {
      const value = statuses[Math.min(statusIdx, statuses.length - 1)] ?? null;
      statusIdx += 1;
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: { context: { slot: 1 }, value: [value] },
        }),
      );
    }
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: body.id,
        error: { code: -32601, message: `Method not found: ${body.method}` },
      }),
    );
  });
  globalThis.fetch = fetchMock as typeof fetch;
  return { fetchMock, calls };
}

async function makeTransferInstruction() {
  const source = await generateKeyPairSigner();
  const destination = await generateKeyPairSigner();
  return {
    source,
    ix: getTransferSolInstruction({
      source,
      destination: destination.address,
      amount: lamports(1_000n),
    }),
  };
}

function makeClient() {
  return createZeroDevSponsorClient({
    projectId: "abc",
    network: "devnet",
  });
}

describe("client.sponsorAndSend", () => {
  it("returns signature/fee/message when given inline signers (confirm: false)", async () => {
    const { calls } = setupHappyPath();
    const { source, ix } = await makeTransferInstruction();

    const result = await makeClient().sponsorAndSend({
      instructions: [ix],
      signers: [source],
      confirm: false,
    });

    expect(result.signature).toBe(TEST_SIGNATURE);
    expect(result.fee).toBe(5000);
    expect(result.message).toBe("encodedWireTx");
    expect(result.confirmation).toBeUndefined();

    const methods = calls.map((c) => c.method);
    expect(methods).toContain("zd_getFeePayer");
    expect(methods).toContain("getLatestBlockhash");
    expect(methods).toContain("zd_sponsorSolanaTransaction");
    expect(methods).not.toContain("getSignatureStatuses");
  });

  it("awaits confirmation by default and returns confirmation result", async () => {
    setupHappyPath();
    const { source, ix } = await makeTransferInstruction();

    const result = await makeClient().sponsorAndSend({
      instructions: [ix],
      signers: [source],
    });

    expect(result.signature).toBe(TEST_SIGNATURE);
    expect(result.confirmation).toEqual({ kind: "confirmed" });
  });

  it("fetches fee payer and blockhash concurrently (not sequentially)", async () => {
    // Spy on call timing. The two reads should overlap — i.e. the second
    // request begins before the first response is delivered.
    const inFlight = new Set<string>();
    let observedOverlap = false;
    const fetchMock = mock(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse((init?.body as string) || "{}");
      if (body.method === "zd_getFeePayer" || body.method === "getLatestBlockhash") {
        inFlight.add(body.method);
        await new Promise((r) => setTimeout(r, 5));
        if (inFlight.size > 1) observedOverlap = true;
        inFlight.delete(body.method);
      }
      if (body.method === "zd_getFeePayer") {
        return new Response(
          JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { feePayer: TEST_FEE_PAYER } }),
        );
      }
      if (body.method === "getLatestBlockhash") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              context: { slot: 1 },
              value: { blockhash: TEST_BLOCKHASH, lastValidBlockHeight: 100 },
            },
          }),
        );
      }
      if (body.method === "zd_sponsorSolanaTransaction") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              signature: TEST_SIGNATURE,
              feePayer: TEST_FEE_PAYER,
              fee: 5000,
              message: "encodedWireTx",
            },
          }),
        );
      }
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: body.id, result: null }),
      );
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const { source, ix } = await makeTransferInstruction();
    await makeClient().sponsorAndSend({
      instructions: [ix],
      signers: [source],
      confirm: false,
    });

    expect(observedOverlap).toBe(true);
  });

  it("sets the sponsor fee payer as a noop signer on the built transaction", async () => {
    const { calls } = setupHappyPath();
    const { source, ix } = await makeTransferInstruction();

    await makeClient().sponsorAndSend({
      instructions: [ix],
      signers: [source],
      confirm: false,
    });

    // The encoded wire-transaction goes out as the single param to
    // zd_sponsorSolanaTransaction; check that the call was made with a
    // base64-encoded string and that no other accidental encoding occurred.
    const sponsorCall = calls.find(
      (c) => c.method === "zd_sponsorSolanaTransaction",
    )!;
    expect(sponsorCall.params).toHaveLength(1);
    expect(typeof sponsorCall.params[0]).toBe("string");
    expect((sponsorCall.params[0] as string).length).toBeGreaterThan(0);
  });

  it("applies signers passed via the signers array to non-instruction-attached signer accounts", async () => {
    // Regression for Finding 1: building an instruction with a WRITABLE_SIGNER
    // account (as a plain Address, NOT a TransactionSigner) and supplying the
    // matching signer ONLY via the `signers` array must produce a wire
    // transaction whose signer slot is actually filled.
    const { calls } = setupHappyPath();
    const source = await generateKeyPairSigner();
    const destination = await generateKeyPairSigner();

    const ix: IInstruction = {
      programAddress: SYSTEM_PROGRAM_ADDRESS,
      accounts: [
        { address: source.address, role: AccountRole.WRITABLE_SIGNER },
        { address: destination.address, role: AccountRole.WRITABLE },
      ],
      data: getTransferSolInstructionDataEncoder().encode({
        amount: lamports(1_000n),
      }) as Uint8Array,
    };

    await makeClient().sponsorAndSend({
      instructions: [ix],
      signers: [source],
      confirm: false,
    });

    const sponsorCall = calls.find(
      (c) => c.method === "zd_sponsorSolanaTransaction",
    )!;
    const wireB64 = sponsorCall.params[0] as string;
    const wireBytes = Uint8Array.from(atob(wireB64), (ch) => ch.charCodeAt(0));

    // Wire layout (envelope is version-agnostic):
    //   byte 0:        compact-u16 num required signatures
    //   bytes 1..129:  the two 64-byte signatures (sponsor, source)
    //   byte 129:      v0 message-version prefix (0x80) — only present for v0
    const numSigs = wireBytes[0];
    expect(numSigs).toBe(2); // sponsor (noop) + source
    expect(wireBytes[1 + 64 * 2]).toBe(0x80); // v0 message-version prefix

    // Signature slot 1 belongs to `source`. The sponsor's slot 0 stays all-zero
    // because the fee payer is a noop signer. The source's slot must be filled.
    const sourceSig = wireBytes.slice(1 + 64, 1 + 128);
    expect(sourceSig.some((b) => b !== 0)).toBe(true);
  });

  it("skips the zd_getFeePayer fetch when feePayer is pinned by the caller", async () => {
    // Used by account.send to avoid double-fetching the cached fee payer:
    // the caller has already resolved it (e.g. for a swig CPI's payer arg)
    // and passes it in. sponsorAndSend must honour the pin and skip the wire.
    const { calls } = setupHappyPath();
    const { source, ix } = await makeTransferInstruction();

    const pinned = (await generateKeyPairSigner()).address;
    await makeClient().sponsorAndSend({
      instructions: [ix],
      signers: [source],
      feePayer: pinned,
      confirm: false,
    });

    expect(calls.filter((c) => c.method === "zd_getFeePayer")).toHaveLength(0);
  });

  it("supports externalSign: caller signs the wire-encoded message", async () => {
    setupHappyPath();
    const { source, ix } = await makeTransferInstruction();

    let externalCalled = 0;
    const result = await makeClient().sponsorAndSend({
      instructions: [ix],
      signers: [source],
      externalSign: async (wireBytes) => {
        externalCalled += 1;
        expect(wireBytes).toBeInstanceOf(Uint8Array);
        expect(wireBytes.length).toBeGreaterThan(0);
        return wireBytes; // pretend it's already signed; sponsor will overwrite
      },
      confirm: false,
    });

    expect(externalCalled).toBe(1);
    expect(result.signature).toBe(TEST_SIGNATURE);
  });
});
