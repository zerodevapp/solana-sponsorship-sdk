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
  partiallySignTransactionMessageWithSigners,
  appendTransactionMessageInstructions,
  setTransactionMessageFeePayerSigner,
  createNoopSigner,
  getBase58Decoder,
} from "@solana/kit";
import { getTransferSolInstruction } from "@solana-program/system";
import { sponsorTransaction, createSponsorshipRpc } from "../src/sponsorship";
import { readFileSync } from "fs";

const SOLANA_DEVNET_RPC_URL = "https://api.devnet.solana.com";

async function waitForConfirmation(
  signature: string,
  timeoutMs = 30_000,
  pollIntervalMs = 1_000
): Promise<void> {
  const start = Date.now();

  while (Date.now() - start < timeoutMs) {
    const response = await fetch(SOLANA_DEVNET_RPC_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "1",
        method: "getSignatureStatuses",
        params: [[signature], { searchTransactionHistory: true }],
      }),
    });

    const json = (await response.json()) as {
      result?: { value?: Array<{ confirmationStatus?: string | null } | null> };
    };
    const status = json.result?.value?.[0];
    const confirmationStatus = status?.confirmationStatus;
    if (confirmationStatus === "confirmed" || confirmationStatus === "finalized") {
      return;
    }

    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }

  throw new Error(`Timed out waiting for confirmation for signature ${signature}`);
}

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
    endpoint: "https://solana-sponsor-server-staging.onrender.com/devnet",
    // endpoint: `http://127.0.0.1:3000/api/v3/${projectId}/solana/devnet`,
  });

  const solanaRpc = createSolanaRpc(devnet(SOLANA_DEVNET_RPC_URL));

  // Get a recent blockhash for the transaction
  const {
    value: { blockhash: recentBlockhash, lastValidBlockHeight },
  } = await solanaRpc.getLatestBlockhash({ commitment: "finalized" }).send();

  // Random recipient
  const toKeypair = await generateKeyPairSigner();
  const toAddress = toKeypair.address;

  console.log("From address:", fromKeypair.address);
  console.log("To address:", toAddress);

  const amount = lamports(1_000_000n);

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

    const sponsorSignature = getBase58Decoder().decode(
      sponsoredTransaction.signatures[address(feePayer)] as Uint8Array
    );
    await waitForConfirmation(sponsorSignature);

    console.log("Transaction sponsored and broadcast by server!");
    console.log(
      "Transaction hash:",
      `https://explorer.solana.com/tx/${sponsorSignature}?cluster=devnet`
    );
  } catch (error: any) {
    console.error("Failed to sponsor transaction:", error.message);
    if (error.code) console.error("Error code:", error.code);
    if (error.data) console.error("Details:", JSON.stringify(error.data, null, 2));
  }
}

// Run the example
main().catch(console.error);
