import { describe, it, expect, beforeEach, afterEach, mock } from "bun:test";
import {
  type Address,
  generateKeyPairSigner,
} from "@solana/kit";

import { testPasskeyKeypair } from "./helpers";
import {
  buildSwigKitMockFactory,
  installFetchHarness,
  type FakeRole,
  type HarnessHandle,
} from "../client/helpers";

// =========================================================================
// Module-level @swig-wallet/kit stub. Knobs are mutated per-test via
// `setKnobs(...)`. `onGetCreateSessionInstructions` exposes the args
// passed into `getCreateSessionInstructions` for the per-call assertions
// (parent role id, session pubkey, duration, payer, currentSlot, signingFn).
// =========================================================================
const DEFAULT_ROLES: FakeRole[] = [{ id: 0, isSessionBased: () => true }];

let getCreateSessionArgs: unknown[] = [];
const swigMock = buildSwigKitMockFactory({
  rolesByAuthority: DEFAULT_ROLES,
  onGetCreateSessionInstructions: (args) => {
    getCreateSessionArgs = args;
  },
});
mock.module("@swig-wallet/kit", swigMock.factory);

import { createZeroDevSponsorClient } from "../../client";

let TEST_FEE_PAYER: Address;
let harness: HarnessHandle | undefined;

function setupHappyPath(opts: { currentSlot?: number } = {}) {
  // The shared harness returns the wallet signature for call #1 (the
  // createAccount broadcast) and the session signature for call #2.
  // Default signatures are fine for this suite — we don't assert on
  // them here; the client-level session test pins return shape.
  harness = installFetchHarness({
    feePayer: TEST_FEE_PAYER,
    currentSlot: opts.currentSlot ?? 100,
  });
}

function makeClient() {
  return createZeroDevSponsorClient({
    projectId: "abc",
    network: "devnet",
  });
}

async function makeAccount(opts: { credentialId?: Uint8Array } = {}) {
  const client = makeClient();
  const pub = testPasskeyKeypair().publicKey;
  const { account } = await client.passkey.createAccount({
    credential: {
      credentialId: opts.credentialId ?? new Uint8Array([1]),
      publicKeyBytes: pub,
      rpId: "t",
    },
    authorities: ["session"],
  });
  return account;
}

beforeEach(async () => {
  swigMock.reset();
  getCreateSessionArgs = [];
  swigMock.setKnobs({
    rolesByAuthority: DEFAULT_ROLES,
    onGetCreateSessionInstructions: (args) => {
      getCreateSessionArgs = args;
    },
  });
  const sponsorKp = await generateKeyPairSigner();
  TEST_FEE_PAYER = sponsorKp.address;
});
afterEach(() => {
  harness?.restore();
  harness = undefined;
});

// Pins the deep `getCreateSessionInstructions` call shape — the
// client-level test in `__tests__/client/account-create-session.test.ts`
// covers fee-payer cache, validation (MAX_SESSION_SLOTS, durationSlots
// <= 0), return shape, confirmation gating, SessionConfirmationError
// timeout, and `confirm: false` opt-out. This file complements that by
// asserting the args production code passes into the swig builder, the
// role-selection precedence, and that fresh signers don't collide.
describe("account.createSession (builder args + role selection)", () => {
  it("generates a fresh ed25519 session keypair per call (signers don't collide)", async () => {
    setupHappyPath({ currentSlot: 100 });
    const account = await makeAccount();
    const a = await account.createSession({ durationSlots: 1_000n });
    const b = await account.createSession({ durationSlots: 1_000n });
    expect(a.session.signer.address).not.toBe(b.session.signer.address);
  });

  it("calls getCreateSessionInstructions with parent role id, session pubkey, duration, sponsor as payer, currentSlot, and a signingFn", async () => {
    setupHappyPath({ currentSlot: 100 });
    swigMock.setKnobs({
      rolesByAuthority: [{ id: 4, isSessionBased: () => true }],
      onGetCreateSessionInstructions: (args) => {
        getCreateSessionArgs = args;
      },
    });
    const account = await makeAccount();
    const result = await account.createSession({ durationSlots: 1_500n });

    const [, parentRoleId, sessionKey, duration, options] =
      getCreateSessionArgs as [
        unknown,
        number,
        Address,
        bigint,
        Record<string, unknown>,
      ];
    expect(parentRoleId).toBe(4);
    expect(sessionKey).toBe(result.session.signer.address);
    expect(duration).toBe(1_500n);
    expect(options.payer).toBe(TEST_FEE_PAYER);
    expect(typeof options.signingFn).toBe("function");
    expect(options.currentSlot).toBe(100n);
  });

  it("uses the session-backed passkey role when direct and session roles both match", async () => {
    setupHappyPath({ currentSlot: 100 });
    swigMock.setKnobs({
      rolesByAuthority: [
        { id: 4, isSessionBased: () => false },
        { id: 5, isSessionBased: () => true },
      ],
      onGetCreateSessionInstructions: (args) => {
        getCreateSessionArgs = args;
      },
    });
    const account = await makeAccount();
    await account.createSession({ durationSlots: 1_500n });

    const [, parentRoleId] = getCreateSessionArgs as [unknown, number];
    expect(parentRoleId).toBe(5);
  });

  it("throws when no role matches the passkey pubkey", async () => {
    setupHappyPath({ currentSlot: 100 });
    const account = await makeAccount();
    // Drop all matching roles BEFORE the session call. createAccount cached
    // the signer already; the session-side fetchSwig will see empty roles.
    swigMock.setKnobs({
      rolesByAuthority: [],
      onGetCreateSessionInstructions: (args) => {
        getCreateSessionArgs = args;
      },
    });
    await expect(
      account.createSession({ durationSlots: 1_000n }),
    ).rejects.toThrow(/no session passkey role/i);
  });
});
