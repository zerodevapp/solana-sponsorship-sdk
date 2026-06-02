import { describe, it, expect, beforeEach, afterEach, mock } from "bun:test";
import {
  address,
  type Address,
  generateKeyPairSigner,
  type IInstruction,
} from "@solana/kit";

import { testPasskeyKeypair } from "../passkey/helpers";

// =========================================================================
// Module-level stubs for @swig-wallet/kit.
// The stub `findRolesByAuthorityAddress` returns a single session-based
// role so requireSessionPasskeyRoleId resolves cleanly.
// =========================================================================
const DEPOSIT_ADDR = address("SysvarRent111111111111111111111111111111111");
const SWIG_PROGRAM = address("swigypWHEksbC64pWKwah1WTeh9JXwx8H1rJHLdbQMB");

let createSessionInstructionCalls = 0;

mock.module("@swig-wallet/kit", () => {
  return {
    get SWIG_PROGRAM_ADDRESS() {
      return SWIG_PROGRAM;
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
      createSessionInstructionCalls++;
      const ix: IInstruction = {
        programAddress: SWIG_PROGRAM,
        accounts: [],
        data: new Uint8Array([0xcd]),
      };
      return [ix];
    },
    getSignInstructions: async () => [],
  };
});

import { attachAccount } from "../../client/account";
import { createZeroDevSponsorClient } from "../../client";
import { MAX_SESSION_SLOTS } from "../../passkey/constants";
import type {
  PasskeySigner,
  PasskeyWallet,
} from "../../passkey/types";

const TEST_BLOCKHASH = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi";
const TEST_SIGNATURE = "1".repeat(64);
const WALLET_ADDR = address("So11111111111111111111111111111111111111112");
let TEST_FEE_PAYER: Address;

function makeWallet(pub: Uint8Array): PasskeyWallet {
  return {
    address: WALLET_ADDR,
    credentialId: new Uint8Array([1, 2, 3]),
    publicKeyBytes: pub,
  };
}

function makePasskeySigner(publicKeyBytes: Uint8Array): PasskeySigner {
  return {
    publicKeyBytes,
    credentialId: new Uint8Array([1, 2, 3]),
    rpId: "app.test",
    sign: async () => ({
      signature: new Uint8Array(64),
      authenticatorData: new Uint8Array(37),
      clientDataJSON: new TextEncoder().encode(
        '{"type":"webauthn.get","challenge":"AAAA","origin":"https://app.test"}',
      ),
    }),
  };
}

type SponsoredCall = { method: string; params: unknown[] };

