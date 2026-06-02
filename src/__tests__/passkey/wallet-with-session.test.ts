import { describe, it, expect, beforeEach, afterEach, mock } from "bun:test";
import {
  address,
  getAddressDecoder,
  type Address,
  generateKeyPairSigner,
} from "@solana/kit";

import { testPasskeyKeypair } from "./helpers";

// =========================================================================
// Module-level stubs for @swig-wallet/kit. Same self-sufficient shape used
// by passkey-namespace.test.ts so the createAccountWithSession behaviours
// formerly asserted via createPasskeyWalletWithSession can be driven through
// the new client.passkey.* surface.
// =========================================================================
const SWIG_PROGRAM = address("swigypWHEksbC64pWKwah1WTeh9JXwx8H1rJHLdbQMB");
const DEPOSIT_ADDR = address("SysvarRent111111111111111111111111111111111");

let sessionInstructionCalls = 0;
let sessionShouldFail = false;
// Surfaces the "waits for wallet confirmation before creating the session"
// invariant: the session-instruction stub throws if it sees walletConfirmed=false.
let sessionRequiresConfirmedWallet = false;
let walletConfirmed = true;

mock.module("@swig-wallet/kit", () => {
  const stubBuilder = {
    addAuthority(_authorityInfo: any) {
      return stubBuilder;
    },
    getInstructions: async () => [
      {
        programAddress: SWIG_PROGRAM,
        accounts: [],
        data: new Uint8Array([0x42]),
      },
    ],
  };

  return {
    get SWIG_PROGRAM_ADDRESS() {
      return SWIG_PROGRAM;
    },
    AddMultipleAuthoritiesInstructionBuilder: {
      withCreateSwigInstruction(_args: any) {
        return stubBuilder;
      },
    },
    findSwigPda: async (id: Uint8Array) => {
      const bytes = new Uint8Array(32);
      bytes.set(id.subarray(0, 32));
      return getAddressDecoder().decode(bytes);
    },
    fetchSwig: async () => ({
      findRolesByAuthorityAddress: () => [
        { id: 0, isSessionBased: () => true },
      ],
      findRoleBySessionKey: () => null,
      findRolesByEd25519SignerPk: () => [],
    }),
    getSwigWalletAddress: async () => DEPOSIT_ADDR,
    getCreateSessionInstructions: async () => {
      sessionInstructionCalls++;
      if (sessionRequiresConfirmedWallet && !walletConfirmed) {
        throw new Error("session created before wallet confirmed");
      }
      if (sessionShouldFail) {
        throw new Error("upstream simulated session failure");
      }
      return [
        {
          programAddress: SWIG_PROGRAM,
          accounts: [],
          data: new Uint8Array([0xcd]),
        },
      ];
    },
    getSignInstructions: async () => [],
  };
});

import { createZeroDevSponsorClient } from "../../client";
import { SessionBootstrapError } from "../../passkey/errors";

const TEST_BLOCKHASH = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi";
const WALLET_SIG = "w".repeat(64);
const SESSION_SIG = "s".repeat(64);
let TEST_FEE_PAYER: Address;

type FetchHandlers = {
  sponsorshipShouldFail?: boolean;
  signatureStatusesQueue?: Array<
    | null
    | {
        confirmationStatus: "confirmed" | "finalized";
        err: unknown;
      }
  >;
  signatureStatusError?: Error;
};

