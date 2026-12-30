import {
  createKeyPairSignerFromBytes,
  generateKeyPairSigner,
  lamports,
} from "@solana/kit";
import { getTransferSolInstruction } from "@solana-program/system";
import { createZeroDevSponsorClient } from "@zerodev/solana-sponsorship-sdk";
import { readFileSync } from "fs";

async function main() {
  const keyPath = process.env.PRIVATE_KEY;
  if (!keyPath) {
    throw new Error(
      "PRIVATE_KEY env var must be set to the path of a Solana keypair JSON file",
    );
  }

  const projectId = process.env.PROJECT_ID;
  if (!projectId) {
    throw new Error("PROJECT_ID env var must be set to a ZeroDev project ID");
  }

  const keyBytes = new Uint8Array(JSON.parse(readFileSync(keyPath, "utf-8")));
  const from = await createKeyPairSignerFromBytes(keyBytes);
  const to = await generateKeyPairSigner();

  const client = createZeroDevSponsorClient({
    projectId,
    network: "devnet",
    sponsorshipMode: "sign-only",
  });

  console.log("From address:", from.address);
  console.log("To address:", to.address);

  const transferInstruction = getTransferSolInstruction({
    source: from,
    destination: to.address,
    amount: lamports(5_000_000n),
  });

  try {
    const { signature, submission, confirmation } = await client.sponsorAndSend({
      instructions: [transferInstruction],
      signers: [from],
    });

    console.log("Submission:", submission);
    console.log("Confirmation:", confirmation?.kind ?? "pending");
    console.log(
      "Transaction hash:",
      `https://explorer.solana.com/tx/${signature}?cluster=devnet`,
    );
  } catch (error: any) {
    console.error("Failed to sponsor transaction:", error.message);
    if (error.code) console.error("Error code:", error.code);
    if (error.data) console.error("Details:", JSON.stringify(error.data, null, 2));
  }
}

main().catch(console.error);
