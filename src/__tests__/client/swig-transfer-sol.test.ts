import { describe, it, expect } from "bun:test";
import { AccountRole, address, generateKeyPairSigner } from "@solana/kit";

import { getSwigTransferSolInstruction } from "../../client/swig-instructions";

const SYSTEM_PROGRAM = "11111111111111111111111111111111";

describe("getSwigTransferSolInstruction", () => {
  it("targets the System program", async () => {
    const from = (await generateKeyPairSigner()).address;
    const to = (await generateKeyPairSigner()).address;

    const ix = getSwigTransferSolInstruction({
      from,
      to,
      lamports: 1_000n,
    });

    expect(ix.programAddress).toBe(address(SYSTEM_PROGRAM));
  });

  it("marks the source (deposit address) as WRITABLE_SIGNER so swig signV1 satisfies the signer constraint", async () => {
    const from = (await generateKeyPairSigner()).address;
    const to = (await generateKeyPairSigner()).address;

    const ix = getSwigTransferSolInstruction({ from, to, lamports: 1n });

    expect(ix.accounts).toHaveLength(2);
    expect(ix.accounts[0].address).toBe(from);
    expect(ix.accounts[0].role).toBe(AccountRole.WRITABLE_SIGNER);
  });

  it("marks the destination as WRITABLE (not a signer)", async () => {
    const from = (await generateKeyPairSigner()).address;
    const to = (await generateKeyPairSigner()).address;

    const ix = getSwigTransferSolInstruction({ from, to, lamports: 1n });

    expect(ix.accounts[1].address).toBe(to);
    expect(ix.accounts[1].role).toBe(AccountRole.WRITABLE);
  });

  it("encodes the System program Transfer (discriminator=2) with lamports as u64 LE", async () => {
    const from = (await generateKeyPairSigner()).address;
    const to = (await generateKeyPairSigner()).address;

    const ix = getSwigTransferSolInstruction({
      from,
      to,
      lamports: 1_000_000n,
    });

    // discriminator: 4 bytes LE = [2,0,0,0]
    expect(ix.data.length).toBe(12);
    expect(Array.from(ix.data.slice(0, 4))).toEqual([2, 0, 0, 0]);

    // lamports: 1_000_000 = 0x000F4240 → LE u64 = [0x40,0x42,0x0F,0,0,0,0,0]
    expect(Array.from(ix.data.slice(4, 12))).toEqual([
      0x40, 0x42, 0x0f, 0, 0, 0, 0, 0,
    ]);
  });

  it("does not require a TransactionSigner for the source (so a PDA-backed deposit address works)", async () => {
    // The pivotal property: the SDK's caller doesn't have to pass a signer,
    // since the deposit address is a PDA that signV1 / swig CPI authorize.
    const from = (await generateKeyPairSigner()).address;
    const to = (await generateKeyPairSigner()).address;

    const ix = getSwigTransferSolInstruction({ from, to, lamports: 1n });

    expect(ix.accounts[0]).not.toHaveProperty("signer");
  });
});
