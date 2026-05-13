import {
  appendTransactionMessageInstructions,
  blockhash,
  compileTransaction,
  createNoopSigner,
  createTransactionMessage,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type IInstruction,
  type Rpc,
  type SolanaRpcApi,
  type Transaction,
} from "@solana/kit";
import { fetchSwig, getSignInstructions } from "@swig-wallet/kit";
import type { KitInstruction } from "@swig-wallet/lib";

import type { SponsorshipRpc } from "../sponsorship";
import { passkeySignerToSigningFn } from "./signing-fn";
import type { PasskeySigner } from "./types";

export type BuildPasskeySignedTransactionParams = {
  wallet: Address;
  signer: PasskeySigner;
  sponsorshipRpc: SponsorshipRpc;
  solanaRpc: Rpc<SolanaRpcApi>;
  innerInstructions: IInstruction[];
};

export async function buildPasskeySignedTransaction(
  params: BuildPasskeySignedTransactionParams,
): Promise<Transaction> {
  const sponsor = await params.sponsorshipRpc.getFeePayer().send();
  const { value: latest } = await params.solanaRpc.getLatestBlockhash().send();
  const currentSlot = await params.solanaRpc.getSlot().send();

  const swig = await fetchSwig(params.solanaRpc, params.wallet);
  const roles = swig.findRolesByAuthorityAddress(params.signer.publicKeyBytes);
  if (roles.length === 0) {
    throw new Error(
      `no role found for passkey on swig ${params.wallet}`,
    );
  }
  const role = roles[0];

  const swigIxs = await getSignInstructions(
    swig,
    role.id,
    params.innerInstructions as KitInstruction[],
    false,
    {
      signingFn: passkeySignerToSigningFn(params.signer),
      currentSlot,
      payer: sponsor,
    },
  );

  const sponsorSigner = createNoopSigner(sponsor);
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(sponsorSigner, m),
    (m) => appendTransactionMessageInstructions(swigIxs, m),
    (m) =>
      setTransactionMessageLifetimeUsingBlockhash(
        {
          blockhash: blockhash(latest.blockhash),
          lastValidBlockHeight: latest.lastValidBlockHeight,
        },
        m,
      ),
  );

  return compileTransaction(message);
}
