import {
  createTransactionMessage,
  pipe,
  setTransactionMessageLifetimeUsingBlockhash,
  address,
  blockhash,
  lamports,
  createSolanaRpc,
  devnet,
  generateKeyPairSigner,
  partiallySignTransactionMessageWithSigners,
  appendTransactionMessageInstructions,
  setTransactionMessageFeePayerSigner,
  createNoopSigner,
  sendTransactionWithoutConfirmingFactory,
  FullySignedTransaction,
  getBase58Decoder,
} from "@solana/kit";
import { getTransferSolInstruction } from "@solana-program/system";
import { sponsorTransaction, createSponsorshipRpc } from "../src/sponsorship";

async function main() {
  // Create RPC clients
  const sponsorshipRpc = createSponsorshipRpc({
    endpoint: "http://127.0.0.1:8080/devnet", // Keep local sponsorship server
  });
  
  const solanaRpc = createSolanaRpc(devnet("https://api.devnet.solana.com"));

  // Get a recent blockhash for the transaction
  const {
    value: { blockhash: recentBlockhash, lastValidBlockHeight },
  } = await solanaRpc.getLatestBlockhash({ commitment: "finalized" }).send();

  // Generate random keypairs for testing
  const fromKeypair = await generateKeyPairSigner();
  const toKeypair = await generateKeyPairSigner();

  const fromAddress = fromKeypair.address;
  const toAddress = toKeypair.address;

  console.log("From address:", fromAddress);
  console.log("To address:", toAddress);

  const amount = lamports(0n);

  // Create transfer instruction using @solana-program/system
  const transferInstruction = getTransferSolInstruction({
    source: fromKeypair,
    destination: toAddress,
    amount,
  });

  const feePayer = await sponsorshipRpc.getFeePayer().send();
  console.log("feePayer", feePayer);

  try {
    // Create and sponsor the transaction message
    const sponsoredMessage = pipe(
      // Create a base transaction message
      createTransactionMessage({ version: "legacy" }),
      (message) =>
        setTransactionMessageFeePayerSigner(
          createNoopSigner(address(feePayer)),
          message
        ),
      // Add transfer instruction
      (message) =>
        appendTransactionMessageInstructions([transferInstruction], message),
      // Set the blockhash
      (message) =>
        setTransactionMessageLifetimeUsingBlockhash(
          {
            blockhash: blockhash(recentBlockhash),
            lastValidBlockHeight,
          },
          message
        )
    );

    const signedMessage =
      await partiallySignTransactionMessageWithSigners(sponsoredMessage);

    const sponsoredTransaction = await sponsorTransaction(sponsorshipRpc, signedMessage);

    console.log("Transaction sponsored successfully!");

    const sendTransaction = sendTransactionWithoutConfirmingFactory({
      rpc: solanaRpc,
    });
    console.log("Sending transaction...", sendTransaction);
    await sendTransaction(sponsoredTransaction as FullySignedTransaction, {
      commitment: "confirmed",
    });
    console.log(
      "Transaction hash:",
      `https://explorer.solana.com/tx/${getBase58Decoder().decode(
        sponsoredTransaction.signatures[address(feePayer)] as Uint8Array
      )}?cluster=devnet`
    );
  } catch (error) {
    console.error("Failed to sponsor transaction:", error);
  }
}

// Run the example
main().catch(console.error);
