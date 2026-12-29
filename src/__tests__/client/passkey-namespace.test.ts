import { describe, it, expect, beforeEach, afterEach, mock } from "bun:test";
import {
  address,
  type Address,
  generateKeyPairSigner,
  SolanaError,
  SOLANA_ERROR__ACCOUNTS__ACCOUNT_NOT_FOUND,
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

const DEFAULT_ROLES_FOR_ATTACH: FakeRole[] = [
  { id: 0, isSessionBased: () => true },
  { id: 1, isSessionBased: () => false },
];

const swigMock = buildSwigKitMockFactory({
  rolesByAuthority: DEFAULT_ROLES_FOR_ATTACH,
});
mock.module("@swig-wallet/kit", swigMock.factory);

import { createZeroDevSponsorClient } from "../../client";
import type { PasskeyAccount } from "../../client/account";
import type {
  CreateAccountWithSessionResult,
  Credential,
} from "../../client/passkey-namespace";
import type { PasskeySigner } from "../../passkey/types";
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

/**
 * Unit-test signer factory: swig is mocked so `sign` is never invoked; this
 * satisfies the multi-authority signer requirement outside a browser.
 */
function stubPasskeySigner(credential: Credential): PasskeySigner {
  return {
    credentialId: credential.credentialId,
    publicKeyBytes: credential.publicKeyBytes,
    rpId: credential.rpId,
    sign: async () => {
      throw new Error("stub passkey signer must not sign in unit tests");
    },
  };
}

function makeClient() {
  return createZeroDevSponsorClient({
    projectId: "abc",
    network: "devnet",
    sponsorshipMode: "legacy-broadcast",
    createPasskeySigner: stubPasskeySigner,
  });
}

function makeCredential(
  opts: {
    credentialId?: Uint8Array;
    publicKeyBytes?: Uint8Array;
    rpId?: string;
  } = {},
) {
  return {
    credentialId: opts.credentialId ?? new Uint8Array([1, 2, 3]),
    publicKeyBytes: opts.publicKeyBytes ?? testPasskeyKeypair().publicKey,
    rpId: opts.rpId ?? "t",
  };
}

function setRolesForAttach(roles: FakeRole[], resolveSessionRole = false) {
  swigMock.patchKnobs({
    rolesByAuthority: roles,
    findRoleBySessionKey: resolveSessionRole
      ? () => ({ id: 0, isSessionBased: () => true })
      : () => null,
  });
}

async function expectCredentialMismatchBeforeBroadcast(
  first: ReturnType<typeof makeCredential>,
  second: ReturnType<typeof makeCredential>,
) {
  const h = setupHappyPath();
  const client = makeClient();

  await client.passkey.createAccount({ credential: first });
  const sponsorCallsBeforeMismatch = h.countCalls(
    "zd_sponsorSolanaTransaction",
  );
  expect(sponsorCallsBeforeMismatch).toBe(1);

  await expect(
    client.passkey.createAccount({ credential: second }),
  ).rejects.toBeInstanceOf(CredentialMismatchError);
  expect(h.countCalls("zd_sponsorSolanaTransaction")).toBe(
    sponsorCallsBeforeMismatch,
  );
}

async function expectLazyOperationResolvesDepositAddressOnce(
  act: (account: PasskeyAccount) => Promise<unknown>,
) {
  setupHappyPath();
  setRolesForAttach(DEFAULT_ROLES_FOR_ATTACH, true);
  const { account } = await makeClient().passkey.createAccount({
    credential: makeCredential({ credentialId: new Uint8Array([2]) }),
    confirm: false,
  });

  expect(account.depositAddress).toBeUndefined();
  const fetchSwigCountBefore = swigMock.counters.fetchSwigCalls;
  await act(account);
  expect(account.depositAddress).toBeDefined();
  expect(swigMock.counters.fetchSwigCalls - fetchSwigCountBefore).toBe(1);
}

function expectOkResult(result: CreateAccountWithSessionResult) {
  expect(result.kind).toBe("ok");
  if (result.kind !== "ok") throw new Error("type narrowing");
  return result;
}

function expectSessionFailedResult(result: CreateAccountWithSessionResult) {
  expect(result.kind).toBe("session_failed");
  if (result.kind !== "session_failed") throw new Error("type narrowing");
  expect(result.account.address).toBeDefined();
  expect(result.walletSignature).toBe(WALLET_SIGNATURE);
  return result;
}

function expectWalletFailedResult(result: CreateAccountWithSessionResult) {
  expect(result.kind).toBe("wallet_failed");
  if (result.kind !== "wallet_failed") throw new Error("type narrowing");
  expect(result.walletSignature).toBe(WALLET_SIGNATURE);
  expect(result.walletAddress).toBeDefined();
  expect(result.walletError).toBeInstanceOf(WalletConfirmationError);
  return result;
}

function expectNoSessionAttempt() {
  expect(swigMock.counters.getCreateSessionInstructionsCalls).toBe(0);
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

    const { account, signature } = await client.passkey.createAccount({
      credential: makeCredential({ rpId: "test.app" }),
    });

    expect(swigMock.counters.withCreateSwigInstructionCalls).toBe(1);
    expect(swigMock.counters.addAuthorityCalls).toBe(1);
    expect(account.address).toBeDefined();
    expect(account.depositAddress).toBeDefined();
    expect(signature).toBe(WALLET_SIGNATURE);
  });

  it("supports authorities: ['session']", async () => {
    setupHappyPath();
    const client = makeClient();
    const { account } = await client.passkey.createAccount({
      credential: makeCredential({ credentialId: new Uint8Array([9]) }),
      authorities: ["session"],
    });

    expect(swigMock.counters.withCreateSwigInstructionCalls).toBe(1);
    expect(swigMock.counters.addAuthorityCalls).toBe(0);
    expect(account.address).toBeDefined();
  });

  it("supports authorities: ['direct']", async () => {
    setupHappyPath();
    const client = makeClient();
    const { account } = await client.passkey.createAccount({
      credential: makeCredential({ credentialId: new Uint8Array([9]) }),
      authorities: ["direct"],
    });

    expect(swigMock.counters.withCreateSwigInstructionCalls).toBe(1);
    expect(swigMock.counters.addAuthorityCalls).toBe(0);
    expect(account.address).toBeDefined();
  });

  it("rejects empty authorities array", async () => {
    setupHappyPath();
    const client = makeClient();
    await expect(
      client.passkey.createAccount({
        credential: makeCredential({ credentialId: new Uint8Array([1]) }),
        authorities: [],
      }),
    ).rejects.toThrow(/at least one authority/);
  });

  it("rejects multi-authority creation without createPasskeySigner outside a browser (no sponsored tx)", async () => {
    const h = setupHappyPath();
    // The guard fires on `navigator.credentials` being absent — pin that
    // precondition locally so the test owns the global it asserts against
    // (instead of depending on every other file's navigator hygiene).
    const savedNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {},
    });
    try {
      const client = createZeroDevSponsorClient({
        projectId: "abc",
        network: "devnet",
        sponsorshipMode: "legacy-broadcast",
      });
      await expect(
        client.passkey.createAccount({ credential: makeCredential() }),
      ).rejects.toThrow(/createPasskeySigner/);
      expect(h.countCalls("zd_sponsorSolanaTransaction")).toBe(0);
    } finally {
      if (savedNav) Object.defineProperty(globalThis, "navigator", savedNav);
      else delete (globalThis as { navigator?: unknown }).navigator;
    }
  });

  it("allows single-authority creation without createPasskeySigner (signer-free path)", async () => {
    setupHappyPath();
    const client = createZeroDevSponsorClient({
      projectId: "abc",
      network: "devnet",
      sponsorshipMode: "legacy-broadcast",
    });
    const { account } = await client.passkey.createAccount({
      credential: makeCredential({ credentialId: new Uint8Array([3]) }),
      authorities: ["session"],
    });
    expect(account.address).toBeDefined();
    expect(swigMock.counters.addAuthorityCalls).toBe(0);
  });

  it("rejects a mis-wired createPasskeySigner (wrong publicKeyBytes) BEFORE broadcast", async () => {
    const h = setupHappyPath();
    const client = createZeroDevSponsorClient({
      projectId: "abc",
      network: "devnet",
      sponsorshipMode: "legacy-broadcast",
      createPasskeySigner: (c) => ({
        ...stubPasskeySigner(c),
        publicKeyBytes: testPasskeyKeypair(99).publicKey,
      }),
    });
    await expect(
      client.passkey.createAccount({ credential: makeCredential() }),
    ).rejects.toBeInstanceOf(CredentialMismatchError);
    expect(h.countCalls("zd_sponsorSolanaTransaction")).toBe(0);
  });

  it("rejects a mis-wired createPasskeySigner (wrong credentialId, same rpId/publicKeyBytes) BEFORE broadcast", async () => {
    const h = setupHappyPath();
    // Same rpId + publicKeyBytes, but the factory returns a signer bound to a
    // DIFFERENT credentialId. Caching it under the requested id would later
    // drive WebAuthn's allowCredentials with the wrong credential.
    const client = createZeroDevSponsorClient({
      projectId: "abc",
      network: "devnet",
      sponsorshipMode: "legacy-broadcast",
      createPasskeySigner: (c) => ({
        ...stubPasskeySigner(c),
        credentialId: new Uint8Array([9, 9, 9, 9]),
      }),
    });
    await expect(
      client.passkey.createAccount({
        credential: makeCredential({ credentialId: new Uint8Array([1, 2, 3]) }),
      }),
    ).rejects.toBeInstanceOf(CredentialMismatchError);
    expect(h.countCalls("zd_sponsorSolanaTransaction")).toBe(0);
  });

  it("rejects non-32-byte walletId at the public boundary (no sponsored tx broadcast)", async () => {
    const h = setupHappyPath();
    const client = makeClient();
    const credential = makeCredential({ credentialId: new Uint8Array([1]) });

    await expect(
      client.passkey.createAccount({
        credential,
        walletId: new Uint8Array(16),
      }),
    ).rejects.toThrow(/walletId must be exactly 32 bytes/);

    await expect(
      client.passkey.createAccount({
        credential,
        walletId: new Uint8Array(33),
      }),
    ).rejects.toThrow(/walletId must be exactly 32 bytes/);

    expect(h.countCalls("zd_sponsorSolanaTransaction")).toBe(0);
  });

  it("uses a fresh random walletId per call when none provided (two addresses differ)", async () => {
    setupHappyPath();
    const client = makeClient();
    const credential = makeCredential({ credentialId: new Uint8Array([1]) });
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

  it("lets accounts created with the same credential create sessions without explicit passkeySigner", async () => {
    setupHappyPath();
    const client = makeClient();
    const credentialId = new Uint8Array([7, 7, 7]);
    const credential = makeCredential({ credentialId });

    const { account: a1 } = await client.passkey.createAccount({ credential });
    const { account: a2 } = await client.passkey.createAccount({ credential });

    expect(a1.credentialId).toBe(credentialId);
    expect(a2.credentialId).toBe(credentialId);
    await a1.createSession({ durationSlots: 1_000n });
    await a2.createSession({ durationSlots: 1_000n });
    expect(swigMock.counters.getCreateSessionInstructionsCalls).toBe(2);
  });

  it("rejects re-use of credentialId with a different rpId (CredentialMismatchError) BEFORE broadcast", async () => {
    const pub = testPasskeyKeypair().publicKey;
    const credentialId = new Uint8Array([1, 2, 3, 4]);

    await expectCredentialMismatchBeforeBroadcast(
      makeCredential({ credentialId, publicKeyBytes: pub, rpId: "first.app" }),
      makeCredential({ credentialId, publicKeyBytes: pub, rpId: "second.app" }),
    );
  });

  it("rejects re-use of credentialId with different publicKeyBytes (CredentialMismatchError) BEFORE broadcast", async () => {
    const pub1 = testPasskeyKeypair(7).publicKey;
    const pub2 = testPasskeyKeypair(11).publicKey;
    const credentialId = new Uint8Array([9, 9, 9]);

    await expectCredentialMismatchBeforeBroadcast(
      makeCredential({ credentialId, publicKeyBytes: pub1, rpId: "same.app" }),
      makeCredential({ credentialId, publicKeyBytes: pub2, rpId: "same.app" }),
    );
  });

  it("confirm: false returns a lazy account with depositAddress undefined until first method call", async () => {
    const h = setupHappyPath();
    const client = makeClient();

    const { account } = await client.passkey.createAccount({
      credential: makeCredential({ credentialId: new Uint8Array([2]) }),
      confirm: false,
    });

    expect(account.address).toBeDefined();
    expect(account.depositAddress).toBeUndefined();
    expect(h.countCalls("getSignatureStatuses")).toBe(0);

    const { depositAddress } = await account.ready();
    expect(depositAddress).toBeDefined();
    expect(account.depositAddress).toBe(depositAddress);

    const second = await account.ready();
    expect(second.depositAddress).toBe(depositAddress);
  });

  it("confirm: false — account.send populates depositAddress without an explicit ready() call", async () => {
    await expectLazyOperationResolvesDepositAddressOnce(async (account) => {
      await account.send({
        signWith: {
          signer: await generateKeyPairSigner(),
          expiresAtSlot: 1_000_000n,
        },
        instructions: [],
      });
    });
  });

  it("confirm: false — account.transferSol populates depositAddress with exactly one fetchSwig", async () => {
    await expectLazyOperationResolvesDepositAddressOnce(async (account) => {
      await account.transferSol({
        to: address("So11111111111111111111111111111111111111112"),
        lamports: 100n,
        signWith: {
          signer: await generateKeyPairSigner(),
          expiresAtSlot: 1_000_000n,
        },
      });
    });
  });

  it("confirm: false — concurrent ready() calls coalesce to a single fetchSwig", async () => {
    setupHappyPath();
    const client = makeClient();

    const { account } = await client.passkey.createAccount({
      credential: makeCredential({ credentialId: new Uint8Array([2]) }),
      confirm: false,
    });
    expect(account.depositAddress).toBeUndefined();

    const fetchSwigCountBefore = swigMock.counters.fetchSwigCalls;
    const [a, b] = await Promise.all([account.ready(), account.ready()]);
    expect(a.depositAddress).toBe(b.depositAddress);
    expect(swigMock.counters.fetchSwigCalls - fetchSwigCountBefore).toBe(1);
  });
});