function setupHappyPath(opts: { currentSlot?: number } = {}) {
  const calls: SponsoredCall[] = [];
  const currentSlot = opts.currentSlot ?? 100;

  const fetchMock = mock(
    async (_url: RequestInfo | URL, init?: RequestInit) => {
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
        // Mock instant `confirmed` so account.createSession's new
        // confirmation gate returns immediately.
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              context: { slot: currentSlot },
              value: [
                {
                  confirmationStatus: "confirmed",
                  err: null,
                  slot: currentSlot,
                },
              ],
            },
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
  return { calls };
}

function makeClient() {
  return createZeroDevSponsorClient({
    projectId: "abc",
    network: "devnet",
  });
}

let originalFetch: typeof globalThis.fetch;
beforeEach(async () => {
  originalFetch = globalThis.fetch;
  const sponsorKp = await generateKeyPairSigner();
  TEST_FEE_PAYER = sponsorKp.address;
  createSessionInstructionCalls = 0;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("account.createSession", () => {
  it("honors the client fee-payer cache (no zd_getFeePayer per session create after warm)", async () => {
    const { calls } = setupHappyPath();
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;
    const account = await attachAccount({
      wallet: makeWallet(pub),
      client,
    });
    const passkeySigner = makePasskeySigner(pub);

    await account.createSession({ durationSlots: 1_000n, passkeySigner });
    await account.createSession({ durationSlots: 1_000n, passkeySigner });

    const feePayerCalls = calls.filter((c) => c.method === "zd_getFeePayer");
    // Cache TTL is 5 minutes; the second create must hit cache.
    expect(feePayerCalls.length).toBeLessThanOrEqual(1);
    expect(createSessionInstructionCalls).toBe(2);
  });

  it("rejects durationSlots > MAX_SESSION_SLOTS", async () => {
    setupHappyPath();
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;
    const account = await attachAccount({
      wallet: makeWallet(pub),
      client,
    });
    const passkeySigner = makePasskeySigner(pub);

    await expect(
      account.createSession({
        durationSlots: MAX_SESSION_SLOTS + 1n,
        passkeySigner,
      }),
    ).rejects.toThrow(/exceeds max session length/);
  });

  it("rejects durationSlots <= 0 (zero/negative produces a session that's expired on creation)", async () => {
    setupHappyPath();
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;
    const account = await attachAccount({
      wallet: makeWallet(pub),
      client,
    });
    const passkeySigner = makePasskeySigner(pub);

    await expect(
      account.createSession({ durationSlots: 0n, passkeySigner }),
    ).rejects.toThrow(/durationSlots must be > 0/);
    await expect(
      account.createSession({ durationSlots: -1n, passkeySigner }),
    ).rejects.toThrow(/durationSlots must be > 0/);
  });

  it("returns { session, signature } shape with the expected fields", async () => {
    setupHappyPath({ currentSlot: 500 });
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;
    const account = await attachAccount({
      wallet: makeWallet(pub),
      client,
    });
    const passkeySigner = makePasskeySigner(pub);

    const result = await account.createSession({
      durationSlots: 1_000n,
      passkeySigner,
    });

    expect(typeof result.signature).toBe("string");
    expect(result.signature).toBe(TEST_SIGNATURE);
    expect(typeof result.session.signer.address).toBe("string");
    expect(result.session.expiresAtSlot).toBe(1_500n);
  });

  it("confirms the session-create broadcast before returning (no race for the next account.send)", async () => {
    // Status mock returns null (still pending) on the first poll, then
    // confirmed — the createSession promise should not resolve until the
    // confirmation poll observes 'confirmed'.
    let statusPollCount = 0;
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
                context: { slot: 500 },
                value: { blockhash: TEST_BLOCKHASH, lastValidBlockHeight: 100 },
              },
            }),
          );
        }
        if (body.method === "getSlot") {
          return new Response(
            JSON.stringify({ jsonrpc: "2.0", id: body.id, result: 500 }),
          );
        }
        if (body.method === "getSignatureStatuses") {
          statusPollCount++;
          const status =
            statusPollCount === 1
              ? null
              : { confirmationStatus: "confirmed", err: null, slot: 500 };
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: body.id,
              result: { context: { slot: 500 }, value: [status] },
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

    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;
    const account = await attachAccount({
      wallet: makeWallet(pub),
      client,
    });
    const passkeySigner = makePasskeySigner(pub);

    await account.createSession({
      durationSlots: 1_000n,
      passkeySigner,
      confirm: { intervalMs: 0, maxAttempts: 5 },
    });
    expect(statusPollCount).toBeGreaterThanOrEqual(2);
  });

  it("throws SessionConfirmationError on confirmation timeout (kind: 'timeout')", async () => {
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
                context: { slot: 500 },
                value: { blockhash: TEST_BLOCKHASH, lastValidBlockHeight: 100 },
              },
            }),
          );
        }
        if (body.method === "getSlot") {
          return new Response(
            JSON.stringify({ jsonrpc: "2.0", id: body.id, result: 500 }),
          );
        }
        if (body.method === "getSignatureStatuses") {
          // Always pending → exhausts maxAttempts → timeout.
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: body.id,
              result: { context: { slot: 500 }, value: [null] },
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

    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;
    const account = await attachAccount({
      wallet: makeWallet(pub),
      client,
    });
    const passkeySigner = makePasskeySigner(pub);

    await expect(
      account.createSession({
        durationSlots: 1_000n,
        passkeySigner,
        confirm: { intervalMs: 0, maxAttempts: 2 },
      }),
    ).rejects.toMatchObject({
      name: "SessionConfirmationError",
      kind: "timeout",
      signature: TEST_SIGNATURE,
    });
  });

  it("opts out of confirmation when confirm: false (no getSignatureStatuses call)", async () => {
    const { calls } = setupHappyPath({ currentSlot: 500 });
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;
    const account = await attachAccount({
      wallet: makeWallet(pub),
      client,
    });
    const passkeySigner = makePasskeySigner(pub);

    await account.createSession({
      durationSlots: 1_000n,
      passkeySigner,
      confirm: false,
    });
    const statusCalls = calls.filter(
      (c) => c.method === "getSignatureStatuses",
    );
    expect(statusCalls.length).toBe(0);
  });
});
