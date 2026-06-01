import {
  type Address,
  type Transaction,
} from "@solana/kit";
import { fetchSwig, getSignInstructions } from "@swig-wallet/kit";
import type { KitInstruction } from "@swig-wallet/lib";

import { compileWithSponsor } from "./compile.js";
import { requirePasskeyRoleId } from "./role.js";
import { passkeySignerToSigningFn } from "./signing-fn.js";
import type { BuildPasskeySignedTransactionParams } from "./types.js";

export async function buildPasskeySignedTransaction(
  params: BuildPasskeySignedTransactionParams,
): Promise<Transaction> {
  const sponsor = await params.sponsorshipRpc.getFeePayer().send();
  const { value: latest } = await params.solanaRpc.getLatestBlockhash().send();
  const currentSlot = await params.solanaRpc.getSlot().send();

  const swig = await fetchSwig(params.solanaRpc, params.wallet);
  const roleId = requirePasskeyRoleId(swig, params.signer, params.wallet);

  const swigIxs = await getSignInstructions(
    swig,
    roleId,
    params.innerInstructions as KitInstruction[],
    false,
    {
      signingFn: passkeySignerToSigningFn(params.signer),
      currentSlot,
      payer: sponsor,
    },
  );

  const transaction = await compileWithSponsor({
    feePayer: sponsor,
    instructions: swigIxs,
    latestBlockhash: latest,
    extraSigner: null,
  });

  assertOnlySponsorSignatureRequired(transaction, sponsor);
  return transaction;
}

function assertOnlySponsorSignatureRequired(
  transaction: Transaction,
  sponsor: Address,
): void {
  const extraSigners = Object.keys(transaction.signatures).filter(
    (address) => address !== sponsor,
  );
  if (extraSigners.length === 0) return;

  const signerList = extraSigners.join(", ");
  throw new Error(
    `passkey-signed transaction requires unsupported non-sponsor signature(s): ${signerList}. ` +
      "This usually means the swig role resolved to a session-authority signing path; " +
      "use account.send (via attachAccount) with a session key, or create a direct Secp256r1 authority for passkey signV1.",
  );
}
