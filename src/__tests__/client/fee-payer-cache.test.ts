import { describe, it, expect, beforeEach, afterEach, mock } from "bun:test";
import { generateKeyPairSigner, lamports } from "@solana/kit";
import { getTransferSolInstruction as ts } from "@solana-program/system";
import { createZeroDevSponsorClient } from "../../client";

const TEST_BLOCKHASH = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi";
const TEST_SIGNATURE = "1".repeat(64);
let TEST_FEE_PAYER: string;

let originalFetch: typeof globalThis.fetch;
beforeEach(async () => {
  originalFetch = globalThis.fetch;
  TEST_FEE_PAYER = (await generateKeyPairSigner()).address;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

function setupHappy() {
  const calls: string[] = [];
  const fetchMock = mock(async (_url: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse((init?.body as string) || "{}");
    calls.push(body.method);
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
            value: { blockhash: TEST_BLOCKHASH, lastValidBlockHeight: 100 },
          },
        }),
      );
    }
    if (body.method === "getSignatureStatuses") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: {
            context: { slot: 1 },
            value: [{ err: null, confirmationStatus: "confirmed" }],
          },
        }),
      );
    }
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: body.id,
        error: { code: -32601, message: `unknown: ${body.method}` },
      }),
    );
  });
  globalThis.fetch = fetchMock as typeof fetch;
  return calls;
}

async function makeTransferIx() {
  const source = await generateKeyPairSigner();
  const dest = await generateKeyPairSigner();
  return {
    source,
    ix: ts({
      source,
      destination: dest.address,
      amount: lamports(1n),
    }),
  };
}

describe("client fee payer caching", () => {
  it("only calls zd_getFeePayer once across multiple sponsorAndSend invocations (default TTL)", async () => {
    const calls = setupHappy();
    const client = createZeroDevSponsorClient({
      projectId: "abc",
      network: "devnet",
      sponsorshipMode: "legacy-broadcast",
    });

    const a = await makeTransferIx();
    const b = await makeTransferIx();
    await client.sponsorAndSend({
      instructions: [a.ix],
      signers: [a.source],
      confirm: false,
    });
    await client.sponsorAndSend({
      instructions: [b.ix],
      signers: [b.source],
      confirm: false,
    });

    const feePayerCalls = calls.filter((m) => m === "zd_getFeePayer");
    expect(feePayerCalls).toHaveLength(1);
  });

  it("refetches the fee payer after invalidateFeePayer()", async () => {
    const calls = setupHappy();
    const client = createZeroDevSponsorClient({
      projectId: "abc",
      network: "devnet",
      sponsorshipMode: "legacy-broadcast",
    });

    const a = await makeTransferIx();
    await client.sponsorAndSend({
      instructions: [a.ix],
      signers: [a.source],
      confirm: false,
    });
    client.invalidateFeePayer();

    const b = await makeTransferIx();
    await client.sponsorAndSend({
      instructions: [b.ix],
      signers: [b.source],
      confirm: false,
    });

    const feePayerCalls = calls.filter((m) => m === "zd_getFeePayer");
    expect(feePayerCalls).toHaveLength(2);
  });

  it("refetches the fee payer after configured TTL expires", async () => {
    const calls = setupHappy();
    const client = createZeroDevSponsorClient({
      projectId: "abc",
      network: "devnet",
      sponsorshipMode: "legacy-broadcast",
      cache: { feePayerTtlMs: 5 },
    });

    const a = await makeTransferIx();
    await client.sponsorAndSend({
      instructions: [a.ix],
      signers: [a.source],
      confirm: false,
    });

    await new Promise((r) => setTimeout(r, 15));

    const b = await makeTransferIx();
    await client.sponsorAndSend({
      instructions: [b.ix],
      signers: [b.source],
      confirm: false,
    });

    const feePayerCalls = calls.filter((m) => m === "zd_getFeePayer");
    expect(feePayerCalls).toHaveLength(2);
  });

  it("cache: { feePayerTtlMs: 0 } disables caching", async () => {
    const calls = setupHappy();
    const client = createZeroDevSponsorClient({
      projectId: "abc",
      network: "devnet",
      sponsorshipMode: "legacy-broadcast",
      cache: { feePayerTtlMs: 0 },
    });

    const a = await makeTransferIx();
    await client.sponsorAndSend({
      instructions: [a.ix],
      signers: [a.source],
      confirm: false,
    });
    const b = await makeTransferIx();
    await client.sponsorAndSend({
      instructions: [b.ix],
      signers: [b.source],
      confirm: false,
    });

    const feePayerCalls = calls.filter((m) => m === "zd_getFeePayer");
    expect(feePayerCalls).toHaveLength(2);
  });
});
