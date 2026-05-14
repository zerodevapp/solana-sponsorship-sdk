import {
  appendTransactionMessageInstructions,
  blockhash,
  compileTransaction,
  createNoopSigner,
  createTransactionMessage,
  partiallySignTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type KeyPairSigner,
  type Transaction,
} from "@solana/kit";
import type { KitInstruction } from "@swig-wallet/lib";

export type CompileWithSponsorParams = {
  feePayer: Address;
  instructions: KitInstruction[];
  latestBlockhash: { blockhash: string; lastValidBlockHeight: bigint };
  extraSigner: KeyPairSigner | null;
};

export async function compileWithSponsor(
  params: CompileWithSponsorParams,
): Promise<Transaction> {
  const sponsorSigner = createNoopSigner(params.feePayer);

  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(sponsorSigner, m),
    (m) => appendTransactionMessageInstructions(params.instructions, m),
    (m) =>
      setTransactionMessageLifetimeUsingBlockhash(
        {
          blockhash: blockhash(params.latestBlockhash.blockhash),
          lastValidBlockHeight: params.latestBlockhash.lastValidBlockHeight,
        },
        m,
      ),
  );

  const compiled = compileTransaction(message);
  if (!params.extraSigner) return compiled;
  return partiallySignTransaction([params.extraSigner.keyPair], compiled);
}
