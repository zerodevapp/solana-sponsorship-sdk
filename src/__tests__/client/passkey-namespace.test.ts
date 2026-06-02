import { describe, it, expect, beforeEach, afterEach, mock } from "bun:test";
import {
  address,
  type Address,
  generateKeyPairSigner,
} from "@solana/kit";

import { testPasskeyKeypair } from "../passkey/helpers";
import {
  buildSwigKitMockFactory,
  DEFAULT_SESSION_SIGNATURE,
  DEFAULT_WALLET_SIGNATURE,
  installFetchHarness,
  type FakeRole,
  type HarnessHandle,
  type HarnessKnobs,
} from "./helpers";

// =========================================================================
// Module-level @swig-wallet/kit stub. Bun's `mock.module` runs at module
// load time, so the factory is wired here; per-test knobs (roles, session
// failure flags, lazy-attach session-role resolution) are pushed via
// `setKnobs(...)` in `beforeEach` and individual tests.
// =========================================================================
const DEFAULT_ROLES_FOR_ATTACH: FakeRole[] = [
  { id: 0, isSessionBased: () => true },
  { id: 1, isSessionBased: () => false },
];

const swigMock = buildSwigKitMockFactory({
  rolesByAuthority: DEFAULT_ROLES_FOR_ATTACH,
});
mock.module("@swig-wallet/kit", swigMock.factory);

import { createZeroDevSponsorClient } from "../../client";
import { INTERNAL_SIGNER_CACHE } from "../../client/passkey-namespace";
import { hexCredentialId } from "../../passkey/extract";
import {
  AttachAccountMismatchError,
  CredentialMismatchError,
  SessionBootstrapError,
  WalletConfirmationError,
} from "../../passkey/errors";

const WALLET_SIGNATURE = DEFAULT_WALLET_SIGNATURE;
const SESSION_SIGNATURE = DEFAULT_SESSION_SIGNATURE;
let TEST_FEE_PAYER: Address;
let harness: HarnessHandle | undefined;

function setupHappyPath(opts: Partial<HarnessKnobs> = {}) {
  harness = installFetchHarness({
    feePayer: TEST_FEE_PAYER,
    currentSlot: 100,
    ...opts,
  });
  return harness;
}

function makeClient() {
  return createZeroDevSponsorClient({
    projectId: "abc",
    network: "devnet",
  });
}

function setRolesForAttach(roles: FakeRole[], resolveSessionRole = false) {
  swigMock.setKnobs({
    rolesByAuthority: roles,
    findRoleBySessionKey: resolveSessionRole
      ? () => ({ id: 0, isSessionBased: () => true })
      : () => null,
  });
}

