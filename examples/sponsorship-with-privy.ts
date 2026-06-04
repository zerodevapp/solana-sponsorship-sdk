"use client";

/**
 * Mainnet sponsorship example using Privy's current Solana standard-wallet
 * signing hook.
 *
 * This is meant to live inside a React app that already has Privy configured.
 * The example still prefers the embedded Privy wallet when present, but the
 * sponsorship flow stays on the SDK's high-level `client.sponsorAndSend(...)`
 * path and only uses Privy at the `externalSign` boundary.
 *
 * The important Privy setup pieces for embedded-wallet signing are:
 *
 * - `embeddedWallets.createOnLogin: 'all-users'` or an explicit `createWallet()`
 * - `solana.rpcs['solana:mainnet']` configured on `PrivyProvider`
 * - `walletChainType: 'solana-only'` if your app is Solana-focused
 *
 * Based on Privy's current Solana docs:
 * https://docs.privy.io/wallets/using-wallets/solana/kit-integrations
 */

import {
  useCreateWallet,
  useStandardSignTransaction,
  useWallets,
  type ConnectedStandardSolanaWallet,
} from "@privy-io/react-auth/solana";
import { address, createNoopSigner, lamports } from "@solana/kit";
import { getTransferSolInstruction } from "@solana-program/system";

import { createZeroDevSponsorClient } from "../src";

type SponsorTransferParams = {
  projectId: string;
  toAddress: string;
  amountLamports?: bigint;
  solanaRpcUrl?: string;
  createWalletIfMissing?: boolean;
};

function getEmbeddedPrivyWallet(
  wallets: ConnectedStandardSolanaWallet[],
): ConnectedStandardSolanaWallet | null {
  return wallets.find((wallet) => wallet.standardWallet.name === "Privy") ?? null;
}

export function useSponsorMainnetTransferWithPrivyEmbedded() {
  const { ready, wallets } = useWallets();
  const { createWallet } = useCreateWallet();
  const { signTransaction } = useStandardSignTransaction();

  const embeddedWallet = getEmbeddedPrivyWallet(wallets);

  async function sponsorMainnetTransferWithPrivyEmbedded(
    params: SponsorTransferParams,
  ) {
    if (!ready) {
      throw new Error("Privy wallets are still loading.");
    }

    let wallet = embeddedWallet;
    if (!wallet && params.createWalletIfMissing) {
      wallet = await createWallet();
    }

    if (!wallet) {
      throw new Error(
        "No Privy embedded Solana wallet found. Enable embedded wallet creation on login or call createWallet() first.",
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

    const transferInstruction = getTransferSolInstruction({
      source: createNoopSigner(address(wallet.address)),
      destination: address(toAddress),
      amount: lamports(amountLamports),
    });

    return client.sponsorAndSend({
      instructions: [transferInstruction],
      externalSign: async (wireBytes) =>
        signTransaction({
          transaction: wireBytes,
          wallet,
        }),
    });
  }

  return {
    ready,
    embeddedWallet,
    sponsorMainnetTransferWithPrivyEmbedded,
  };
}