describe("client.passkey.attachAccount", () => {
  it("succeeds when on-chain swig has a role matching the credential pubkey", async () => {
    setupHappyPath();
    const client = makeClient();
    const account = await client.passkey.attachAccount({
      walletAddress: address("So11111111111111111111111111111111111111112"),
      credential: makeCredential({ credentialId: new Uint8Array([1]) }),
    });
    expect(account.address).toBeDefined();
    expect(account.depositAddress).toBeDefined();
  });

  it("throws AttachAccountMismatchError when on-chain swig has no role for credential", async () => {
    setupHappyPath();
    setRolesForAttach([]);
    const client = makeClient();
    await expect(
      client.passkey.attachAccount({
        walletAddress: address("So11111111111111111111111111111111111111112"),
        credential: makeCredential({ credentialId: new Uint8Array([1]) }),
      }),
    ).rejects.toBeInstanceOf(AttachAccountMismatchError);
  });

  it("does NOT poison the signer cache when attach fails with AttachAccountMismatchError", async () => {
    setupHappyPath();
    setRolesForAttach([]);
    const client = makeClient();
    const credentialId = new Uint8Array([42]);
    const credential = makeCredential({ credentialId });

    await expect(
      client.passkey.attachAccount({
        walletAddress: address("So11111111111111111111111111111111111111112"),
        credential,
      }),
    ).rejects.toBeInstanceOf(AttachAccountMismatchError);

    setRolesForAttach([{ id: 0, isSessionBased: () => true }]);
    const account = await client.passkey.attachAccount({
      walletAddress: address("So11111111111111111111111111111111111111112"),
      credential,
    });
    expect(account.address).toBeDefined();
    await account.createSession({ durationSlots: 1_000n });
    expect(swigMock.counters.getCreateSessionInstructionsCalls).toBe(1);
  });

  it("primes the signer cache so account.createSession resolves without explicit passkeySigner", async () => {
    setupHappyPath();
    const client = makeClient();
    const credentialId = new Uint8Array([5]);
    const account = await client.passkey.attachAccount({
      walletAddress: address("So11111111111111111111111111111111111111112"),
      credential: makeCredential({ credentialId }),
    });

    const result = await account.createSession({ durationSlots: 1_000n });
    expect(typeof result.signature).toBe("string");
    expect(swigMock.counters.getCreateSessionInstructionsCalls).toBe(1);
  });
});

