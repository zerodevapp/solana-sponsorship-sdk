import { describe, it, expect } from "bun:test";
import { address, type Address } from "@solana/kit";
import { findSwigPda } from "@swig-wallet/kit";

import {
  createDirectPasskeyWallet,
  createPasskeyWallet,
} from "../../passkey/wallet";
import { testPasskeyKeypair } from "./helpers";
import type { SponsorshipRpc } from "../../sponsorship";

const SPONSOR = "FeePayer11111111111111111111111111111111111";

function makeSponsorshipRpc(opts: {
  feePayer: string;
  signature: string;
  onRequest?: (request: unknown) => void;
}): SponsorshipRpc {
  return {
    getFeePayer: () => ({ send: async () => address(opts.feePayer) }),
    requestSponsorship: (request: unknown) => ({
      send: async () => {
        opts.onRequest?.(request);
        return {
          signature: opts.signature,
          feePayer: opts.feePayer,
          fee: 5000,
          message: "" as never,
        };
      },
    }),
  } as unknown as SponsorshipRpc;
}

function mockSolanaRpc() {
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
  } as any;
}

describe("createPasskeyWallet", () => {
  it("returns wallet metadata with credential, pubkey, and swig PDA", async () => {
    const credentialId = new Uint8Array([1, 2, 3, 4]);
    const publicKeyBytes = testPasskeyKeypair().publicKey;
    const walletId = new Uint8Array(32).fill(7);

    const result = await createPasskeyWallet({
      sponsorshipRpc: makeSponsorshipRpc({
        feePayer: SPONSOR,
        signature: "x".repeat(64),
      }),
      solanaRpc: mockSolanaRpc(),
      credentialId,
      publicKeyBytes,
      walletId,
    });

    expect(result.wallet.credentialId).toEqual(credentialId);
    expect(result.wallet.publicKeyBytes).toEqual(publicKeyBytes);
    expect(result.wallet.address).toBe(await findSwigPda(walletId));
  });

  it("returns the sponsor's signature", async () => {
    const result = await createPasskeyWallet({
      sponsorshipRpc: makeSponsorshipRpc({
        feePayer: SPONSOR,
        signature: "abcd".repeat(16),
      }),
      solanaRpc: mockSolanaRpc(),
      credentialId: new Uint8Array([1]),
      publicKeyBytes: testPasskeyKeypair().publicKey,
    });

    expect(result.signature).toBe("abcd".repeat(16));
  });

  it("submits a base64-encoded wire transaction to requestSponsorship", async () => {
    let captured: unknown = null;
    await createPasskeyWallet({
      sponsorshipRpc: makeSponsorshipRpc({
        feePayer: SPONSOR,
        signature: "x".repeat(64),
        onRequest: (req) => {
          captured = req;
        },
      }),
      solanaRpc: mockSolanaRpc(),
      credentialId: new Uint8Array([1]),
      publicKeyBytes: testPasskeyKeypair().publicKey,
    });

    expect(Array.isArray(captured)).toBe(true);
    expect(typeof (captured as string[])[0]).toBe("string");
    expect((captured as string[])[0].length).toBeGreaterThan(0);
  });
});

describe("createDirectPasskeyWallet", () => {
  it("returns direct wallet metadata with credential, pubkey, and swig PDA", async () => {
    const credentialId = new Uint8Array([5, 6, 7, 8]);
    const publicKeyBytes = testPasskeyKeypair(9).publicKey;
    const walletId = new Uint8Array(32).fill(11);

    const result = await createDirectPasskeyWallet({
      sponsorshipRpc: makeSponsorshipRpc({
        feePayer: SPONSOR,
        signature: "z".repeat(64),
      }),
      solanaRpc: mockSolanaRpc(),
      credentialId,
      publicKeyBytes,
      walletId,
    });

    expect(result.wallet.credentialId).toEqual(credentialId);
    expect(result.wallet.publicKeyBytes).toEqual(publicKeyBytes);
    expect(result.wallet.address).toBe(await findSwigPda(walletId));
    expect(result.signature).toBe("z".repeat(64));
  });
});
