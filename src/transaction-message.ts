import {
  appendTransactionMessageInstructions,
  blockhash,
  createNoopSigner,
  createTransactionMessage,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type IInstruction,
} from "@solana/kit";

export function buildSponsoredTransactionMessage(params: {
  feePayer: Address;
  instructions: IInstruction[];
  latestBlockhash: { blockhash: string; lastValidBlockHeight: bigint };
}) {
  const sponsorSigner = createNoopSigner(params.feePayer);

  return pipe(
    createTransactionMessage({ version: 0 }),
    (message) => setTransactionMessageFeePayerSigner(sponsorSigner, message),
    (message) =>
      appendTransactionMessageInstructions(params.instructions, message),
    (message) =>
      setTransactionMessageLifetimeUsingBlockhash(
        {
          blockhash: blockhash(params.latestBlockhash.blockhash),
          lastValidBlockHeight: params.latestBlockhash.lastValidBlockHeight,
        },
        message,
      ),
  );
}
