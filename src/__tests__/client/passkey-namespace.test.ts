import { describe, it, expect, beforeEach, afterEach, mock } from "bun:test";
import {
  address,
  getAddressDecoder,
  type Address,
  generateKeyPairSigner,
} from "@solana/kit";

import { testPasskeyKeypair } from "../passkey/helpers";

// =========================================================================
// Module-level stubs for @swig-wallet/kit. Mocks BOTH the multi-authority
// builder (used by createAccount) AND fetchSwig/getCreateSessionInstructions
// (used by attachAccount / account.createSession). Self-sufficient so it
// doesn't break sibling test files when the bun module-mock global runs.
// =========================================================================
const DEPOSIT_ADDR = address("SysvarRent111111111111111111111111111111111");
const SWIG_PROGRAM = address("swigypWHEksbC64pWKwah1WTeh9JXwx8H1rJHLdbQMB");

let builderCalls = 0;
let addAuthorityCalls = 0;
let getInstructionsCalls = 0;
let lastWithCreateArgs: any = null;
let stubRolesForAttach: Array<{ id: number; isSessionBased: () => boolean }> = [
  { id: 0, isSessionBased: () => true },
  { id: 1, isSessionBased: () => false },
];
let sessionShouldFail = false;
let sessionInstructionCalls = 0;
let fetchSwigCalls = 0;
// When true, `findRoleBySessionKey` returns a stub role so session-signed
// `account.send` / `account.transferSol` can complete past role selection
// (used by lazy-attach tests that don't care about the full send path).
let resolveSessionRole = false;

mock.module("@swig-wallet/kit", () => {
  const stubBuilder = {
    addAuthority(_authorityInfo: any, _actions: any) {
      addAuthorityCalls++;
      return stubBuilder;
    },
    getInstructions: async () => {
      getInstructionsCalls++;
      return [
        {
          programAddress: SWIG_PROGRAM,
          accounts: [],
          data: new Uint8Array([0x42, addAuthorityCalls + 1]),
        },
      ];
    },
  };

  return {
    get SWIG_PROGRAM_ADDRESS() {
      return SWIG_PROGRAM;
    },
    AddMultipleAuthoritiesInstructionBuilder: {
      withCreateSwigInstruction(args: any) {
        builderCalls++;
        lastWithCreateArgs = args;
        return stubBuilder;
      },
    },
    findSwigPda: async (id: Uint8Array) => {
      const bytes = new Uint8Array(32);
      bytes.set(id.subarray(0, 32));
      return getAddressDecoder().decode(bytes);
    },
    fetchSwig: async () => {
      fetchSwigCalls++;
      return {
        findRolesByAuthorityAddress: () => stubRolesForAttach,
        findRoleBySessionKey: () =>
          resolveSessionRole ? { id: 0, isSessionBased: () => true } : null,
        findRolesByEd25519SignerPk: () => [],
      };
    },
    getSwigWalletAddress: async () => DEPOSIT_ADDR,
    getCreateSessionInstructions: async () => {
      sessionInstructionCalls++;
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
    // Returns a single swig-program CPI with no extra signers — enough for
    // the lazy-attach tests that drive `account.send` / `account.transferSol`
    // past role selection and into `sponsorAndSend`.
    getSignInstructions: async () => [
      {
        programAddress: SWIG_PROGRAM,
        accounts: [],
        data: new Uint8Array([0xfe]),
      },
    ],
  };
});

import { createZeroDevSponsorClient } from "../../client";
import { hexCredentialId } from "../../passkey/extract";
import {
  AttachAccountMismatchError,
  CredentialMismatchError,
  SessionBootstrapError,
  WalletConfirmationError,
} from "../../passkey/errors";

const TEST_BLOCKHASH = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi";
const TEST_SIGNATURE = "1".repeat(64);
let TEST_FEE_PAYER: Address;

type SponsoredCall = { method: string; params: unknown[] };

function setupHappyPath(opts: {
  currentSlot?: number;
  signatureStatusErr?: unknown;
  signatureStatusKind?: "confirmed" | "pending";
  signatureStatusError?: Error;
  signatureStatusesQueue?: Array<null | {
    confirmationStatus: "confirmed" | "finalized";
    err: unknown;
  }>;
  sponsorshipShouldFail?: boolean;
} = {}) {
  const calls: SponsoredCall[] = [];
  const currentSlot = opts.currentSlot ?? 100;
  let statusIndex = 0;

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
        if (opts.sponsorshipShouldFail) {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: body.id,
              error: { code: -1, message: "simulated sponsorship failure" },
            }),
          );
        }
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
  return { calls };
}

