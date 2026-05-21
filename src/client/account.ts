import {
  type Address,
  type IInstruction,
  type Rpc,
  type SolanaRpcApi,
} from "@solana/kit";
import { fetchSwig, getSwigWalletAddress } from "@swig-wallet/kit";

import type { PasskeyWallet } from "../passkey/types.js";

import { getSwigTransferSolInstruction } from "./swig-instructions.js";

export type AttachAccountParams = {
  wallet: PasskeyWallet;
  solanaRpc: Rpc<SolanaRpcApi>;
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
   * Wrap with swig's signV1 (via `account.send` once available) to authorize.
   */
  transferSol(params: { to: Address; lamports: bigint }): IInstruction;
}

export async function attachAccount(
  params: AttachAccountParams,
): Promise<PasskeyAccount> {
  const swig = await fetchSwig(params.solanaRpc, params.wallet.address);
  const depositAddress = await getSwigWalletAddress(swig);

  return {
    address: params.wallet.address,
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
  };
}
