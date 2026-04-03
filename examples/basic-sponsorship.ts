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
  createKeyPairSignerFromBytes,
  getBase58Encoder,
  partiallySignTransactionMessageWithSigners,
  appendTransactionMessageInstructions,
  setTransactionMessageFeePayerSigner,
  createNoopSigner,
  getBase58Decoder,
} from "@solana/kit";
import { getTransferSolInstruction } from "@solana-program/system";
import { sponsorTransaction, createSponsorshipRpc } from "../src/sponsorship";
import { readFileSync } from "fs";

async function main() {
  // Load sender keypair from PRIVATE_KEY env var (path to JSON keyfile)
  const keyPath = process.env.PRIVATE_KEY;
  if (!keyPath) {
    throw new Error("PRIVATE_KEY env var must be set to the path of a Solana keypair JSON file");
  }
  const keyBytes = new Uint8Array(JSON.parse(readFileSync(keyPath, "utf-8")));
  const fromKeypair = await createKeyPairSignerFromBytes(keyBytes);

  const projectId = process.env.PROJECT_ID;
  if (!projectId) {
    throw new Error("PROJECT_ID env var must be set to a ZeroDev project ID");
  }

  // Create RPC clients
  // Production (via gateway): https://meta.zerodev.app/v3/<projectId>/solana/devnet
  // Local development (direct): http://127.0.0.1:8080/devnet

  const sponsorshipRpc = createSponsorshipRpc({
    // endpoint: "http://127.0.0.1:8080/devnet",
    endpoint: `https://staging-rpc.zerodev.app/api/v3/svm/${projectId}/chain/9034109931`,
  });

  const solanaRpc = createSolanaRpc(devnet("https://api.devnet.solana.com"));

  // Get a recent blockhash for the transaction
  const {
    value: { blockhash: recentBlockhash, lastValidBlockHeight },
  } = await solanaRpc.getLatestBlockhash({ commitment: "finalized" }).send();

  // Random recipient
  const toKeypair = await generateKeyPairSigner();
  const toAddress = toKeypair.address;

  console.log("From address:", fromKeypair.address);
  console.log("To address:", toAddress);

  const amount = lamports(5000000n);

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

    console.log("Transaction sponsored and broadcast by server!");
    console.log(
      "Transaction hash:",
      `https://explorer.solana.com/tx/${getBase58Decoder().decode(
        sponsoredTransaction.signatures[address(feePayer)] as Uint8Array
      )}?cluster=devnet`
    );
  } catch (error: any) {
    console.error("Failed to sponsor transaction:", error.message);
    if (error.code) console.error("Error code:", error.code);
    if (error.data) console.error("Details:", JSON.stringify(error.data, null, 2));
  }
}

// Run the example
main().catch(console.error);
