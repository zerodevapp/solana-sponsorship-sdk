import { describe, it, expect, beforeEach, afterEach, mock } from "bun:test";
import {
  address,
  createTransactionMessage,
  generateKeyPairSigner,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Blockhash,
} from "@solana/kit";

import {
  buildSwigKitMockFactory,
  DEFAULT_BLOCKHASH,
  installFetchHarness,
  type HarnessHandle,
} from "./helpers";
import { testPasskeyKeypair } from "../passkey/helpers";

// Capture what the tx builder receives so we can assert `permissions`.
let lastBuildParams: { permissions?: unknown } | undefined;

// Build a real compilable stub message so no @solana/kit stub is needed —
// avoiding the process-global mock.module leak that breaks account-send et al.
const STUB_ADDR = address("So11111111111111111111111111111111111111112");
const STUB_MESSAGE = pipe(
  createTransactionMessage({ version: 0 }),
  (m) => setTransactionMessageFeePayer(STUB_ADDR, m),
  (m) =>
    setTransactionMessageLifetimeUsingBlockhash(
      { blockhash: DEFAULT_BLOCKHASH as Blockhash, lastValidBlockHeight: 1n },
      m,
    ),
);

// Must register ALL mocks BEFORE importing the client module (bun's mock.module
// is NOT hoisted; import order is evaluation order).

mock.module("../../passkey/multi-authority", () => ({
  buildCreateMultiAuthoritySwigTx: async (params: { permissions?: unknown }) => {
    lastBuildParams = params;
    // Return a real compilable message so compileTransaction/getBase64EncodedWireTransaction
    // run unmocked — no @solana/kit mock needed (no leak).
    return {
      message: STUB_MESSAGE,
      walletAddress: STUB_ADDR,
      walletId: new Uint8Array(32),
    };
  },
}));

// Wire up the @swig-wallet/kit mock the same way the existing namespace tests do.
const swigMock = buildSwigKitMockFactory({
  rolesByAuthority: [
    { id: 0, isSessionBased: () => true },
    { id: 1, isSessionBased: () => false },
  ],
});
mock.module("@swig-wallet/kit", swigMock.factory);

// Import after mocks are registered.
import { createZeroDevSponsorClient } from "../../client";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

import type { Credential } from "../../client/passkey-namespace";
import type { PasskeySigner } from "../../passkey/types";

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

function makeCredential() {
  return {
    credentialId: new Uint8Array([1, 2, 3]),
    publicKeyBytes: testPasskeyKeypair().publicKey,
    rpId: "t",
  };
}

function makeClient() {
  return createZeroDevSponsorClient({
    projectId: "abc",
    network: "devnet",
    createPasskeySigner: stubPasskeySigner,
  });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

const PERMISSIONS = { kind: "guardrails" as const, solWeeklyLimitLamports: 7n };

let harness: HarnessHandle | undefined;

beforeEach(async () => {
  lastBuildParams = undefined;
  swigMock.reset();
  // Roles needed for the eager attach path after createAccount.
  swigMock.patchKnobs({
    rolesByAuthority: [
      { id: 0, isSessionBased: () => true },
      { id: 1, isSessionBased: () => false },
    ],
  });
  const sponsorKp = await generateKeyPairSigner();
  harness = installFetchHarness({ feePayer: sponsorKp.address });
});

afterEach(() => {
  harness?.restore();
  harness = undefined;
});

describe("createAccount permissions forwarding", () => {
  it("forwards permissions to buildCreateMultiAuthoritySwigTx", async () => {
    const client = makeClient();
    await client.passkey.createAccount({
      credential: makeCredential(),
      authorities: ["session", "direct"],
      permissions: PERMISSIONS,
      confirm: false,
    });

    expect(lastBuildParams?.permissions).toEqual(PERMISSIONS);
  });

  it("createAccountWithSession forwards permissions through the inner createAccount", async () => {
    const client = makeClient();
    // createAccountWithSession calls createAccount then tries createSession.
    // Session creation may fail (no on-chain swig) → kind: "session_failed".
    // That's fine — we only care that permissions reached the builder.
    await client.passkey.createAccountWithSession({
      credential: makeCredential(),
      sessionDurationSlots: 1_000n,
      permissions: PERMISSIONS,
    });

    expect(lastBuildParams?.permissions).toEqual(PERMISSIONS);
  });
});
