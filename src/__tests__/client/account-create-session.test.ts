import { describe, it, expect, beforeEach, afterEach, mock } from "bun:test";
import {
  type Address,
  address,
  generateKeyPairSigner,
} from "@solana/kit";

import { testPasskeyKeypair } from "../passkey/helpers";
import {
  buildSwigKitMockFactory,
  DEFAULT_WALLET_SIGNATURE,
  installFetchHarness,
  type HarnessHandle,
} from "../helpers/client-harness";

// =========================================================================
// Module-level @swig-wallet/kit stub. `mock.module` runs at module load,
// so the factory has to be wired up here; per-test knobs are pushed in
// via `setKnobs(...)` in `beforeEach`. Default knobs return a single
// session-based role so `requireSessionPasskeyRoleId` resolves cleanly.
// =========================================================================
const swigMock = buildSwigKitMockFactory({
  rolesByAuthority: [{ id: 0, isSessionBased: () => true }],
});
mock.module("@swig-wallet/kit", swigMock.factory);

import { attachAccount } from "../../client/account";
import { createZeroDevSponsorClient } from "../../client";
import { MAX_SESSION_SLOTS } from "../../passkey/constants";
import type {
  PasskeySigner,
  PasskeyWallet,
} from "../../passkey/types";

const TEST_SIGNATURE = DEFAULT_WALLET_SIGNATURE;
const WALLET_ADDR = address("So11111111111111111111111111111111111111112");
let TEST_FEE_PAYER: Address;
let harness: HarnessHandle | undefined;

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

function makeClient() {
  return createZeroDevSponsorClient({
    projectId: "abc",
    network: "devnet",
  });
}

beforeEach(async () => {
  swigMock.reset();
  swigMock.setKnobs({
    rolesByAuthority: [{ id: 0, isSessionBased: () => true }],
  });
  const sponsorKp = await generateKeyPairSigner();
  TEST_FEE_PAYER = sponsorKp.address;
});
afterEach(() => {
  harness?.restore();
  harness = undefined;
});

describe("account.createSession", () => {
  it("honors the client fee-payer cache (no zd_getFeePayer per session create after warm)", async () => {
    harness = installFetchHarness({
      feePayer: TEST_FEE_PAYER,
      currentSlot: 100,
    });
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;
    const account = await attachAccount({
      wallet: makeWallet(pub),
      client,
    });
    const passkeySigner = makePasskeySigner(pub);

    await account.createSession({ durationSlots: 1_000n, passkeySigner });
    await account.createSession({ durationSlots: 1_000n, passkeySigner });

    // Cache TTL is 5 minutes; the second create must hit cache.
    expect(harness.countCalls("zd_getFeePayer")).toBeLessThanOrEqual(1);
    expect(swigMock.counters.getCreateSessionInstructionsCalls).toBe(2);
  });

  it("rejects durationSlots > MAX_SESSION_SLOTS", async () => {
    harness = installFetchHarness({
      feePayer: TEST_FEE_PAYER,
      currentSlot: 100,
    });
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
    harness = installFetchHarness({
      feePayer: TEST_FEE_PAYER,
      currentSlot: 100,
    });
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
    harness = installFetchHarness({
      feePayer: TEST_FEE_PAYER,
      currentSlot: 500,
    });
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
    harness = installFetchHarness({
      feePayer: TEST_FEE_PAYER,
      currentSlot: 500,
      statusQueue: [null, { confirmationStatus: "confirmed", err: null }],
    });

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
    expect(harness.countCalls("getSignatureStatuses")).toBeGreaterThanOrEqual(2);
  });

  it("throws SessionConfirmationError on confirmation timeout (kind: 'timeout')", async () => {
    harness = installFetchHarness({
      feePayer: TEST_FEE_PAYER,
      currentSlot: 500,
      // Always pending → exhausts maxAttempts → timeout.
      statusQueue: [null],
    });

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
    harness = installFetchHarness({
      feePayer: TEST_FEE_PAYER,
      currentSlot: 500,
    });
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
    expect(harness.countCalls("getSignatureStatuses")).toBe(0);
  });
});