function setupHappyPath(opts: FetchHandlers & { currentSlot?: number } = {}) {
  const currentSlot = opts.currentSlot ?? 100;
  let sponsorCalls = 0;
  let statusIndex = 0;
  const fetchMock = mock(
    async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse((init?.body as string) || "{}");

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
        sponsorCalls++;
        if (opts.sponsorshipShouldFail) {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: body.id,
              error: { code: -1, message: "simulated wallet creation network failure" },
            }),
          );
        }
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              // First sponsored tx is the wallet; subsequent are session(s).
              signature: sponsorCalls === 1 ? WALLET_SIG : SESSION_SIG,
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
              context: { slot: currentSlot },
              value: {
                blockhash: TEST_BLOCKHASH,
                lastValidBlockHeight: 100,
              },
            },
          }),
        );
      }
      if (body.method === "getSlot") {
        return new Response(
          JSON.stringify({ jsonrpc: "2.0", id: body.id, result: currentSlot }),
        );
      }
      if (body.method === "getSignatureStatuses") {
        if (opts.signatureStatusError) {
          throw opts.signatureStatusError;
        }
        const queued = opts.signatureStatusesQueue?.[
          Math.min(
            statusIndex,
            (opts.signatureStatusesQueue.length ?? 1) - 1,
          )
        ];
        statusIndex++;
        if (queued && (queued.confirmationStatus === "confirmed" || queued.confirmationStatus === "finalized")) {
          walletConfirmed = true;
        }
        // No queue entry → default "confirmed, no err".
        const value =
          queued === null
            ? [null]
            : queued
              ? [
                  {
                    confirmations: 1,
                    slot: currentSlot,
                    status: { Ok: null },
                    ...queued,
                  },
                ]
              : [{ confirmationStatus: "confirmed", err: null }];
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: { context: { slot: currentSlot }, value },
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
    },
  );
  globalThis.fetch = fetchMock as typeof fetch;
  return {
    sponsorshipCallCount: () => sponsorCalls,
    fetchMock,
  };
}

function makeClient() {
  return createZeroDevSponsorClient({
    projectId: "abc",
    network: "devnet",
  });
}

function resetCounters() {
  sessionInstructionCalls = 0;
  sessionShouldFail = false;
  sessionRequiresConfirmedWallet = false;
  walletConfirmed = true;
}

