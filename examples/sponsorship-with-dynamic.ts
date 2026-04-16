"use client";

/**
 * Mainnet sponsorship example using Dynamic's embedded Solana wallet.
 *
 * Dynamic manages the wallet via `useDynamicContext()`. The signing flow
 * compiles the @solana/kit transaction to bytes, deserializes into a
 * @solana/web3.js VersionedTransaction for Dynamic's signer, then decodes
 * back for ZeroDev sponsorship.
 *
 * Required Dynamic setup:
 *
 * - Enable Solana embedded wallets in the Dynamic dashboard
 * - `walletConnectors: [SolanaWalletConnectors]` on `DynamicContextProvider`
 *
 * Dynamic docs:
 * https://docs.dynamic.xyz/wallets/using-wallets/solana/solana-wallets
 */

import { useDynamicContext } from "@dynamic-labs/sdk-react-core";
import { isSolanaWallet } from "@dynamic-labs/solana";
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
  setTransactionMessageLifetimeUsingBlockhash,
  setTransactionMessageFeePayerSigner,
} from "@solana/kit";
import { getTransferSolInstruction } from "@solana-program/system";

import { createSponsorshipRpc, sponsorTransaction } from "../src";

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

    // Chain ID: 9034109930 = mainnet, 9034109931 = devnet
    const sponsorshipRpc = createSponsorshipRpc({
      endpoint: `https://rpc.zerodev.app/api/v3/svm/${projectId}/chain/9034109930`,
    });
    const solanaRpc = createSolanaRpc(mainnet(solanaRpcUrl));

    const {
      value: { blockhash: recentBlockhash, lastValidBlockHeight },
    } = await solanaRpc.getLatestBlockhash({ commitment: "finalized" }).send();

    const transferInstruction = getTransferSolInstruction({
      source: createNoopSigner(address(solanaWallet.address)),
      destination: address(toAddress),
      amount: lamports(amountLamports),
    });

    const feePayer = await sponsorshipRpc.getFeePayer().send();

    // version: 0 (v0) is required because Dynamic's signer operates on
    // @solana/web3.js VersionedTransaction, which only supports v0 messages.
    const unsignedTransaction = pipe(
      createTransactionMessage({ version: 0 }),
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

    // Encode to bytes, sign with Dynamic's signer, decode back
    // Dynamic's signer uses @solana/web3.js VersionedTransaction internally.
    // Access it from Dynamic's transitive dep to avoid a direct dependency.
    const encoded = new Uint8Array(
      getTransactionEncoder().encode(unsignedTransaction),
    );

    const { VersionedTransaction } = await import("@solana/web3.js");
    const signer = await solanaWallet.getSigner();
    const versionedTx = VersionedTransaction.deserialize(encoded);
    // Dynamic's signer types expect its own VersionedTransaction which may
    // differ from the @solana/web3.js import, so the cast is needed.
    const signedTx = await signer.signTransaction(versionedTx as any);
    const signedBytes = (signedTx as { serialize(): Uint8Array }).serialize();

    const transactionForSponsorship =
      getTransactionDecoder().decode(signedBytes);

    return await sponsorTransaction(sponsorshipRpc, transactionForSponsorship);
  }

  return {
    walletAddress: solanaWallet?.address ?? null,
    sponsorMainnetTransferWithDynamic,
  };
}
