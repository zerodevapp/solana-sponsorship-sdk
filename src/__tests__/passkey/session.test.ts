import { describe, it, expect, beforeEach, afterEach, mock } from "bun:test";
import {
  type Address,
  generateKeyPairSigner,
} from "@solana/kit";

import { testPasskeyKeypair } from "./helpers";
import {
  buildSwigKitMockFactory,
  DEFAULT_WALLET_SIGNATURE,
  installFetchHarness,
  type FakeRole,
  type HarnessHandle,
} from "../helpers/client-harness";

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

const TEST_SIGNATURE = DEFAULT_WALLET_SIGNATURE;
let TEST_FEE_PAYER: Address;
let harness: HarnessHandle | undefined;

function setupHappyPath(opts: { currentSlot?: number; sessionSignature?: string } = {}) {
  // The original mock returned the 1st sponsor call as the wallet sig and the
  // 2nd as the session sig (configurable). The shared harness already wires
  // walletSignature for call #1 and sessionSignature for call #2.
  harness = installFetchHarness({
    feePayer: TEST_FEE_PAYER,
    currentSlot: opts.currentSlot ?? 100,
    walletSignature: TEST_SIGNATURE,
    sessionSignature: opts.sessionSignature ?? TEST_SIGNATURE,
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

describe("account.createSession", () => {
  it("generates a fresh ed25519 session keypair per call", async () => {
    setupHappyPath({ currentSlot: 100 });
    const account = await makeAccount();
    const a = await account.createSession({ durationSlots: 1_000n });
    const b = await account.createSession({ durationSlots: 1_000n });
    expect(a.session.signer.address).not.toBe(b.session.signer.address);
  });

  it("sets expiresAtSlot = currentSlot + durationSlots", async () => {
    setupHappyPath({ currentSlot: 100 });
    const account = await makeAccount();
    const result = await account.createSession({ durationSlots: 1_000n });
    expect(result.session.expiresAtSlot).toBe(1_100n);
  });

  it("calls getCreateSessionInstructions with parent role id, session pubkey, duration, sponsor as payer", async () => {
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

  it("returns the sponsor's signature", async () => {
    setupHappyPath({
      currentSlot: 100,
      sessionSignature: "abcd".repeat(16),
    });
    const account = await makeAccount();
    const result = await account.createSession({ durationSlots: 1_000n });
    expect(result.signature).toBe("abcd".repeat(16));
  });

  it("rejects durationSlots beyond MAX_SESSION_SLOTS", async () => {
    setupHappyPath({ currentSlot: 100 });
    const account = await makeAccount();
    await expect(
      account.createSession({ durationSlots: 999_999_999n }),
    ).rejects.toThrow(/max session/i);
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
