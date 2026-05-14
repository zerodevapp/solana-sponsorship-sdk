import { describe, it, expect, mock, beforeEach } from "bun:test";
import {
  address,
  generateKeyPairSigner,
  getBase64EncodedWireTransaction,
  type Address,
  type KeyPairSigner,
} from "@solana/kit";

// --- Module-level upstream stubs ----------------------------------------
type FakeRole = { id: number };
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
let currentSessionSignerAddress: Address = address(
  "11111111111111111111111111111111",
);
let getSignInstructionsArgs: unknown[] = [];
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
    getSignInstructions: async (
      swig: unknown,
      roleId: number,
      innerIxs: unknown[],
      withSubAccount: boolean,
      options: unknown,
    ) => {
      getSignInstructionsArgs = [swig, roleId, innerIxs, withSubAccount, options];
      return [
        {
          programAddress: address(
            "swigypWHEksbC64pWKwah1WTeh9JXwx8H1rJHLdbQMB",
          ),
          accounts: [
            {
              address: currentSessionSignerAddress,
              role: 3, // ReadonlySigner: isWritable=false, isSigner=true
            },
          ],
          data: new Uint8Array([0xab]),
        },
      ];
    },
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

import {
  buildSessionSignedTransaction,
  createSessionKey,
} from "../../passkey/session";
import { SessionExpiredError } from "../../passkey/errors";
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

async function makeSession(opts: { expiresAtSlot: bigint }): Promise<{
  signer: KeyPairSigner;
  expiresAtSlot: bigint;
}> {
  const signer = await generateKeyPairSigner();
  currentSessionSignerAddress = signer.address;
  return { signer, expiresAtSlot: opts.expiresAtSlot };
}

// =========================================================================

describe("buildSessionSignedTransaction", () => {
  beforeEach(() => {
    getSignInstructionsArgs = [];
    stubSwig = {
      findRolesByAuthorityAddress: () => [{ id: 0 }],
      findRoleBySessionKey: () => ({ id: 0 }),
    };
  });

  it("throws SessionExpiredError when currentSlot >= expiresAtSlot", async () => {
    const session = await makeSession({ expiresAtSlot: 100n });

    const promise =
      buildSessionSignedTransaction({
        wallet: WALLET,
        session,
        sponsorshipRpc: makeSponsorshipRpc({ feePayer: SPONSOR }),
        solanaRpc: mockSolanaRpc({ slot: 100n }),
        innerInstructions: [],
      });

    await expect(promise).rejects.toBeInstanceOf(SessionExpiredError);
    await expect(promise).rejects.toMatchObject({
      currentSlot: 100n,
      expiresAtSlot: 100n,
    });
  });

  it("does not invoke the passkey signer (session path bypasses passkey)", async () => {
    const session = await makeSession({ expiresAtSlot: 5_000n });
    const passkeySigner = makePasskeySigner(testPasskeyKeypair().publicKey);

    await buildSessionSignedTransaction({
      wallet: WALLET,
      session,
      sponsorshipRpc: makeSponsorshipRpc({ feePayer: SPONSOR }),
      solanaRpc: mockSolanaRpc({ slot: 100n }),
      innerInstructions: [],
    });

    expect(passkeySigner.sign).not.toHaveBeenCalled();
  });

  it("calls upstream getSignInstructions without signingFn or currentSlot in options", async () => {
    const session = await makeSession({ expiresAtSlot: 5_000n });
    stubSwig = {
      findRolesByAuthorityAddress: () => [{ id: 7 }],
      findRoleBySessionKey: () => ({ id: 7 }),
    };

    await buildSessionSignedTransaction({
      wallet: WALLET,
      session,
      sponsorshipRpc: makeSponsorshipRpc({ feePayer: SPONSOR }),
      solanaRpc: mockSolanaRpc({ slot: 100n }),
      innerInstructions: [],
    });

    const [, roleId, , withSubAccount, options] = getSignInstructionsArgs as [
      unknown,
      number,
      unknown,
      boolean,
      Record<string, unknown>,
    ];
    expect(roleId).toBe(7);
    expect(withSubAccount).toBe(false);
    expect(options.payer).toBe(SPONSOR);
    expect(options.signingFn).toBeUndefined();
    expect(options.currentSlot).toBeUndefined();
  });

  it("finds the role through Swig's session-key lookup", async () => {
    const session = await makeSession({ expiresAtSlot: 5_000n });
    stubSwig = {
      findRolesByAuthorityAddress: () => [],
      findRoleBySessionKey: (sessionKey) => (
        sessionKey === session.signer.address ? { id: 9 } : null
      ),
    };

    await buildSessionSignedTransaction({
      wallet: WALLET,
      session,
      sponsorshipRpc: makeSponsorshipRpc({ feePayer: SPONSOR }),
      solanaRpc: mockSolanaRpc({ slot: 100n }),
      innerInstructions: [],
    });

    const [, roleId] = getSignInstructionsArgs as [unknown, number];
    expect(roleId).toBe(9);
  });

  it("returns a compiled transaction with the session signer's signature filled in", async () => {
    const session = await makeSession({ expiresAtSlot: 5_000n });

    const transaction = await buildSessionSignedTransaction({
      wallet: WALLET,
      session,
      sponsorshipRpc: makeSponsorshipRpc({ feePayer: SPONSOR }),
      solanaRpc: mockSolanaRpc({ slot: 100n }),
      innerInstructions: [],
    });

    expect(transaction.signatures[session.signer.address]).toBeInstanceOf(
      Uint8Array,
    );
    expect(transaction.signatures[SPONSOR as Address]).toBeNull();
  });

  it("returns a transaction that survives base64 wire encoding", async () => {
    const session = await makeSession({ expiresAtSlot: 5_000n });

    const transaction = await buildSessionSignedTransaction({
      wallet: WALLET,
      session,
      sponsorshipRpc: makeSponsorshipRpc({ feePayer: SPONSOR }),
      solanaRpc: mockSolanaRpc(),
      innerInstructions: [],
    });

    expect(typeof getBase64EncodedWireTransaction(transaction)).toBe("string");
  });
});

// =========================================================================

describe("createSessionKey", () => {
  beforeEach(() => {
    getCreateSessionArgs = [];
    stubSwig = {
      findRolesByAuthorityAddress: () => [{ id: 0 }],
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
      findRolesByAuthorityAddress: () => [{ id: 4 }],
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
    ).rejects.toThrow(/no role found for passkey/i);
  });
});
