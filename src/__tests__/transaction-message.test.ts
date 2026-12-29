import { describe, expect, it } from "bun:test";
import {
  address,
  blockhash,
  compileTransaction,
  generateKeyPairSigner,
  getCompiledTransactionMessageDecoder,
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

  it("compiles a resolved lookup and encodes its account index", async () => {
    const [source, destination, sponsor, table] = await Promise.all(
      Array.from({ length: 4 }, () => generateKeyPairSigner()),
    );
    const message = buildSponsoredTransactionMessage({
      feePayer: sponsor.address,
      latestBlockhash: {
        blockhash: "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi",
        lastValidBlockHeight: 100n,
      },
      instructions: [getTransferSolInstruction({
        source, destination: destination.address, amount: lamports(1_000n),
      })],
      addressLookupTables: { [table.address]: [source.address, destination.address] },
    });

    const { messageBytes } = compileTransaction(message);
    const compiled = getCompiledTransactionMessageDecoder().decode(messageBytes);
    expect(compiled.staticAccounts).toContain(source.address);
    expect(compiled.staticAccounts).not.toContain(destination.address);
    expect(compiled).toMatchObject({
      addressTableLookups: [
        { lookupTableAddress: table.address, writableIndices: [1], readableIndices: [] },
      ],
    });
  });

  it("builds a legacy message when explicitly requested", async () => {
    const [source, destination, sponsor] = await Promise.all(
      Array.from({ length: 3 }, () => generateKeyPairSigner()),
    );
    const message = buildSponsoredTransactionMessage({
      feePayer: sponsor.address,
      latestBlockhash: {
        blockhash: "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi",
        lastValidBlockHeight: 100n,
      },
      instructions: [getTransferSolInstruction({
        source, destination: destination.address, amount: lamports(1_000n),
      })],
      version: "legacy",
    });

    const compiled = compileTransaction(message);
    expect(message.version).toBe("legacy");
    expect(compiled.messageBytes[0]).toBe(2);
  });
});