function makeClient() {
  return createZeroDevSponsorClient({
    projectId: "abc",
    network: "devnet",
  });
}

function resetCounters() {
  builderCalls = 0;
  addAuthorityCalls = 0;
  getInstructionsCalls = 0;
  lastWithCreateArgs = null;
  sessionShouldFail = false;
  sessionInstructionCalls = 0;
  fetchSwigCalls = 0;
  resolveSessionRole = false;
  stubRolesForAttach = [
    { id: 0, isSessionBased: () => true },
    { id: 1, isSessionBased: () => false },
  ];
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

describe("client.passkey.createAccount", () => {
  it("creates one account with both authorities (session + direct) by default", async () => {
    setupHappyPath();
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;

    const { account, signature } = await client.passkey.createAccount({
      credential: {
        credentialId: new Uint8Array([1, 2, 3]),
        publicKeyBytes: pub,
        rpId: "test.app",
      },
    });

    expect(builderCalls).toBe(1);
    // First authority via withCreateSwigInstruction constructor;
    // second via .addAuthority(). So one addAuthority call for the default 2.
    expect(addAuthorityCalls).toBe(1);
    expect(account.address).toBeDefined();
    expect(account.depositAddress).toBeDefined();
    expect(signature).toBe(TEST_SIGNATURE);
  });

  it("supports authorities: ['session']", async () => {
    setupHappyPath();
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;
    const { account } = await client.passkey.createAccount({
      credential: {
        credentialId: new Uint8Array([9]),
        publicKeyBytes: pub,
        rpId: "t",
      },
      authorities: ["session"],
    });

    expect(builderCalls).toBe(1);
    expect(addAuthorityCalls).toBe(0);
    expect(account.address).toBeDefined();
  });

  it("supports authorities: ['direct']", async () => {
    setupHappyPath();
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;
    const { account } = await client.passkey.createAccount({
      credential: {
        credentialId: new Uint8Array([9]),
        publicKeyBytes: pub,
        rpId: "t",
      },
      authorities: ["direct"],
    });

    expect(builderCalls).toBe(1);
    expect(addAuthorityCalls).toBe(0);
    expect(account.address).toBeDefined();
  });

  it("rejects empty authorities array", async () => {
    setupHappyPath();
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;
    await expect(
      client.passkey.createAccount({
        credential: {
          credentialId: new Uint8Array([1]),
          publicKeyBytes: pub,
          rpId: "t",
        },
        authorities: [],
      }),
    ).rejects.toThrow(/at least one authority/);
  });

  it("rejects non-32-byte walletId at the public boundary (no sponsored tx broadcast)", async () => {
    const { calls } = setupHappyPath();
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;

    await expect(
      client.passkey.createAccount({
        credential: {
          credentialId: new Uint8Array([1]),
          publicKeyBytes: pub,
          rpId: "t",
        },
        walletId: new Uint8Array(16),
      }),
    ).rejects.toThrow(/walletId must be exactly 32 bytes/);

    await expect(
      client.passkey.createAccount({
        credential: {
          credentialId: new Uint8Array([1]),
          publicKeyBytes: pub,
          rpId: "t",
        },
        walletId: new Uint8Array(33),
      }),
    ).rejects.toThrow(/walletId must be exactly 32 bytes/);

    // No sponsorship attempt should have been made.
    expect(
      calls.some((c) => c.method === "zd_sponsorSolanaTransaction"),
    ).toBe(false);
  });

  it("caches PasskeySigner across two createAccount calls with same credentialId", async () => {
    setupHappyPath();
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;
    const credentialId = new Uint8Array([7, 7, 7]);
    const credential = {
      credentialId,
      publicKeyBytes: pub,
      rpId: "t",
    };

    const { account: a1 } = await client.passkey.createAccount({ credential });
    const { account: a2 } = await client.passkey.createAccount({ credential });

    // Both calls succeed; the cache is exposed via the test hook so we can
    // verify the same signer reference is reused (single PasskeySigner per
    // credentialId).
    expect(a1.credentialId).toBe(credentialId);
    expect(a2.credentialId).toBe(credentialId);
    const cache = (client.passkey as any)._signerCache as Map<string, unknown>;
    expect(cache.has(hexCredentialId(credentialId))).toBe(true);
    expect(cache.size).toBe(1);
  });

  it("rejects re-use of credentialId with a different rpId (CredentialMismatchError) BEFORE broadcast", async () => {
    const { calls } = setupHappyPath();
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;
    const credentialId = new Uint8Array([1, 2, 3, 4]);

    await client.passkey.createAccount({
      credential: { credentialId, publicKeyBytes: pub, rpId: "first.app" },
    });

    // One sponsored broadcast from the first (successful) createAccount.
    const sponsorCallsBeforeMismatch = calls.filter(
      (c) => c.method === "zd_sponsorSolanaTransaction",
    ).length;
    expect(sponsorCallsBeforeMismatch).toBe(1);

    await expect(
      client.passkey.createAccount({
        credential: { credentialId, publicKeyBytes: pub, rpId: "second.app" },
      }),
    ).rejects.toBeInstanceOf(CredentialMismatchError);

    // The mismatch check must fire BEFORE any sponsored broadcast so the
    // wallet signature isn't paid-for-then-dropped. Count must not grow.
    const sponsorCallsAfterMismatch = calls.filter(
      (c) => c.method === "zd_sponsorSolanaTransaction",
    ).length;
    expect(sponsorCallsAfterMismatch).toBe(sponsorCallsBeforeMismatch);
  });

  it("rejects re-use of credentialId with different publicKeyBytes (CredentialMismatchError) BEFORE broadcast", async () => {
    const { calls } = setupHappyPath();
    const client = makeClient();
    const pub1 = testPasskeyKeypair(7).publicKey;
    const pub2 = testPasskeyKeypair(11).publicKey;
    const credentialId = new Uint8Array([9, 9, 9]);

    await client.passkey.createAccount({
      credential: { credentialId, publicKeyBytes: pub1, rpId: "same.app" },
    });

    const sponsorCallsBeforeMismatch = calls.filter(
      (c) => c.method === "zd_sponsorSolanaTransaction",
    ).length;
    expect(sponsorCallsBeforeMismatch).toBe(1);

    await expect(
      client.passkey.createAccount({
        credential: { credentialId, publicKeyBytes: pub2, rpId: "same.app" },
      }),
    ).rejects.toBeInstanceOf(CredentialMismatchError);

    const sponsorCallsAfterMismatch = calls.filter(
      (c) => c.method === "zd_sponsorSolanaTransaction",
    ).length;
    expect(sponsorCallsAfterMismatch).toBe(sponsorCallsBeforeMismatch);
  });

  it("confirm: false returns a lazy account with depositAddress undefined until first method call", async () => {
    const { calls } = setupHappyPath();
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;

    const { account } = await client.passkey.createAccount({
      credential: {
        credentialId: new Uint8Array([2]),
        publicKeyBytes: pub,
        rpId: "t",
      },
      confirm: false,
    });

    // No confirmation polling AND no `fetchSwig` round-trip on real RPC —
    // depositAddress is intentionally undefined until the caller forces
    // resolution. The presence of the unresolved swig fetch is what would
    // race a 404 against the freshly-broadcast wallet.
    expect(account.address).toBeDefined();
    expect(account.depositAddress).toBeUndefined();
    expect(
      calls.some((c) => c.method === "getSignatureStatuses"),
    ).toBe(false);

    // `ready()` triggers the lazy attach (mocked fetchSwig + getSwigWalletAddress).
    const { depositAddress } = await account.ready();
    expect(depositAddress).toBeDefined();
    expect(account.depositAddress).toBe(depositAddress);

    // Second call must be memoized — no re-fetch.
    const second = await account.ready();
    expect(second.depositAddress).toBe(depositAddress);
  });

  it("confirm: false — account.send populates depositAddress without an explicit ready() call", async () => {
    setupHappyPath();
    resolveSessionRole = true;
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;

    const { account } = await client.passkey.createAccount({
      credential: {
        credentialId: new Uint8Array([2]),
        publicKeyBytes: pub,
        rpId: "t",
      },
      confirm: false,
    });
    expect(account.depositAddress).toBeUndefined();

    // Drive a session-signed send. The send-path `fetchSwig` seeds the
    // lazy `depositAddress` cache as a side-effect — no separate
    // `account.ready()` call needed.
    const session = {
      signer: await generateKeyPairSigner(),
      expiresAtSlot: 1_000_000n,
    };
    const fetchSwigCountBefore = fetchSwigCalls;
    await account.send({ signWith: session, instructions: [] });
    expect(account.depositAddress).toBeDefined();
    // Exactly one fetchSwig — no extra round-trip to derive `depositAddress`.
    expect(fetchSwigCalls - fetchSwigCountBefore).toBe(1);
  });

  it("confirm: false — account.transferSol populates depositAddress with exactly one fetchSwig", async () => {
    setupHappyPath();
    resolveSessionRole = true;
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;

    const { account } = await client.passkey.createAccount({
      credential: {
        credentialId: new Uint8Array([2]),
        publicKeyBytes: pub,
        rpId: "t",
      },
      confirm: false,
    });
    expect(account.depositAddress).toBeUndefined();

    const session = {
      signer: await generateKeyPairSigner(),
      expiresAtSlot: 1_000_000n,
    };
    const fetchSwigCountBefore = fetchSwigCalls;
    await account.transferSol({
      to: address("So11111111111111111111111111111111111111112"),
      lamports: 100n,
      signWith: session,
    });
    expect(account.depositAddress).toBeDefined();
    // transferSol must NOT double-fetch — exactly one `fetchSwig` for both
    // deriving `from` AND for the role-selection step inside `send`.
    expect(fetchSwigCalls - fetchSwigCountBefore).toBe(1);
  });

  it("confirm: false — concurrent ready() calls coalesce to a single fetchSwig", async () => {
    setupHappyPath();
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;

    const { account } = await client.passkey.createAccount({
      credential: {
        credentialId: new Uint8Array([2]),
        publicKeyBytes: pub,
        rpId: "t",
      },
      confirm: false,
    });
    expect(account.depositAddress).toBeUndefined();

    const fetchSwigCountBefore = fetchSwigCalls;
    // Promise.all kicks off both ready() calls before either resolves —
    // the in-flight `pendingResolution` must dedupe them to one round-trip.
    const [a, b] = await Promise.all([account.ready(), account.ready()]);
    expect(a.depositAddress).toBe(b.depositAddress);
    expect(fetchSwigCalls - fetchSwigCountBefore).toBe(1);
  });
});

describe("client.passkey.attachAccount", () => {
  it("succeeds when on-chain swig has a role matching the credential pubkey", async () => {
    setupHappyPath();
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;
    const account = await client.passkey.attachAccount({
      walletAddress: address("So11111111111111111111111111111111111111112"),
      credential: {
        credentialId: new Uint8Array([1]),
        publicKeyBytes: pub,
        rpId: "t",
      },
    });
    expect(account.address).toBeDefined();
    expect(account.depositAddress).toBeDefined();
  });

  it("throws AttachAccountMismatchError when on-chain swig has no role for credential", async () => {
    setupHappyPath();
    stubRolesForAttach = [];
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;
    await expect(
      client.passkey.attachAccount({
        walletAddress: address("So11111111111111111111111111111111111111112"),
        credential: {
          credentialId: new Uint8Array([1]),
          publicKeyBytes: pub,
          rpId: "t",
        },
      }),
    ).rejects.toBeInstanceOf(AttachAccountMismatchError);
  });

  it("does NOT poison the signer cache when attach fails with AttachAccountMismatchError", async () => {
    setupHappyPath();
    stubRolesForAttach = [];
    const client = makeClient();
    const cache = (client.passkey as any)._signerCache as Map<string, unknown>;
    const pub = testPasskeyKeypair().publicKey;
    const credentialId = new Uint8Array([42]);

    await expect(
      client.passkey.attachAccount({
        walletAddress: address("So11111111111111111111111111111111111111112"),
        credential: { credentialId, publicKeyBytes: pub, rpId: "t" },
      }),
    ).rejects.toBeInstanceOf(AttachAccountMismatchError);

    // The failed attach must not have committed the signer — otherwise a
    // retry with the correct walletAddress (or a swap to a different
    // credential reusing the same Uint8Array buffer) would be permanently
    // poisoned client-side.
    expect(cache.size).toBe(0);

    // Recover: enable the role mock and retry the attach with the same
    // credential — must succeed (cache wasn't poisoned).
    stubRolesForAttach = [{ id: 0, isSessionBased: () => true }];
    const account = await client.passkey.attachAccount({
      walletAddress: address("So11111111111111111111111111111111111111112"),
      credential: { credentialId, publicKeyBytes: pub, rpId: "t" },
    });
    expect(account.address).toBeDefined();
    expect(cache.size).toBe(1);
  });

  it("primes the signer cache so account.createSession resolves without explicit passkeySigner", async () => {
    setupHappyPath();
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;
    const credentialId = new Uint8Array([5]);
    const account = await client.passkey.attachAccount({
      walletAddress: address("So11111111111111111111111111111111111111112"),
      credential: { credentialId, publicKeyBytes: pub, rpId: "t" },
    });

    // No explicit passkeySigner — falls back to namespace cache.
    const result = await account.createSession({ durationSlots: 1_000n });
    expect(typeof result.signature).toBe("string");
    expect(sessionInstructionCalls).toBe(1);
  });
});

describe("client.passkey.createAccountWithSession", () => {
  it("returns kind: 'ok' on happy path", async () => {
    setupHappyPath();
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;
    const result = await client.passkey.createAccountWithSession({
      credential: {
        credentialId: new Uint8Array([1, 2, 3]),
        publicKeyBytes: pub,
        rpId: "t",
      },
      sessionDurationSlots: 1_000n,
    });

    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") throw new Error("type narrowing");
    expect(result.account.address).toBeDefined();
    expect(result.session.expiresAtSlot).toBe(1_100n);
    expect(typeof result.walletSignature).toBe("string");
    expect(typeof result.sessionSignature).toBe("string");
  });

  it("returns kind: 'session_failed' when session creation throws", async () => {
    setupHappyPath();
    sessionShouldFail = true;
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;
    const result = await client.passkey.createAccountWithSession({
      credential: {
        credentialId: new Uint8Array([1, 2, 3]),
        publicKeyBytes: pub,
        rpId: "t",
      },
      sessionDurationSlots: 1_000n,
    });

    expect(result.kind).toBe("session_failed");
    if (result.kind !== "session_failed") throw new Error("type narrowing");
    expect(result.account.address).toBeDefined();
    expect(result.walletSignature).toBe(TEST_SIGNATURE);
    expect(result.sessionError).toBeInstanceOf(SessionBootstrapError);
  });

  it("returns kind: 'session_failed' when wallet confirmation times out", async () => {
    setupHappyPath({
      signatureStatusesQueue: [null],
    });
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;
    const result = await client.passkey.createAccountWithSession({
      credential: {
        credentialId: new Uint8Array([1, 2, 3]),
        publicKeyBytes: pub,
        rpId: "t",
      },
      sessionDurationSlots: 1_000n,
      walletConfirmation: { intervalMs: 0, maxAttempts: 1 },
    });

    expect(result.kind).toBe("session_failed");
    if (result.kind !== "session_failed") throw new Error("type narrowing");
    expect(result.account.address).toBeDefined();
    expect(result.walletSignature).toBe(TEST_SIGNATURE);
    expect(result.sessionError).toBeInstanceOf(SessionBootstrapError);
    expect(result.sessionError.message).toMatch(/confirmation/i);
    expect(sessionInstructionCalls).toBe(0);
  });

  it("returns kind: 'wallet_failed' on wallet confirmation failure (PDA does not exist — preserve walletError, no account)", async () => {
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
      credential: {
        credentialId: new Uint8Array([1, 2, 3]),
        publicKeyBytes: pub,
        rpId: "t",
      },
      sessionDurationSlots: 1_000n,
      walletConfirmation: { intervalMs: 0, maxAttempts: 1 },
    });
    expect(result.kind).toBe("wallet_failed");
    if (result.kind !== "wallet_failed") throw new Error("type narrowing");
    expect(result.walletSignature).toBe(TEST_SIGNATURE);
    expect(result.walletAddress).toBeDefined();
    expect(result.walletError).toBeInstanceOf(WalletConfirmationError);
    expect(result.walletError.kind).toBe("failed");
    expect(sessionInstructionCalls).toBe(0);
  });

  it("throws on wallet creation failure (no partial result, no session attempted)", async () => {
    setupHappyPath({ sponsorshipShouldFail: true });
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;
    await expect(
      client.passkey.createAccountWithSession({
        credential: {
          credentialId: new Uint8Array([1, 2, 3]),
          publicKeyBytes: pub,
          rpId: "t",
        },
        sessionDurationSlots: 1_000n,
      }),
    ).rejects.toThrow(/simulated sponsorship failure/);
    expect(sessionInstructionCalls).toBe(0);
  });

  it("forwards walletId to createAccount so the address is deterministic", async () => {
    setupHappyPath();
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;
    const walletId = new Uint8Array(32).fill(0xaa);

    const r1 = await client.passkey.createAccountWithSession({
      credential: {
        credentialId: new Uint8Array([1]),
        publicKeyBytes: pub,
        rpId: "t",
      },
      sessionDurationSlots: 1_000n,
      walletId,
    });
    const r2 = await client.passkey.createAccountWithSession({
      credential: {
        credentialId: new Uint8Array([1]),
        publicKeyBytes: pub,
        rpId: "t",
      },
      sessionDurationSlots: 1_000n,
      walletId,
    });

    if (r1.kind !== "ok" || r2.kind !== "ok") throw new Error("type narrowing");
    expect(r1.account.address).toBe(r2.account.address);
  });
});
