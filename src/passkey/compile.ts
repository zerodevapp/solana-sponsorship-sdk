import {
  compileTransaction,
  partiallySignTransaction,
  type Transaction,
} from "@solana/kit";
import type { CompileWithSponsorParams } from "./types.js";
import { buildSponsoredTransactionMessage } from "../transaction-message.js";

export async function compileWithSponsor(
  params: CompileWithSponsorParams,
): Promise<Transaction> {
  const message = buildSponsoredTransactionMessage(params);

  const compiled = compileTransaction(message);
  if (!params.extraSigner) return compiled;
  return partiallySignTransaction([params.extraSigner.keyPair], compiled);
}
