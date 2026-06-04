"use client";

/**
 * Mainnet sponsorship example using Dynamic's Solana signer.
 *
 * Dynamic exposes Solana wallets through `useDynamicContext()` and signs
 * `@solana/web3.js` transactions. Keep that interop at the `externalSign`
 * boundary: ZeroDev builds and sponsors the @solana/kit transaction, Dynamic
 * signs the resulting wire transaction, and ZeroDev broadcasts it.
 *
 * Current Dynamic signing reference:
 * https://www.dynamic.xyz/docs/react/wallets/using-wallets/solana/send-versioned-solana-transaction
 */

import { useDynamicContext } from "@dynamic-labs/sdk-react-core";
import { isSolanaWallet } from "@dynamic-labs/solana";
import { address, createNoopSigner, lamports } from "@solana/kit";
import { getTransferSolInstruction } from "@solana-program/system";

import { createZeroDevSponsorClient } from "../src";

type SponsorTransferParams = {
  projectId: string;
  toAddress: string;
  amountLamports?: bigint;
  solanaRpcUrl?: string;
};

export function useSponsorMainnetTransferWithDynamic() {
  const { primaryWallet } = useDynamicContext();

  const solanaWallet =
    primaryWallet && isSolanaWallet(primaryWallet) ? primaryWallet : null;

  async function sponsorMainnetTransferWithDynamic(
    params: SponsorTransferParams,
  ) {
    if (!solanaWallet) {
      throw new Error(
        "No Dynamic Solana wallet found. Make sure a Solana wallet is connected.",
      );
    }

    const {
      projectId,
      toAddress,
      amountLamports = 5_000n,
      solanaRpcUrl = "https://api.mainnet-beta.solana.com",
    } = params;

    const client = createZeroDevSponsorClient({
      projectId,
      network: "mainnet",
      solanaRpcUrl,
    });
    const signer = await solanaWallet.getSigner();

    const transferInstruction = getTransferSolInstruction({
      source: createNoopSigner(address(solanaWallet.address)),
      destination: address(toAddress),
      amount: lamports(amountLamports),
    });

    return client.sponsorAndSend({
      instructions: [transferInstruction],
      externalSign: async (wireBytes) => {
        const { VersionedTransaction } = await import("@solana/web3.js");
        const transaction = VersionedTransaction.deserialize(wireBytes);
        const signedTransaction = await signer.signTransaction(transaction);
        return signedTransaction.serialize();
      },
    });
  }

  return {
    walletAddress: solanaWallet?.address ?? null,
    sponsorMainnetTransferWithDynamic,
  };
}
