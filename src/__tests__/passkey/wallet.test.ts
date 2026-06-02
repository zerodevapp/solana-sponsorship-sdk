import { describe, it, expect } from "bun:test";
import { address, type Address } from "@solana/kit";
import {
  Actions,
  createSecp256r1AuthorityInfo,
  createSecp256r1SessionAuthorityInfo,
} from "@swig-wallet/lib";
import { getCreateSwigInstruction, findSwigPda } from "@swig-wallet/kit";

import {
  buildCreateDirectPasskeyWalletTx,
  buildCreatePasskeyWalletTx,
} from "../../passkey/wallet";
import { MAX_SESSION_SLOTS } from "../../passkey/constants";
import {
  mockSponsorshipRpc,
  mockSolanaRpc,
  testPasskeyKeypair,
  SWIG_PROGRAM_ID,
  programIdOf,
} from "./helpers";

const SPONSOR = "FeePayer11111111111111111111111111111111111";
const ROTATED_SPONSOR = "FeePayer22222222222222222222222222222222222";

describe("buildCreatePasskeyWalletTx", () => {
  it("builds exactly one swig create instruction", async () => {
    const result = await buildCreatePasskeyWalletTx({
      sponsorshipRpc: mockSponsorshipRpc({ feePayer: SPONSOR }),
      solanaRpc: mockSolanaRpc(),
      passkeyPublicKeyBytes: testPasskeyKeypair().publicKey,
    });

    expect(result.message.instructions).toHaveLength(1);
    expect(programIdOf(result.message.instructions[0])).toBe(SWIG_PROGRAM_ID);
  });

  it("derives walletAddress from findSwigPda(walletId)", async () => {
    const walletId = new Uint8Array(32).fill(7);
    const result = await buildCreatePasskeyWalletTx({
      sponsorshipRpc: mockSponsorshipRpc({ feePayer: SPONSOR }),
      solanaRpc: mockSolanaRpc(),
      passkeyPublicKeyBytes: testPasskeyKeypair().publicKey,
      walletId,
    });

    const expected = await findSwigPda(walletId);
    expect(result.walletAddress).toBe(expected);
    expect(result.walletId).toEqual(walletId);
  });

  it("uses a fresh random walletId per call when none provided", async () => {
    const passkeyPublicKeyBytes = testPasskeyKeypair().publicKey;
    const a = await buildCreatePasskeyWalletTx({
      sponsorshipRpc: mockSponsorshipRpc({ feePayer: SPONSOR }),
      solanaRpc: mockSolanaRpc(),
      passkeyPublicKeyBytes,
    });
    const b = await buildCreatePasskeyWalletTx({
      sponsorshipRpc: mockSponsorshipRpc({ feePayer: SPONSOR }),
      solanaRpc: mockSolanaRpc(),
      passkeyPublicKeyBytes,
    });

    expect(a.walletId).not.toEqual(b.walletId);
    expect(a.walletAddress).not.toBe(b.walletAddress);
  });

  it("uses session-capable Secp256r1 root authority and sponsor as ix payer", async () => {
    const walletId = new Uint8Array(32).fill(7);
    const passkeyPub = testPasskeyKeypair().publicKey;

    const expectedIx = await getCreateSwigInstruction({
      payer: address(SPONSOR),
      id: walletId,
      actions: Actions.set().all().get(),
      authorityInfo: createSecp256r1SessionAuthorityInfo(
        passkeyPub,
        MAX_SESSION_SLOTS,
      ),
    });

    const result = await buildCreatePasskeyWalletTx({
      sponsorshipRpc: mockSponsorshipRpc({ feePayer: SPONSOR }),
      solanaRpc: mockSolanaRpc(),
      passkeyPublicKeyBytes: passkeyPub,
      walletId,
    });

    const builtIx = result.message.instructions[0];
    expect(Array.from(builtIx.data as Uint8Array)).toEqual(
      Array.from(expectedIx.data as Uint8Array),
    );
    expect(builtIx.accounts!.map((a) => a.address)).toEqual(
      expectedIx.accounts!.map((a) => a.address),
    );
  });

  it("pins one sponsor fee payer for both the create ix and transaction fee payer", async () => {
    const walletId = new Uint8Array(32).fill(7);
    const passkeyPub = testPasskeyKeypair().publicKey;
    const feePayers = [address(SPONSOR), address(ROTATED_SPONSOR)];
    let feePayerCalls = 0;
    const expectedIx = await getCreateSwigInstruction({
      payer: address(SPONSOR),
      id: walletId,
      actions: Actions.set().all().get(),
      authorityInfo: createSecp256r1SessionAuthorityInfo(
        passkeyPub,
        MAX_SESSION_SLOTS,
      ),
    });

    const result = await buildCreatePasskeyWalletTx({
      sponsorshipRpc: {
        getFeePayer: () => ({
          send: async () => feePayers[feePayerCalls++],
        }),
        requestSponsorship: () => ({
          send: async () => ({
            signature: "1".repeat(64),
            feePayer: SPONSOR,
            fee: 5000,
            message: "" as never,
          }),
        }),
      },
      solanaRpc: mockSolanaRpc(),
      passkeyPublicKeyBytes: passkeyPub,
      walletId,
    });

    expect(feePayerCalls).toBe(1);
    expect(
      (result.message as { feePayer: { address: Address } }).feePayer.address,
    ).toBe(address(SPONSOR));
    expect(Array.from(result.message.instructions[0].data as Uint8Array)).toEqual(
      Array.from(expectedIx.data as Uint8Array),
    );
    expect(result.message.instructions[0].accounts!.map((a) => a.address)).toEqual(
      expectedIx.accounts!.map((a) => a.address),
    );
  });

  it("rejects non-33-byte or wrong-prefix passkey pubkey bytes", async () => {
    await expect(
      buildCreatePasskeyWalletTx({
        sponsorshipRpc: mockSponsorshipRpc({ feePayer: SPONSOR }),
        solanaRpc: mockSolanaRpc(),
        passkeyPublicKeyBytes: new Uint8Array(32),
      }),
    ).rejects.toThrow(/public key/i);
  });
});

describe("buildCreateDirectPasskeyWalletTx", () => {
  it("uses a direct Secp256r1 root authority and sponsor as ix payer", async () => {
    const walletId = new Uint8Array(32).fill(9);
    const passkeyPub = testPasskeyKeypair().publicKey;

    const expectedIx = await getCreateSwigInstruction({
      payer: address(SPONSOR),
      id: walletId,
      actions: Actions.set().all().get(),
      authorityInfo: createSecp256r1AuthorityInfo(passkeyPub),
    });

    const result = await buildCreateDirectPasskeyWalletTx({
      sponsorshipRpc: mockSponsorshipRpc({ feePayer: SPONSOR }),
      solanaRpc: mockSolanaRpc(),
      passkeyPublicKeyBytes: passkeyPub,
      walletId,
    });

    const builtIx = result.message.instructions[0];
    expect(Array.from(builtIx.data as Uint8Array)).toEqual(
      Array.from(expectedIx.data as Uint8Array),
    );
    expect(builtIx.accounts!.map((a) => a.address)).toEqual(
      expectedIx.accounts!.map((a) => a.address),
    );
    expect(result.walletAddress).toBe(await findSwigPda(walletId));
    expect(result.walletId).toEqual(walletId);
  });
});
