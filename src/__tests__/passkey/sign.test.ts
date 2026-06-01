import { describe, it, expect, mock, beforeEach } from "bun:test";
import { AccountRole, address, type Address } from "@solana/kit";

// --- Module-level stubs for @swig-wallet/kit ----------------------------
// We need to fake fetchSwig and getSignInstructions so we can verify the
// wiring around them (sponsor as payer, currentSlot, signingFn) without
// constructing a real swig account.
type FakeRole = {
  id: number;
  authority: { publicKeyBytes: Uint8Array };
  isSessionBased: () => boolean;
};
type FakeSwig = {
  findRolesByAuthorityAddress: (pubkey: Uint8Array) => FakeRole[];
};

let stubSwig: FakeSwig;
let getSignInstructionsArgs: unknown[] = [];
let returnedSignInstructions: Array<{
  programAddress: Address;
  accounts: Array<{ address: Address; role: AccountRole }>;
  data: Uint8Array;
}> = [];

mock.module("@swig-wallet/kit", () => {
  return {
    SWIG_PROGRAM_ADDRESS: address("swigypWHEksbC64pWKwah1WTeh9JXwx8H1rJHLdbQMB"),
    fetchSwig: async (_rpc: unknown, _wallet: Address) => stubSwig,
    getSignInstructions: async (
      swig: unknown,
      roleId: number,
      innerIxs: unknown[],
      withSubAccount: boolean,
      options: { signingFn: unknown; currentSlot: bigint; payer: Address },
    ) => {
      getSignInstructionsArgs = [swig, roleId, innerIxs, withSubAccount, options];
      return returnedSignInstructions;
    },
  };
});

import { buildPasskeySignedTransaction } from "../../passkey/sign";
import { testPasskeyKeypair, mockSolanaRpc, mockSponsorshipRpc } from "./helpers";

const SPONSOR = "FeePayer11111111111111111111111111111111111";
const WALLET = address("So11111111111111111111111111111111111111112");

function makeStubSwigWithRole(passkeyPub: Uint8Array, roleId: number): FakeSwig {
  return {
    findRolesByAuthorityAddress: (pubkey) => {
      if (
        pubkey.length === passkeyPub.length &&
        pubkey.every((b, i) => b === passkeyPub[i])
      ) {
        return [
          {
            id: roleId,
            authority: { publicKeyBytes: pubkey },
            isSessionBased: () => false,
          },
        ];
      }
      return [];
    },
  };
}

