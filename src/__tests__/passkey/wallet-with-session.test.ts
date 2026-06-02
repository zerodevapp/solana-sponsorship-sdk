import { describe, it, expect, mock, beforeEach } from "bun:test";
import {
  address,
  getAddressDecoder,
  type Address,
  type Commitment,
} from "@solana/kit";

// --- Upstream stubs (factory hoisted; call address() lazily) ----------
type FakeSwig = {
  findRolesByAuthorityAddress: (pubkey: Uint8Array) => {
    id: number;
    isSessionBased: () => boolean;
  }[];
  findRoleBySessionKey: (sessionKey: Address) => { id: number } | null;
};

let stubSwig: FakeSwig = {
  findRolesByAuthorityAddress: () => [{ id: 0, isSessionBased: () => true }],
  findRoleBySessionKey: () => null,
};
let sessionCreationShouldFail = false;
let createSessionInstructionCalls = 0;
let sessionCreationRequiresConfirmedWallet = false;
let walletConfirmed = true;

mock.module("@swig-wallet/kit", () => {
  return {
    get SWIG_PROGRAM_ADDRESS() {
      return address("swigypWHEksbC64pWKwah1WTeh9JXwx8H1rJHLdbQMB");
    },
    fetchSwig: async () => stubSwig,
    findSwigPda: async (walletId: Uint8Array) => {
      // Deterministic stub: base58-encode the walletId so different inputs
      // yield different addresses. Note: bun's mock.module is global, so this
      // mock leaks across test files — keeping it input-sensitive avoids
      // breaking wallet.test.ts's "fresh random walletId" assertion.
      const bytes = new Uint8Array(32);
      bytes.set(walletId.subarray(0, 32));
      return getAddressDecoder().decode(bytes);
    },
    getCreateSwigInstruction: async () => ({
      programAddress: address(
        "swigypWHEksbC64pWKwah1WTeh9JXwx8H1rJHLdbQMB",
      ),
      accounts: [],
      data: new Uint8Array([0xee]),
    }),
    getSignInstructions: async () => [],
    getCreateSessionInstructions: async () => {
      createSessionInstructionCalls++;
      if (sessionCreationRequiresConfirmedWallet && !walletConfirmed) {
        throw new Error("session created before wallet confirmed");
      }
      if (sessionCreationShouldFail) {
        throw new Error("upstream simulated failure");
      }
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
  createPasskeyWalletWithSession,
} from "../../passkey/session";
import { SessionBootstrapError } from "../../passkey/errors";
import { testPasskeyKeypair } from "./helpers";
import type { SponsorshipRpc } from "../../sponsorship";

const SPONSOR = "FeePayer11111111111111111111111111111111111";

function makeSponsorshipRpc(opts: {
  feePayer: string;
  walletSig: string;
  sessionSig: string;
}): SponsorshipRpc {
  let callCount = 0;
  return {
    getFeePayer: () => ({ send: async () => address(opts.feePayer) }),
    requestSponsorship: () => ({
      send: async () => {
        callCount++;
        return {
          signature: callCount === 1 ? opts.walletSig : opts.sessionSig,
          feePayer: opts.feePayer,
          fee: 5000,
          message: "" as never,
        };
      },
    }),
  } as unknown as SponsorshipRpc;
}

function mockSolanaRpc(opts: {
  signatureStatuses?: Array<null | { confirmationStatus: Commitment; err: unknown }>;
  signatureStatusError?: Error;
} = {}) {
  const signatureStatuses = opts.signatureStatuses ?? [
    { confirmationStatus: "confirmed" as const, err: null },
  ];
  let statusIndex = 0;
  const getSignatureStatuses = mock(async () => {
    if (opts.signatureStatusError) throw opts.signatureStatusError;
    const status = signatureStatuses[Math.min(statusIndex, signatureStatuses.length - 1)];
    statusIndex++;
    if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") {
      walletConfirmed = true;
    }
    return {
      value: [
        status && {
          confirmations: 1n,
          slot: 100n,
          status: { Ok: null },
          ...status,
        },
      ],
    };
  });

  return {
    getLatestBlockhash: () => ({
      send: async () => ({
        value: {
          blockhash: "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi",
          lastValidBlockHeight: 100n,
        },
      }),
    }),
    getSlot: () => ({ send: async () => 100n }),
    getSignatureStatuses: () => ({ send: getSignatureStatuses }),
    getSignatureStatusesMock: getSignatureStatuses,
  } as any;
}

function makePasskeySigner(publicKeyBytes: Uint8Array) {
  return {
    publicKeyBytes,
    credentialId: new Uint8Array([1, 2, 3]),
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

describe("createPasskeyWalletWithSession", () => {
  beforeEach(() => {
    sessionCreationShouldFail = false;
    createSessionInstructionCalls = 0;
    sessionCreationRequiresConfirmedWallet = false;
    walletConfirmed = true;
    stubSwig = {
      findRolesByAuthorityAddress: () => [
        { id: 0, isSessionBased: () => true },
      ],
      findRoleBySessionKey: () => null,
    };
  });

  it("rejects invalid wallet confirmation config before broadcasting wallet creation", async () => {
    const requestSponsorship = mock(() => ({
      send: async () => {
        throw new Error("wallet creation should not broadcast");
      },
    }));
    const sponsorshipRpc = {
      getFeePayer: () => ({ send: async () => address(SPONSOR) }),
      requestSponsorship,
    } as unknown as SponsorshipRpc;

    await expect(
      createPasskeyWalletWithSession({
        sponsorshipRpc,
        solanaRpc: mockSolanaRpc(),
        credentialId: new Uint8Array([1]),
        publicKeyBytes: testPasskeyKeypair().publicKey,
        passkeySigner: makePasskeySigner(testPasskeyKeypair().publicKey),
        sessionDurationSlots: 1_000n,
        walletConfirmation: { maxAttempts: 0 },
      }),
    ).rejects.toThrow(/maxAttempts/);
    expect(requestSponsorship).not.toHaveBeenCalled();
  });

  it("happy path: returns wallet + both signatures + session", async () => {
    const pub = testPasskeyKeypair().publicKey;
    const result = await createPasskeyWalletWithSession({
      sponsorshipRpc: makeSponsorshipRpc({
        feePayer: SPONSOR,
        walletSig: "w".repeat(64),
        sessionSig: "s".repeat(64),
      }),
      solanaRpc: mockSolanaRpc(),
      credentialId: new Uint8Array([1, 2, 3]),
      publicKeyBytes: pub,
      passkeySigner: makePasskeySigner(pub),
      sessionDurationSlots: 1_000n,
    });

    expect("session" in result).toBe(true);
    if (!("session" in result)) throw new Error("type narrowing");
    expect(result.walletSignature).toBe("w".repeat(64));
    expect(result.sessionSignature).toBe("s".repeat(64));
    expect(result.session.expiresAtSlot).toBe(1_100n);
    expect(result.wallet.publicKeyBytes).toEqual(pub);
  });

  it("waits for wallet creation confirmation before creating the session", async () => {
    const pub = testPasskeyKeypair().publicKey;
    walletConfirmed = false;
    sessionCreationRequiresConfirmedWallet = true;
    const solanaRpc = mockSolanaRpc({
      signatureStatuses: [
        null,
        { confirmationStatus: "confirmed", err: null },
      ],
    });

    const result = await createPasskeyWalletWithSession({
      sponsorshipRpc: makeSponsorshipRpc({
        feePayer: SPONSOR,
        walletSig: "w".repeat(64),
        sessionSig: "s".repeat(64),
      }),
      solanaRpc,
      credentialId: new Uint8Array([1, 2, 3]),
      publicKeyBytes: pub,
      passkeySigner: makePasskeySigner(pub),
      sessionDurationSlots: 1_000n,
      walletConfirmation: { intervalMs: 0, maxAttempts: 2 },
    });

    expect(solanaRpc.getSignatureStatusesMock).toHaveBeenCalledTimes(2);
    expect(createSessionInstructionCalls).toBe(1);
    expect("session" in result).toBe(true);
  });

  it("returns wallet plus sessionError when wallet confirmation remains unknown", async () => {
    const pub = testPasskeyKeypair().publicKey;
    const result = await createPasskeyWalletWithSession({
      sponsorshipRpc: makeSponsorshipRpc({
        feePayer: SPONSOR,
        walletSig: "w".repeat(64),
        sessionSig: "s".repeat(64),
      }),
      solanaRpc: mockSolanaRpc({ signatureStatuses: [null] }),
      credentialId: new Uint8Array([1, 2, 3]),
      publicKeyBytes: pub,
      passkeySigner: makePasskeySigner(pub),
      sessionDurationSlots: 1_000n,
      walletConfirmation: { intervalMs: 0, maxAttempts: 1 },
    });

    expect("sessionError" in result).toBe(true);
    if (!("sessionError" in result)) throw new Error("type narrowing");
    expect(result.walletSignature).toBe("w".repeat(64));
    expect(result.wallet.publicKeyBytes).toEqual(pub);
    expect(result.sessionError.message).toMatch(/wallet creation confirmation/i);
    expect(createSessionInstructionCalls).toBe(0);
  });

  it("propagates wallet confirmation RPC errors", async () => {
    const pub = testPasskeyKeypair().publicKey;

    await expect(
      createPasskeyWalletWithSession({
        sponsorshipRpc: makeSponsorshipRpc({
          feePayer: SPONSOR,
          walletSig: "w".repeat(64),
          sessionSig: "s".repeat(64),
        }),
        solanaRpc: mockSolanaRpc({
          signatureStatusError: new Error("rpc unavailable"),
        }),
        credentialId: new Uint8Array([1, 2, 3]),
        publicKeyBytes: pub,
        passkeySigner: makePasskeySigner(pub),
        sessionDurationSlots: 1_000n,
      }),
    ).rejects.toThrow(/rpc unavailable/);
    expect(createSessionInstructionCalls).toBe(0);
  });

  it("propagates explicit wallet creation transaction failures", async () => {
    const pub = testPasskeyKeypair().publicKey;

    await expect(
      createPasskeyWalletWithSession({
        sponsorshipRpc: makeSponsorshipRpc({
          feePayer: SPONSOR,
          walletSig: "w".repeat(64),
          sessionSig: "s".repeat(64),
        }),
        solanaRpc: mockSolanaRpc({
          signatureStatuses: [
            {
              confirmationStatus: "confirmed",
              err: { InstructionError: [0, "Custom"] },
            },
          ],
        }),
        credentialId: new Uint8Array([1, 2, 3]),
        publicKeyBytes: pub,
        passkeySigner: makePasskeySigner(pub),
        sessionDurationSlots: 1_000n,
      }),
    ).rejects.toThrow(/wallet creation transaction failed/i);
    expect(createSessionInstructionCalls).toBe(0);
  });

  it("partial-success: wallet succeeds but session fails -> returns wallet + sessionError", async () => {
    sessionCreationShouldFail = true;
    const pub = testPasskeyKeypair().publicKey;

    const result = await createPasskeyWalletWithSession({
      sponsorshipRpc: makeSponsorshipRpc({
        feePayer: SPONSOR,
        walletSig: "w".repeat(64),
        sessionSig: "s".repeat(64),
      }),
      solanaRpc: mockSolanaRpc(),
      credentialId: new Uint8Array([1, 2, 3]),
      publicKeyBytes: pub,
      passkeySigner: makePasskeySigner(pub),
      sessionDurationSlots: 1_000n,
    });

    expect("sessionError" in result).toBe(true);
    if (!("sessionError" in result)) throw new Error("type narrowing");
    expect(result.sessionError).toBeInstanceOf(SessionBootstrapError);
    expect(result.walletSignature).toBe("w".repeat(64));
    expect(result.wallet.publicKeyBytes).toEqual(pub);
  });

  it("wallet creation failure propagates (no partial result wrapped)", async () => {
    const failingSponsorRpc = {
      getFeePayer: () => ({ send: async () => address(SPONSOR) }),
      requestSponsorship: () => ({
        send: async () => {
          throw new Error("simulated wallet creation network failure");
        },
      }),
    } as unknown as SponsorshipRpc;

    await expect(
      createPasskeyWalletWithSession({
        sponsorshipRpc: failingSponsorRpc,
        solanaRpc: mockSolanaRpc(),
        credentialId: new Uint8Array([1]),
        publicKeyBytes: testPasskeyKeypair().publicKey,
        passkeySigner: makePasskeySigner(testPasskeyKeypair().publicKey),
        sessionDurationSlots: 1_000n,
      }),
    ).rejects.toThrow(/simulated wallet creation/);
  });
});
