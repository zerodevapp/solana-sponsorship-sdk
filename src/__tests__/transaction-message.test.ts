import { describe, expect, it } from "bun:test";
import {
  address,
  blockhash,
  compileTransaction,
  generateKeyPairSigner,
  lamports,
} from "@solana/kit";
import { getTransferSolInstruction } from "@solana-program/system";

import { buildSponsoredTransactionMessage } from "../transaction-message";

describe("buildSponsoredTransactionMessage", () => {
  it("builds a v0 message with noop sponsor fee payer, instructions, and lifetime", async () => {
    const source = await generateKeyPairSigner();
    const destination = await generateKeyPairSigner();
    const sponsor = address("FeePayer11111111111111111111111111111111111");
    const latestBlockhash = {
      blockhash: "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi",
      lastValidBlockHeight: 100n,
    };
    const instruction = getTransferSolInstruction({
      source,
      destination: destination.address,
      amount: lamports(1_000n),
    });

    const message = buildSponsoredTransactionMessage({
      feePayer: sponsor,
      instructions: [instruction],
      latestBlockhash,
    });

    expect(message.version).toBe(0);
    expect(message.instructions).toEqual([instruction]);
    expect(message.feePayer.address).toBe(sponsor);
    expect(message.lifetimeConstraint).toEqual({
      blockhash: blockhash(latestBlockhash.blockhash),
      lastValidBlockHeight: latestBlockhash.lastValidBlockHeight,
    });

    const compiled = compileTransaction(message);
    expect(compiled.messageBytes[0]).toBe(0x80);
  });
});