beforeEach(async () => {
  swigMock.reset();
  setRolesForAttach(DEFAULT_ROLES_FOR_ATTACH);
  const sponsorKp = await generateKeyPairSigner();
  TEST_FEE_PAYER = sponsorKp.address;
});
afterEach(() => {
  harness?.restore();
  harness = undefined;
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

    expect(swigMock.counters.withCreateSwigInstructionCalls).toBe(1);
    // First authority via withCreateSwigInstruction constructor;
    // second via .addAuthority(). So one addAuthority call for the default 2.
    expect(swigMock.counters.addAuthorityCalls).toBe(1);
    expect(account.address).toBeDefined();
    expect(account.depositAddress).toBeDefined();
    expect(signature).toBe(WALLET_SIGNATURE);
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

    expect(swigMock.counters.withCreateSwigInstructionCalls).toBe(1);
    expect(swigMock.counters.addAuthorityCalls).toBe(0);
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

    expect(swigMock.counters.withCreateSwigInstructionCalls).toBe(1);
    expect(swigMock.counters.addAuthorityCalls).toBe(0);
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
    const h = setupHappyPath();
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
    expect(h.countCalls("zd_sponsorSolanaTransaction")).toBe(0);
  });

  it("uses a fresh random walletId per call when none provided (two addresses differ)", async () => {
    // Ported from the deleted passkey/wallet.test.ts. Two createAccount
    // calls with the SAME credential but no walletId must produce two
    // distinct wallet addresses — otherwise every call collides on the
    // same swig PDA and the second create transaction silently overwrites
    // the first on real chain.
    setupHappyPath();
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;
    const credential = {
      credentialId: new Uint8Array([1]),
      publicKeyBytes: pub,
      rpId: "t",
    };
    const a = await client.passkey.createAccount({
      credential,
      authorities: ["session"],
    });
    const b = await client.passkey.createAccount({
      credential,
      authorities: ["session"],
    });
    expect(a.account.address).not.toBe(b.account.address);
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
    const cache = (
      client.passkey as unknown as { [INTERNAL_SIGNER_CACHE]: Map<string, unknown> }
    )[INTERNAL_SIGNER_CACHE];
    expect(cache.has(hexCredentialId(credentialId))).toBe(true);
    expect(cache.size).toBe(1);
  });

  it("rejects re-use of credentialId with a different rpId (CredentialMismatchError) BEFORE broadcast", async () => {
    const h = setupHappyPath();
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;
    const credentialId = new Uint8Array([1, 2, 3, 4]);

    await client.passkey.createAccount({
      credential: { credentialId, publicKeyBytes: pub, rpId: "first.app" },
    });

    // One sponsored broadcast from the first (successful) createAccount.
    const sponsorCallsBeforeMismatch = h.countCalls(
      "zd_sponsorSolanaTransaction",
    );
    expect(sponsorCallsBeforeMismatch).toBe(1);

    await expect(
      client.passkey.createAccount({
        credential: { credentialId, publicKeyBytes: pub, rpId: "second.app" },
      }),
    ).rejects.toBeInstanceOf(CredentialMismatchError);

    // The mismatch check must fire BEFORE any sponsored broadcast so the
    // wallet signature isn't paid-for-then-dropped. Count must not grow.
    expect(h.countCalls("zd_sponsorSolanaTransaction")).toBe(
      sponsorCallsBeforeMismatch,
    );
  });

  it("rejects re-use of credentialId with different publicKeyBytes (CredentialMismatchError) BEFORE broadcast", async () => {
    const h = setupHappyPath();
    const client = makeClient();
    const pub1 = testPasskeyKeypair(7).publicKey;
    const pub2 = testPasskeyKeypair(11).publicKey;
    const credentialId = new Uint8Array([9, 9, 9]);

    await client.passkey.createAccount({
      credential: { credentialId, publicKeyBytes: pub1, rpId: "same.app" },
    });

    const sponsorCallsBeforeMismatch = h.countCalls(
      "zd_sponsorSolanaTransaction",
    );
    expect(sponsorCallsBeforeMismatch).toBe(1);

    await expect(
      client.passkey.createAccount({
        credential: { credentialId, publicKeyBytes: pub2, rpId: "same.app" },
      }),
    ).rejects.toBeInstanceOf(CredentialMismatchError);

    expect(h.countCalls("zd_sponsorSolanaTransaction")).toBe(
      sponsorCallsBeforeMismatch,
    );
  });

  it("confirm: false returns a lazy account with depositAddress undefined until first method call", async () => {
    const h = setupHappyPath();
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
    expect(h.countCalls("getSignatureStatuses")).toBe(0);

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
    setRolesForAttach(DEFAULT_ROLES_FOR_ATTACH, true);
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
    const fetchSwigCountBefore = swigMock.counters.fetchSwigCalls;
    await account.send({ signWith: session, instructions: [] });
    expect(account.depositAddress).toBeDefined();
    // Exactly one fetchSwig — no extra round-trip to derive `depositAddress`.
    expect(swigMock.counters.fetchSwigCalls - fetchSwigCountBefore).toBe(1);
  });

  it("confirm: false — account.transferSol populates depositAddress with exactly one fetchSwig", async () => {
    setupHappyPath();
    setRolesForAttach(DEFAULT_ROLES_FOR_ATTACH, true);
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
    const fetchSwigCountBefore = swigMock.counters.fetchSwigCalls;
    await account.transferSol({
      to: address("So11111111111111111111111111111111111111112"),
      lamports: 100n,
      signWith: session,
    });
    expect(account.depositAddress).toBeDefined();
    // transferSol must NOT double-fetch — exactly one `fetchSwig` for both
    // deriving `from` AND for the role-selection step inside `send`.
    expect(swigMock.counters.fetchSwigCalls - fetchSwigCountBefore).toBe(1);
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

    const fetchSwigCountBefore = swigMock.counters.fetchSwigCalls;
    // Promise.all kicks off both ready() calls before either resolves —
    // the in-flight `pendingResolution` must dedupe them to one round-trip.
    const [a, b] = await Promise.all([account.ready(), account.ready()]);
    expect(a.depositAddress).toBe(b.depositAddress);
    expect(swigMock.counters.fetchSwigCalls - fetchSwigCountBefore).toBe(1);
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
    setRolesForAttach([]);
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
    setRolesForAttach([]);
    const client = makeClient();
    const cache = (
      client.passkey as unknown as { [INTERNAL_SIGNER_CACHE]: Map<string, unknown> }
    )[INTERNAL_SIGNER_CACHE];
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
    setRolesForAttach([{ id: 0, isSessionBased: () => true }]);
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
    expect(swigMock.counters.getCreateSessionInstructionsCalls).toBe(1);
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
    expect(result.walletSignature).toBe(WALLET_SIGNATURE);
    expect(result.sessionSignature).toBe(SESSION_SIGNATURE);
  });

  it("returns kind: 'session_failed' when session creation throws", async () => {
    setupHappyPath();
    swigMock.setKnobs({
      rolesByAuthority: DEFAULT_ROLES_FOR_ATTACH,
      sessionCreationShouldFail: true,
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
    });

    expect(result.kind).toBe("session_failed");
    if (result.kind !== "session_failed") throw new Error("type narrowing");
    expect(result.account.address).toBeDefined();
    expect(result.walletSignature).toBe(WALLET_SIGNATURE);
    expect(result.sessionError).toBeInstanceOf(SessionBootstrapError);
  });

  it("returns kind: 'session_failed' when wallet confirmation times out", async () => {
    setupHappyPath({ statusQueue: [null] });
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
    expect(result.walletSignature).toBe(WALLET_SIGNATURE);
    expect(result.sessionError).toBeInstanceOf(SessionBootstrapError);
    expect(result.sessionError.message).toMatch(/confirmation/i);
    expect(swigMock.counters.getCreateSessionInstructionsCalls).toBe(0);
  });

  it("returns kind: 'wallet_failed' on wallet confirmation failure (PDA does not exist — preserve walletError, no account)", async () => {
    setupHappyPath({
      statusQueue: [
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
    expect(result.walletSignature).toBe(WALLET_SIGNATURE);
    expect(result.walletAddress).toBeDefined();
    expect(result.walletError).toBeInstanceOf(WalletConfirmationError);
    expect(result.walletError.kind).toBe("failed");
    expect(swigMock.counters.getCreateSessionInstructionsCalls).toBe(0);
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
    expect(swigMock.counters.getCreateSessionInstructionsCalls).toBe(0);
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

  // -------------------------------------------------------------------------
  // Invariants relocated from wallet-with-session.test.ts when that file was
  // removed (it duplicated the same coverage at the same level). These three
  // assertions are NOT redundant with the cases above; keep them here.
  // -------------------------------------------------------------------------

  it("rejects invalid walletConfirmation config BEFORE wallet broadcast (no sponsored tx is incurred)", async () => {
    // A caller passing maxAttempts: 0 must surface synchronously, BEFORE
    // the wallet sponsorship is attempted — otherwise the caller pays for
    // a swig the orchestration immediately discards.
    const h = setupHappyPath();
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;
    await expect(
      client.passkey.createAccountWithSession({
        credential: { credentialId: new Uint8Array([1]), publicKeyBytes: pub, rpId: "t" },
        sessionDurationSlots: 1_000n,
        walletConfirmation: { maxAttempts: 0 },
      }),
    ).rejects.toThrow(/maxAttempts/);
    expect(h.countCalls("zd_sponsorSolanaTransaction")).toBe(0);
  });

  it("waits for wallet creation confirmation before creating the session", async () => {
    swigMock.setKnobs({
      rolesByAuthority: DEFAULT_ROLES_FOR_ATTACH,
      sessionRequiresConfirmedWallet: true,
      walletConfirmed: false,
    });
    setupHappyPath({
      statusQueue: [
        null,
        { confirmationStatus: "confirmed", err: null },
      ],
      onGetSignatureStatuses: (counter) => {
        // Once the 2nd poll observes the confirmation, flip the flag so the
        // session builder doesn't throw.
        if (counter >= 2) swigMock.setWalletConfirmed(true);
        return null;
      },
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
    expect(swigMock.counters.getCreateSessionInstructionsCalls).toBe(1);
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
    expect(swigMock.counters.getCreateSessionInstructionsCalls).toBe(0);
  });
});
