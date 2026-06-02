import { describe, it, expect, mock, beforeEach } from "bun:test";
import { address, type Address } from "@solana/kit";

// --- Module-level upstream stubs ----------------------------------------
type FakeRole = { id: number; isSessionBased: () => boolean };
type FakeSwig = {
  findRolesByAuthorityAddress: (pubkey: Uint8Array) => FakeRole[];
  findRoleBySessionKey: (sessionKey: Address) => FakeRole | null;
};

// Tests update these between cases. The mock factory reads them at call
// time so per-test state flows through without re-mocking the module.
let stubSwig: FakeSwig = {
  findRolesByAuthorityAddress: () => [],
  findRoleBySessionKey: () => null,
};
let getCreateSessionArgs: unknown[] = [];

// NB: mock.module factory is hoisted above the `address` import.
// Don't call address() inside the factory body — call it lazily inside
// each mock function so the import has resolved by then.
mock.module("@swig-wallet/kit", () => {
  return {
    get SWIG_PROGRAM_ADDRESS() {
      return address("swigypWHEksbC64pWKwah1WTeh9JXwx8H1rJHLdbQMB");
    },
    fetchSwig: async () => stubSwig,
    getCreateSessionInstructions: async (
      swig: unknown,
      parentRoleId: number,
      sessionKey: Address,
      duration: bigint,
      options: unknown,
    ) => {
      getCreateSessionArgs = [swig, parentRoleId, sessionKey, duration, options];
      return [
        {
          programAddress: address(
            "swigypWHEksbC64pWKwah1WTeh9JXwx8H1rJHLdbQMB",
          ),
          accounts: [],
          data: new Uint8Array([0xcd]),
        },
      ];
    },
  };
});

import { createSessionKey } from "../../passkey/session";
import { testPasskeyKeypair, mockSolanaRpc } from "./helpers";
import type { SponsorshipRpc } from "../../sponsorship";

const SPONSOR = "FeePayer11111111111111111111111111111111111";
const WALLET = address("So11111111111111111111111111111111111111112");

function makeSponsorshipRpc(opts: {
  feePayer: string;
  signature?: string;
}): SponsorshipRpc {
  return {
    getFeePayer: () => ({ send: async () => address(opts.feePayer) }),
    requestSponsorship: () => ({
      send: async () => ({
        signature: opts.signature ?? "1".repeat(64),
        feePayer: opts.feePayer,
        fee: 5000,
        message: "" as never,
      }),
    }),
  } as unknown as SponsorshipRpc;
}

function makePasskeySigner(publicKeyBytes: Uint8Array) {
  return {
    publicKeyBytes,
    credentialId: new Uint8Array([1]),
    rpId: "app.test",
    sign: mock(async () => ({
      signature: new Uint8Array(64),
      authenticatorData: new Uint8Array(37),
      clientDataJSON: new TextEncoder().encode(
        '{"type":"webauthn.get","challenge":"","origin":"https://app.test"}',
      ),
    })),
  };
}

// =========================================================================