describe("client.passkey.createAccountWithSession", () => {
  it("returns kind: 'ok' on happy path", async () => {
    setupHappyPath();
    const client = makeClient();
    const result = await client.passkey.createAccountWithSession({
      credential: makeCredential(),
      sessionDurationSlots: 1_000n,
    });

    const ok = expectOkResult(result);
    expect(ok.account.address).toBeDefined();
    expect(ok.session.expiresAtSlot).toBe(1_100n);
    expect(ok.walletSignature).toBe(WALLET_SIGNATURE);
    expect(ok.sessionSignature).toBe(SESSION_SIGNATURE);
  });

  it("returns kind: 'session_failed' when session creation throws", async () => {
    setupHappyPath();
    swigMock.patchKnobs({
      sessionCreationShouldFail: true,
    });
    const client = makeClient();
    const result = await client.passkey.createAccountWithSession({
      credential: makeCredential(),
      sessionDurationSlots: 1_000n,
    });

    const failed = expectSessionFailedResult(result);
    expect(failed.sessionError).toBeInstanceOf(SessionBootstrapError);
  });

  it("returns kind: 'session_failed' when wallet confirmation times out", async () => {
    setupHappyPath({ statusQueue: [null] });
    const client = makeClient();
    const result = await client.passkey.createAccountWithSession({
      credential: makeCredential(),
      sessionDurationSlots: 1_000n,
      walletConfirmation: { intervalMs: 0, maxAttempts: 1 },
    });

    const failed = expectSessionFailedResult(result);
    expect(failed.sessionError).toBeInstanceOf(SessionBootstrapError);
    expect(failed.sessionError.message).toMatch(/confirmation/i);
    expectNoSessionAttempt();
  });

  it("falls back to a lazy account (signer cache primed) when timeout recovery cannot attach eagerly", async () => {
    setupHappyPath({ statusQueue: [null] });
    // Eager attach must fail — the PDA is "not visible yet" (no roles found).
    setRolesForAttach([]);
    const client = makeClient();
    const fetchSwigBefore = swigMock.counters.fetchSwigCalls;
    const result = await client.passkey.createAccountWithSession({
      credential: makeCredential(),
      sessionDurationSlots: 1_000n,
      walletConfirmation: { intervalMs: 0, maxAttempts: 1 },
    });

    const failed = expectSessionFailedResult(result);
    expect(failed.sessionError.message).toMatch(/confirmation/i);
    // Eager attach was attempted-and-failed before the lazy fallback.
    expect(swigMock.counters.fetchSwigCalls - fetchSwigBefore).toBe(1);
    // Lazy account: the PDA read is deferred, not eagerly attached.
    expect(failed.account.depositAddress).toBeUndefined();
    expectNoSessionAttempt();

    // The fallback primed the signer cache: once the wallet lands, the
    // caller can retry createSession without an explicit passkeySigner.
    // confirm: false — the harness statusQueue is pinned to the timeout.
    setRolesForAttach([{ id: 0, isSessionBased: () => true }]);
    await failed.account.createSession({ durationSlots: 1_000n, confirm: false });
    expect(swigMock.counters.getCreateSessionInstructionsCalls).toBe(1);
  });

  it("recovers (lazy) when eager attach hits account-not-found during timeout", async () => {
    setupHappyPath({ statusQueue: [null] });
    // PDA simply hasn't landed yet — fetchSwig throws Solana account-not-found.
    swigMock.patchKnobs({
      fetchSwigError: new SolanaError(
        SOLANA_ERROR__ACCOUNTS__ACCOUNT_NOT_FOUND,
        { address: address("So11111111111111111111111111111111111111112") },
      ),
    });
    const client = makeClient();
    const result = await client.passkey.createAccountWithSession({
      credential: makeCredential(),
      sessionDurationSlots: 1_000n,
      walletConfirmation: { intervalMs: 0, maxAttempts: 1 },
    });

    const failed = expectSessionFailedResult(result);
    expect(failed.account.depositAddress).toBeUndefined(); // lazy account
    expectNoSessionAttempt();
  });

  it("PROPAGATES a non-'not-visible' attach error during timeout recovery (no masking)", async () => {
    setupHappyPath({ statusQueue: [null] });
    // A genuine RPC failure must NOT be silently converted into a usable
    // lazy account — it has to surface to the caller.
    swigMock.patchKnobs({ fetchSwigError: new Error("rpc unavailable") });
    const client = makeClient();

    await expect(
      client.passkey.createAccountWithSession({
        credential: makeCredential(),
        sessionDurationSlots: 1_000n,
        walletConfirmation: { intervalMs: 0, maxAttempts: 1 },
      }),
    ).rejects.toThrow(/rpc unavailable/);
    expectNoSessionAttempt();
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
    const result = await client.passkey.createAccountWithSession({
      credential: makeCredential(),
      sessionDurationSlots: 1_000n,
      walletConfirmation: { intervalMs: 0, maxAttempts: 1 },
    });

    const failed = expectWalletFailedResult(result);
    expect(failed.walletError.kind).toBe("failed");
    expectNoSessionAttempt();
  });

  it("throws on wallet creation failure (no partial result, no session attempted)", async () => {
    setupHappyPath({ sponsorshipShouldFail: true });
    const client = makeClient();
    await expect(
      client.passkey.createAccountWithSession({
        credential: makeCredential(),
        sessionDurationSlots: 1_000n,
      }),
    ).rejects.toThrow(/simulated sponsorship failure/);
    expectNoSessionAttempt();
  });

  it("forwards walletId to createAccount so the address is deterministic", async () => {
    setupHappyPath();
    const client = makeClient();
    const walletId = new Uint8Array(32).fill(0xaa);

    const r1 = await client.passkey.createAccountWithSession({
      credential: makeCredential({ credentialId: new Uint8Array([1]) }),
      sessionDurationSlots: 1_000n,
      walletId,
    });
    const r2 = await client.passkey.createAccountWithSession({
      credential: makeCredential({ credentialId: new Uint8Array([1]) }),
      sessionDurationSlots: 1_000n,
      walletId,
    });

    expect(expectOkResult(r1).account.address).toBe(
      expectOkResult(r2).account.address,
    );
  });

  it("rejects invalid walletConfirmation config BEFORE wallet broadcast (no sponsored tx is incurred)", async () => {
    const h = setupHappyPath();
    const client = makeClient();
    await expect(
      client.passkey.createAccountWithSession({
        credential: makeCredential({ credentialId: new Uint8Array([1]) }),
        sessionDurationSlots: 1_000n,
        walletConfirmation: { maxAttempts: 0 },
      }),
    ).rejects.toThrow(/maxAttempts/);
    expect(h.countCalls("zd_sponsorSolanaTransaction")).toBe(0);
  });

  it("waits for wallet creation confirmation before creating the session", async () => {
    swigMock.patchKnobs({
      sessionRequiresConfirmedWallet: true,
      walletConfirmed: false,
    });
    setupHappyPath({
      statusQueue: [null, { confirmationStatus: "confirmed", err: null }],
      onGetSignatureStatuses: (counter) => {
        if (counter >= 2) swigMock.setWalletConfirmed(true);
        return null;
      },
    });
    const client = makeClient();
    const result = await client.passkey.createAccountWithSession({
      credential: makeCredential(),
      sessionDurationSlots: 1_000n,
      walletConfirmation: { intervalMs: 0, maxAttempts: 2 },
    });

    expectOkResult(result);
    expect(swigMock.counters.getCreateSessionInstructionsCalls).toBe(1);
  });

  it("propagates wallet confirmation RPC errors", async () => {
    setupHappyPath({ signatureStatusError: new Error("rpc unavailable") });
    const client = makeClient();

    await expect(
      client.passkey.createAccountWithSession({
        credential: makeCredential(),
        sessionDurationSlots: 1_000n,
      }),
    ).rejects.toThrow(/rpc unavailable/);
    expectNoSessionAttempt();
  });
});
