import {
  type Address,
  type IInstruction,
  type KeyPairSigner,
} from "@solana/kit";
import {
  fetchSwig,
  getSignInstructions,
  getSwigWalletAddress,
} from "@swig-wallet/kit";
import type { KitInstruction } from "@swig-wallet/lib";

import type {
  PasskeySigner,
  PasskeyWallet,
  SessionKey,
  SignatureConfirmationOptions,
} from "../passkey/types.js";

import {
  assertPasskeyRequiresOnlySponsorSignature,
  resolveAccountSigningPlan,
} from "./account-signing.js";
import { getSwigTransferSolInstruction } from "./swig-instructions.js";
import type { SponsorAndSendResult } from "./sponsor-and-send.js";
// Type-only import — erased at compile time, no runtime cycle.
import type { ZeroDevSponsorClient } from "./index.js";

export type AttachAccountParams = {
  wallet: PasskeyWallet;
  client: ZeroDevSponsorClient;
  passkeySigner?: PasskeySigner;
};

/**
 * Authority that approves the inner instructions on the swig wallet.
 */
export type SignWith =
  | SessionKey
  | "passkey"
  | { kind: "passkey"; signer?: PasskeySigner }
  | { kind: "ed25519"; signer: KeyPairSigner };

export type AccountSendParams = {
  signWith: SignWith;
  instructions: IInstruction[];
  confirm?: SignatureConfirmationOptions | false;
};

export type AccountSendResult = SponsorAndSendResult;

export interface PasskeyAccount {
  /** The swig PDA (the "wallet" — the control account). */
  readonly address: Address;
  /** The inner address where funds actually live. Use this for "fund me" displays. */
  readonly depositAddress: Address;
  readonly credentialId: Uint8Array;
  readonly publicKeyBytes: Uint8Array;
  /**
   * Send SOL from this account's `depositAddress` to `to`. Wraps the
   * system-program transfer in the swig sign CPI and broadcasts through
   * the sponsor. Single-call convenience for the dominant use case —
   * for multi-instruction sends, build the inner ix with the exported
   * `getSwigTransferSolInstruction({ from: account.depositAddress, ... })`
   * helper and pass it through `account.send({...})` directly.
   */
  transferSol(params: {
    to: Address;
    lamports: bigint;
    signWith: SignWith;
    confirm?: SignatureConfirmationOptions | false;
  }): Promise<AccountSendResult>;
  /**
   * Wrap raw inner instructions with the swig sign CPI for the supplied
   * authority and broadcast through the sponsor. Delegates to
   * `client.sponsorAndSend`, so the cached fee payer and parallel
   * blockhash fetch are reused automatically.
   */
  send(params: AccountSendParams): Promise<AccountSendResult>;
}

export async function attachAccount(
  params: AttachAccountParams,
): Promise<PasskeyAccount> {
  const { client, passkeySigner, wallet } = params;
  const swig = await fetchSwig(client.solanaRpc, wallet.address);
  const depositAddress = await getSwigWalletAddress(swig);
  const walletAddress = wallet.address;

  const send = async ({
    signWith,
    instructions,
    confirm,
  }: AccountSendParams): Promise<AccountSendResult> => {
    const [currentSwig, currentSlot, feePayer] = await Promise.all([
      fetchSwig(client.solanaRpc, walletAddress),
      client.solanaRpc.getSlot().send(),
      client.getFeePayer(),
    ]);
    const currentSlotBigint = BigInt(currentSlot);
    const signingPlan = resolveAccountSigningPlan({
      signWith,
      defaultPasskeySigner: passkeySigner,
      currentSwig,
      currentSlot: currentSlotBigint,
      feePayer,
      wallet,
    });

    const swigIxs = await getSignInstructions(
      currentSwig,
      signingPlan.roleId,
      instructions as KitInstruction[],
      false,
      signingPlan.options,
    );

    if (signingPlan.requiresSponsorOnlySignatures) {
      assertPasskeyRequiresOnlySponsorSignature(
        swigIxs as IInstruction[],
        feePayer,
      );
    }

    // Pin `feePayer` so `sponsorAndSend` doesn't double-fetch the cached
    // value and the swig CPI's embedded payer stays in lockstep with the
    // transaction's actual fee payer (the swig program checks this).
    return client.sponsorAndSend({
      instructions: swigIxs as IInstruction[],
      signers: signingPlan.signers,
      feePayer,
      confirm,
    });
  };

  return {
    address: walletAddress,
    depositAddress,
    credentialId: wallet.credentialId,
    publicKeyBytes: wallet.publicKeyBytes,
    send,
    transferSol({ to, lamports, signWith, confirm }) {
      return send({
        signWith,
        instructions: [
          getSwigTransferSolInstruction({ from: depositAddress, to, lamports }),
        ],
        confirm,
      });
    },
  };
}
