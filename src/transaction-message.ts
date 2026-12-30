import {
  appendTransactionMessageInstructions,
  blockhash,
  compressTransactionMessageUsingAddressLookupTables,
  createNoopSigner,
  createTransactionMessage,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type AddressesByLookupTableAddress,
  type IInstruction,
} from "@solana/kit";

export function buildSponsoredTransactionMessage({
  feePayer,
  instructions,
  latestBlockhash,
  version = 0,
  addressLookupTables,
}: {
  feePayer: Address;
  instructions: readonly IInstruction[];
  latestBlockhash: { blockhash: string; lastValidBlockHeight: bigint };
  version?: "legacy" | 0;
  addressLookupTables?: AddressesByLookupTableAddress;
}) {
  let hasExplicitLookupAccounts = false;
  for (const { accounts } of instructions) {
    for (const account of accounts ?? []) {
      if ("lookupTableAddress" in account) {
        if (addressLookupTables?.[account.lookupTableAddress]?.[account.addressIndex] !== account.address) {
          throw new Error("Transaction account does not match its resolved address lookup table");
        }
        hasExplicitLookupAccounts = true;
      }
    }
  }

  const message = appendTransactionMessageInstructions(
    instructions,
    setTransactionMessageFeePayerSigner(
      createNoopSigner(feePayer),
      createTransactionMessage({ version }),
    ),
  );
  const withLifetime = setTransactionMessageLifetimeUsingBlockhash(
    {
      blockhash: blockhash(latestBlockhash.blockhash),
      lastValidBlockHeight: latestBlockhash.lastValidBlockHeight,
    },
    message,
  );

  if (!addressLookupTables || Object.keys(addressLookupTables).length === 0) {
    return withLifetime;
  }
  if (withLifetime.version === "legacy") {
    throw new Error("Address lookup tables require a version 0 transaction");
  }
  if (hasExplicitLookupAccounts) return withLifetime;
  return compressTransactionMessageUsingAddressLookupTables(
    { ...withLifetime, version: withLifetime.version },
    addressLookupTables,
  );
}