describe("createSessionKey", () => {
  beforeEach(() => {
    getCreateSessionArgs = [];
    stubSwig = {
      findRolesByAuthorityAddress: () => [
        { id: 0, isSessionBased: () => true },
      ],
      findRoleBySessionKey: () => null,
    };
  });

  it("generates a fresh ed25519 session keypair per call", async () => {
    const passkeyPub = testPasskeyKeypair().publicKey;

    const a = await createSessionKey({
      wallet: WALLET,
      passkeySigner: makePasskeySigner(passkeyPub),
      durationSlots: 1_000n,
      sponsorshipRpc: makeSponsorshipRpc({ feePayer: SPONSOR }),
      solanaRpc: mockSolanaRpc({ slot: 100n }),
    });
    const b = await createSessionKey({
      wallet: WALLET,
      passkeySigner: makePasskeySigner(passkeyPub),
      durationSlots: 1_000n,
      sponsorshipRpc: makeSponsorshipRpc({ feePayer: SPONSOR }),
      solanaRpc: mockSolanaRpc({ slot: 100n }),
    });

    expect(a.session.signer.address).not.toBe(b.session.signer.address);
  });

  it("sets expiresAtSlot = currentSlot + durationSlots", async () => {
    const result = await createSessionKey({
      wallet: WALLET,
      passkeySigner: makePasskeySigner(testPasskeyKeypair().publicKey),
      durationSlots: 1_000n,
      sponsorshipRpc: makeSponsorshipRpc({ feePayer: SPONSOR }),
      solanaRpc: mockSolanaRpc({ slot: 100n }),
    });
    expect(result.session.expiresAtSlot).toBe(1_100n);
  });

  it("calls getCreateSessionInstructions with parent role id, session pubkey, duration, sponsor as payer", async () => {
    stubSwig = {
      findRolesByAuthorityAddress: () => [
        { id: 4, isSessionBased: () => true },
      ],
      findRoleBySessionKey: () => null,
    };

    const result = await createSessionKey({
      wallet: WALLET,
      passkeySigner: makePasskeySigner(testPasskeyKeypair().publicKey),
      durationSlots: 1_500n,
      sponsorshipRpc: makeSponsorshipRpc({ feePayer: SPONSOR }),
      solanaRpc: mockSolanaRpc({ slot: 100n }),
    });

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
    expect(options.payer).toBe(SPONSOR);
    expect(typeof options.signingFn).toBe("function");
    expect(options.currentSlot).toBe(100n);
  });

  it("uses the session-backed passkey role when direct and session roles both match", async () => {
    stubSwig = {
      findRolesByAuthorityAddress: () => [
        { id: 4, isSessionBased: () => false },
        { id: 5, isSessionBased: () => true },
      ],
      findRoleBySessionKey: () => null,
    };

    await createSessionKey({
      wallet: WALLET,
      passkeySigner: makePasskeySigner(testPasskeyKeypair().publicKey),
      durationSlots: 1_500n,
      sponsorshipRpc: makeSponsorshipRpc({ feePayer: SPONSOR }),
      solanaRpc: mockSolanaRpc({ slot: 100n }),
    });

    const [, parentRoleId] = getCreateSessionArgs as [unknown, number];
    expect(parentRoleId).toBe(5);
  });

  it("returns the sponsor's signature", async () => {
    const result = await createSessionKey({
      wallet: WALLET,
      passkeySigner: makePasskeySigner(testPasskeyKeypair().publicKey),
      durationSlots: 1_000n,
      sponsorshipRpc: makeSponsorshipRpc({
        feePayer: SPONSOR,
        signature: "abcd".repeat(16),
      }),
      solanaRpc: mockSolanaRpc({ slot: 100n }),
    });
    expect(result.signature).toBe("abcd".repeat(16));
  });

  it("rejects durationSlots beyond MAX_SESSION_SLOTS", async () => {
    await expect(
      createSessionKey({
        wallet: WALLET,
        passkeySigner: makePasskeySigner(testPasskeyKeypair().publicKey),
        durationSlots: 999_999_999n,
        sponsorshipRpc: makeSponsorshipRpc({ feePayer: SPONSOR }),
        solanaRpc: mockSolanaRpc({ slot: 100n }),
      }),
    ).rejects.toThrow(/max session/i);
  });

  it("throws when no role matches the passkey pubkey", async () => {
    stubSwig = {
      findRolesByAuthorityAddress: () => [],
      findRoleBySessionKey: () => null,
    };
    await expect(
      createSessionKey({
        wallet: WALLET,
        passkeySigner: makePasskeySigner(testPasskeyKeypair().publicKey),
        durationSlots: 1_000n,
        sponsorshipRpc: makeSponsorshipRpc({ feePayer: SPONSOR }),
        solanaRpc: mockSolanaRpc({ slot: 100n }),
      }),
    ).rejects.toThrow(/no session passkey role/i);
  });
});
