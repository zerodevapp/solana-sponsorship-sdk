"use client";

/**
 * Mainnet sponsorship example using Privy's Solana SDK hooks with
 * `useSignTransaction`.
 *
 * This is meant to live inside a React app that already has Privy configured.
 * The example still prefers the embedded Privy wallet when present, but the
 * signing flow itself follows Privy's `@solana/kit` integration docs.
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
  useSignTransaction,
  useWallets,
  type ConnectedStandardSolanaWallet,
} from "@privy-io/react-auth/solana";
import {
  address,
  appendTransactionMessageInstructions,
  blockhash,
  compileTransaction,
  createNoopSigner,
  createSolanaRpc,
  createTransactionMessage,
  getTransactionDecoder,
  getTransactionEncoder,
  lamports,
  mainnet,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import { getTransferSolInstruction } from "@solana-program/system";

import { createSponsorshipRpc, sponsorTransaction } from "../src";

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
  return (
    wallets.find((wallet) => wallet.standardWallet.name === "Privy") ?? null
  );
}

export function useSponsorMainnetTransferWithPrivyEmbedded() {
  const { ready, wallets } = useWallets();
  const { createWallet } = useCreateWallet();
  const { signTransaction } = useSignTransaction();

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

    // Chain ID: 9034109930 = mainnet, 9034109931 = devnet
    const sponsorshipRpc = createSponsorshipRpc({
      endpoint: `https://rpc.zerodev.app/api/v3/svm/${projectId}/chain/9034109930`,
    });
    const solanaRpc = createSolanaRpc(mainnet(solanaRpcUrl));

    const {
      value: { blockhash: recentBlockhash, lastValidBlockHeight },
    } = await solanaRpc.getLatestBlockhash({ commitment: "finalized" }).send();

    const transferInstruction = getTransferSolInstruction({
      source: createNoopSigner(address(wallet.address)),
      destination: address(toAddress),
      amount: lamports(amountLamports),
    });

    const feePayer = await sponsorshipRpc.getFeePayer().send();

    const unsignedTransaction = pipe(
      createTransactionMessage({ version: "legacy" }),
      (message) =>
        setTransactionMessageFeePayerSigner(
          createNoopSigner(address(feePayer)),
          message,
        ),
      (message) =>
        appendTransactionMessageInstructions([transferInstruction], message),
      (message) =>
        setTransactionMessageLifetimeUsingBlockhash(
          {
            blockhash: blockhash(recentBlockhash),
            lastValidBlockHeight,
          },
          message,
        ),
      (message) => compileTransaction(message),
    );

    const encodedTransaction = new Uint8Array(
      getTransactionEncoder().encode(unsignedTransaction),
    );

    const { signedTransaction } = await signTransaction({
      transaction: encodedTransaction,
      wallet,
    });

    const transactionForSponsorship =
      getTransactionDecoder().decode(signedTransaction);

    return await sponsorTransaction(sponsorshipRpc, transactionForSponsorship);
  }

  return {
    ready,
    embeddedWallet,
    sponsorMainnetTransferWithPrivyEmbedded,
  };
}