function makeSigner(publicKeyBytes: Uint8Array) {
  return {
    publicKeyBytes,
    credentialId: new Uint8Array([1]),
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

describe("buildPasskeySignedTransaction", () => {
  beforeEach(() => {
    getSignInstructionsArgs = [];
    returnedSignInstructions = [
      {
        programAddress: address(
          "swigypWHEksbC64pWKwah1WTeh9JXwx8H1rJHLdbQMB",
        ),
        accounts: [],
        data: new Uint8Array([0xab]),
      },
    ];
  });

  it("calls upstream getSignInstructions with sponsor as payer and currentSlot from RPC", async () => {
    const passkeyPub = testPasskeyKeypair().publicKey;
    stubSwig = makeStubSwigWithRole(passkeyPub, 3);

    await buildPasskeySignedTransaction({
      wallet: WALLET,
      signer: makeSigner(passkeyPub),
      sponsorshipRpc: mockSponsorshipRpc({ feePayer: SPONSOR }),
      solanaRpc: mockSolanaRpc({ slot: 200n }),
      innerInstructions: [],
    });

    const [, roleId, , withSubAccount, options] = getSignInstructionsArgs as [
      unknown,
      number,
      unknown,
      boolean,
      { signingFn: unknown; currentSlot: bigint; payer: Address },
    ];

    expect(roleId).toBe(3);
    expect(withSubAccount).toBe(false);
    expect(options.payer).toBe(SPONSOR);
    expect(options.currentSlot).toBe(200n);
    expect(typeof options.signingFn).toBe("function");
  });

  it("selects the direct passkey role when a session passkey role also matches", async () => {
    const passkeyPub = testPasskeyKeypair().publicKey;
    stubSwig = {
      findRolesByAuthorityAddress: (pubkey) => {
        if (
          pubkey.length !== passkeyPub.length ||
          !pubkey.every((b, i) => b === passkeyPub[i])
        ) {
          return [];
        }
        return [
          {
            id: 4,
            authority: { publicKeyBytes: pubkey },
            isSessionBased: () => true,
          },
          {
            id: 5,
            authority: { publicKeyBytes: pubkey },
            isSessionBased: () => false,
          },
        ];
      },
    };

    await buildPasskeySignedTransaction({
      wallet: WALLET,
      signer: makeSigner(passkeyPub),
      sponsorshipRpc: mockSponsorshipRpc({ feePayer: SPONSOR }),
      solanaRpc: mockSolanaRpc({ slot: 200n }),
      innerInstructions: [],
    });

    const [, roleId] = getSignInstructionsArgs as [unknown, number];
    expect(roleId).toBe(5);
  });

  it("returns a compiled transaction whose sponsor sig slot is empty (server fills it)", async () => {
    const passkeyPub = testPasskeyKeypair().publicKey;
    stubSwig = makeStubSwigWithRole(passkeyPub, 0);

    const tx = await buildPasskeySignedTransaction({
      wallet: WALLET,
      signer: makeSigner(passkeyPub),
      sponsorshipRpc: mockSponsorshipRpc({ feePayer: SPONSOR }),
      solanaRpc: mockSolanaRpc(),
      innerInstructions: [],
    });

    expect(tx.signatures).toBeDefined();
    expect(tx.signatures[SPONSOR as any]).toBeNull();
    expect(tx.messageBytes).toBeInstanceOf(Uint8Array);
  });

  it("throws when no role matches the passkey pubkey on chain", async () => {
    const passkeyPub = testPasskeyKeypair().publicKey;
    stubSwig = { findRolesByAuthorityAddress: () => [] };

    await expect(
      buildPasskeySignedTransaction({
        wallet: WALLET,
        signer: makeSigner(passkeyPub),
        sponsorshipRpc: mockSponsorshipRpc({ feePayer: SPONSOR }),
        solanaRpc: mockSolanaRpc(),
        innerInstructions: [],
      }),
    ).rejects.toThrow(/no direct passkey role/i);
  });

  it("throws when the passkey path resolves to a transaction needing a non-sponsor signature", async () => {
    const passkeyPub = testPasskeyKeypair().publicKey;
    stubSwig = makeStubSwigWithRole(passkeyPub, 0);
    returnedSignInstructions = [
      {
        programAddress: address(
          "swigypWHEksbC64pWKwah1WTeh9JXwx8H1rJHLdbQMB",
        ),
        accounts: [
          {
            address: address("Session111111111111111111111111111111111111"),
            role: AccountRole.READONLY_SIGNER,
          },
        ],
        data: new Uint8Array([0xcd]),
      },
    ];

    await expect(
      buildPasskeySignedTransaction({
        wallet: WALLET,
        signer: makeSigner(passkeyPub),
        sponsorshipRpc: mockSponsorshipRpc({ feePayer: SPONSOR }),
        solanaRpc: mockSolanaRpc(),
        innerInstructions: [],
      }),
    ).rejects.toThrow(/session-authority signing path/i);
  });

  it("forwards innerInstructions through to upstream getSignInstructions", async () => {
    const passkeyPub = testPasskeyKeypair().publicKey;
    stubSwig = makeStubSwigWithRole(passkeyPub, 0);
    const innerIx = {
      programAddress: address("11111111111111111111111111111111"),
      accounts: [],
      data: new Uint8Array([7, 7, 7]),
    };

    await buildPasskeySignedTransaction({
      wallet: WALLET,
      signer: makeSigner(passkeyPub),
      sponsorshipRpc: mockSponsorshipRpc({ feePayer: SPONSOR }),
      solanaRpc: mockSolanaRpc(),
      innerInstructions: [innerIx],
    });

    const [, , forwardedInner] = getSignInstructionsArgs as [
      unknown,
      number,
      unknown[],
    ];
    expect(forwardedInner).toEqual([innerIx]);
  });
});
