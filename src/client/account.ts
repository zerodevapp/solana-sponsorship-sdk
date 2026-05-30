import {
  getBase64EncodedWireTransaction,
  type Address,
  type IInstruction,
  type Rpc,
  type SolanaRpcApi,
} from "@solana/kit";
import { fetchSwig, getSwigWalletAddress } from "@swig-wallet/kit";

import { buildSessionSignedTransaction } from "../passkey/session.js";
import type {
  PasskeyWallet,
  SessionKey,
  SignatureConfirmationOptions,
  SignatureConfirmationResult,
} from "../passkey/types.js";
import {
  resolveSignatureConfirmationOptions,
  waitForSignatureConfirmation,
} from "../passkey/confirmation.js";
import type { SponsorshipResponse, SponsorshipRpc } from "../sponsorship.js";

import { getSwigTransferSolInstruction } from "./swig-instructions.js";

export type AttachAccountParams = {
  wallet: PasskeyWallet;
  solanaRpc: Rpc<SolanaRpcApi>;
  sponsorshipRpc: SponsorshipRpc;
};

export type AccountSendParams = {
  /**
   * Authority that approves the inner instructions on the swig wallet.
   * Today only `SessionKey` is supported; passkey signers will be added.
   */
  signWith: SessionKey;
  instructions: IInstruction[];
  confirm?: SignatureConfirmationOptions | false;
};

export type AccountSendResult = SponsorshipResponse & {
  confirmation?: SignatureConfirmationResult;
};

export interface PasskeyAccount {
  /** The swig PDA (the "wallet" — the control account). */
  readonly address: Address;
  /** The inner address where funds actually live. Use this for "fund me" displays. */
  readonly depositAddress: Address;
  readonly credentialId: Uint8Array;
  readonly publicKeyBytes: Uint8Array;
  /**
   * Build a SOL transfer instruction sourced from `depositAddress`.
   * Must be wrapped through `account.send(...)` so the swig sign CPI
   * satisfies the PDA's signer requirement.
   */
  transferSol(params: { to: Address; lamports: bigint }): IInstruction;
  /**
   * Wrap raw inner instructions with the swig sign CPI for the supplied
   * authority and broadcast through the sponsor.
   */
  send(params: AccountSendParams): Promise<AccountSendResult>;
}

export async function attachAccount(
  params: AttachAccountParams,
): Promise<PasskeyAccount> {
  const swig = await fetchSwig(params.solanaRpc, params.wallet.address);
  const depositAddress = await getSwigWalletAddress(swig);
  const walletAddress = params.wallet.address;

  return {
    address: walletAddress,
    depositAddress,
    credentialId: params.wallet.credentialId,
    publicKeyBytes: params.wallet.publicKeyBytes,
    transferSol({ to, lamports }) {
      return getSwigTransferSolInstruction({
        from: depositAddress,
        to,
        lamports,
      });
    },
    async send({ signWith, instructions, confirm }) {
      const transaction = await buildSessionSignedTransaction({
        wallet: walletAddress,
        session: signWith,
        innerInstructions: instructions,
        sponsorshipRpc: params.sponsorshipRpc,
        solanaRpc: params.solanaRpc,
      });

      const encoded = getBase64EncodedWireTransaction(transaction);
      const sponsored = await params.sponsorshipRpc
        .requestSponsorship([encoded])
        .send();

      if (confirm === false) return sponsored;

      const confirmation = await waitForSignatureConfirmation(
        params.solanaRpc,
        sponsored.signature,
        resolveSignatureConfirmationOptions(
          typeof confirm === "object" ? confirm : undefined,
        ),
      );
      return { ...sponsored, confirmation };
    },
  };
}
