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

import { SessionExpiredError } from "../passkey/errors.js";
import type {
  PasskeyWallet,
  SessionKey,
  SignatureConfirmationOptions,
} from "../passkey/types.js";

import { getSwigTransferSolInstruction } from "./swig-instructions.js";
import type { SponsorAndSendResult } from "./sponsor-and-send.js";
// Type-only import — erased at compile time, no runtime cycle.
import type { ZeroDevSponsorClient } from "./index.js";

export type AttachAccountParams = {
  wallet: PasskeyWallet;
  client: ZeroDevSponsorClient;
};

/**
 * Authority that approves the inner instructions on the swig wallet.
 */
export type SignWith =
  | SessionKey
  | { kind: "passkey" }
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
  const { client, wallet } = params;
  const swig = await fetchSwig(client.solanaRpc, wallet.address);
  const depositAddress = await getSwigWalletAddress(swig);
  const walletAddress = wallet.address;

  const send = async ({
    signWith,
    instructions,
    confirm,
  }: AccountSendParams): Promise<AccountSendResult> => {
    if ("kind" in signWith) {
      throw new Error(
        `account.send: signWith.kind="${signWith.kind}" is not yet supported. ` +
          `Only SessionKey-based signing is implemented today; passkey and ` +
          `ed25519-authority variants will land via selectRoleFor in a follow-up.`,
      );
    }
    // signWith narrowed to SessionKey below.

    const [currentSwig, currentSlot, feePayer] = await Promise.all([
      fetchSwig(client.solanaRpc, walletAddress),
      client.solanaRpc.getSlot().send(),
      client.getFeePayer(),
    ]);

    if (currentSlot >= signWith.expiresAtSlot) {
      throw new SessionExpiredError(currentSlot, signWith.expiresAtSlot);
    }

    const role = currentSwig.findRoleBySessionKey(signWith.signer.address);
    if (!role) {
      throw new Error(
        `no session role found for ${signWith.signer.address} on swig ${walletAddress}`,
      );
    }

    const swigIxs = await getSignInstructions(
      currentSwig,
      role.id,
      instructions as KitInstruction[],
      false,
      { payer: feePayer },
    );

    // Pin `feePayer` so `sponsorAndSend` doesn't double-fetch the cached
    // value and the swig CPI's embedded payer stays in lockstep with the
    // transaction's actual fee payer (the swig program checks this).
    const sessionSigner: KeyPairSigner = signWith.signer;
    return client.sponsorAndSend({
      instructions: swigIxs as IInstruction[],
      signers: [sessionSigner],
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