let originalFetch: typeof globalThis.fetch;
beforeEach(async () => {
  originalFetch = globalThis.fetch;
  resetCounters();
  const sponsorKp = await generateKeyPairSigner();
  TEST_FEE_PAYER = sponsorKp.address;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("client.passkey.createAccountWithSession", () => {
  it("rejects invalid walletConfirmation config BEFORE wallet broadcast (no sponsored tx is incurred)", async () => {
    // Restored legacy invariant: invalid walletConfirmation must surface
    // synchronously, before the wallet sponsorship is even attempted. A
    // caller passing maxAttempts: 0 must not pay for an on-chain swig.
    const { sponsorshipCallCount } = setupHappyPath();
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;
    await expect(
      client.passkey.createAccountWithSession({
        credential: { credentialId: new Uint8Array([1]), publicKeyBytes: pub, rpId: "t" },
        sessionDurationSlots: 1_000n,
        walletConfirmation: { maxAttempts: 0 },
      }),
    ).rejects.toThrow(/maxAttempts/);
    expect(sponsorshipCallCount()).toBe(0);
  });

  it("happy path: returns kind=ok with wallet + both signatures + session", async () => {
    setupHappyPath();
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;
    const result = await client.passkey.createAccountWithSession({
      credential: { credentialId: new Uint8Array([1, 2, 3]), publicKeyBytes: pub, rpId: "t" },
      sessionDurationSlots: 1_000n,
    });

    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") throw new Error("type narrowing");
    expect(result.walletSignature).toBe(WALLET_SIG);
    expect(result.sessionSignature).toBe(SESSION_SIG);
    expect(result.session.expiresAtSlot).toBe(1_100n);
    expect(result.account.address).toBeDefined();
  });

  it("waits for wallet creation confirmation before creating the session", async () => {
    walletConfirmed = false;
    sessionRequiresConfirmedWallet = true;
    setupHappyPath({
      signatureStatusesQueue: [
        null,
        { confirmationStatus: "confirmed", err: null },
      ],
    });
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;
    const result = await client.passkey.createAccountWithSession({
      credential: { credentialId: new Uint8Array([1, 2, 3]), publicKeyBytes: pub, rpId: "t" },
      sessionDurationSlots: 1_000n,
      walletConfirmation: { intervalMs: 0, maxAttempts: 2 },
    });

    expect(result.kind).toBe("ok");
    // The session-instruction stub throws when called pre-confirmation; the
    // fact that this resolved to ok means the bootstrap waited for the
    // status poll to flip to confirmed before calling the session builder.
    expect(sessionInstructionCalls).toBe(1);
  });

  it("returns kind=session_failed when wallet confirmation remains unknown", async () => {
    setupHappyPath({ signatureStatusesQueue: [null] });
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;
    const result = await client.passkey.createAccountWithSession({
      credential: { credentialId: new Uint8Array([1, 2, 3]), publicKeyBytes: pub, rpId: "t" },
      sessionDurationSlots: 1_000n,
      walletConfirmation: { intervalMs: 0, maxAttempts: 1 },
    });

    expect(result.kind).toBe("session_failed");
    if (result.kind !== "session_failed") throw new Error("type narrowing");
    expect(result.walletSignature).toBe(WALLET_SIG);
    expect(result.account.address).toBeDefined();
    expect(result.sessionError).toBeInstanceOf(SessionBootstrapError);
    expect(result.sessionError.message).toMatch(/wallet creation confirmation/i);
    expect(sessionInstructionCalls).toBe(0);
  });

  it("propagates wallet confirmation RPC errors", async () => {
    setupHappyPath({ signatureStatusError: new Error("rpc unavailable") });
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;

    await expect(
      client.passkey.createAccountWithSession({
        credential: { credentialId: new Uint8Array([1, 2, 3]), publicKeyBytes: pub, rpId: "t" },
        sessionDurationSlots: 1_000n,
      }),
    ).rejects.toThrow(/rpc unavailable/);
    expect(sessionInstructionCalls).toBe(0);
  });

  it("returns kind=session_failed on explicit wallet creation transaction failures (wallet broadcast already happened — preserve recoverable state)", async () => {
    setupHappyPath({
      signatureStatusesQueue: [
        {
          confirmationStatus: "confirmed",
          err: { InstructionError: [0, "Custom"] },
        },
      ],
    });
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;

    const result = await client.passkey.createAccountWithSession({
      credential: { credentialId: new Uint8Array([1, 2, 3]), publicKeyBytes: pub, rpId: "t" },
      sessionDurationSlots: 1_000n,
    });
    expect(result.kind).toBe("session_failed");
    if (result.kind !== "session_failed") throw new Error("type narrowing");
    expect(result.walletSignature).toBe(WALLET_SIG);
    expect(result.account.address).toBeDefined();
    expect(result.sessionError).toBeInstanceOf(SessionBootstrapError);
    expect(result.sessionError.message).toMatch(/wallet creation/i);
    expect(sessionInstructionCalls).toBe(0);
  });

  it("partial-success: wallet succeeds but session fails -> kind=session_failed", async () => {
    sessionShouldFail = true;
    setupHappyPath();
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;

    const result = await client.passkey.createAccountWithSession({
      credential: { credentialId: new Uint8Array([1, 2, 3]), publicKeyBytes: pub, rpId: "t" },
      sessionDurationSlots: 1_000n,
    });

    expect(result.kind).toBe("session_failed");
    if (result.kind !== "session_failed") throw new Error("type narrowing");
    expect(result.sessionError).toBeInstanceOf(SessionBootstrapError);
    expect(result.walletSignature).toBe(WALLET_SIG);
    expect(result.account.address).toBeDefined();
  });

  it("wallet creation failure propagates (no partial result wrapped)", async () => {
    setupHappyPath({ sponsorshipShouldFail: true });
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;

    await expect(
      client.passkey.createAccountWithSession({
        credential: { credentialId: new Uint8Array([1]), publicKeyBytes: pub, rpId: "t" },
        sessionDurationSlots: 1_000n,
      }),
    ).rejects.toThrow(/simulated wallet creation/);
  });
});
