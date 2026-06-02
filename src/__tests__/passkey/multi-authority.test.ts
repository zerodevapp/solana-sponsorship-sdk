import { describe, it, expect, mock } from "bun:test";
import { address, getAddressDecoder, type Address } from "@solana/kit";

let builderCalls = 0;
let addAuthorityCalls = 0;
let getInstructionsCalls = 0;
let lastWithCreateArgs: any = null;
let lastAddAuthorityArgs: any[] = [];

mock.module("@swig-wallet/kit", () => {
  // Mock the fluent builder. Returned object supports .addAuthority(...) and
  // .getInstructions().
  const stubBuilder = {
    addAuthority(authorityInfo: any, actions: any) {
      addAuthorityCalls++;
      lastAddAuthorityArgs.push({ authorityInfo, actions });
      return stubBuilder;
    },
    getInstructions: async () => {
      getInstructionsCalls++;
      return [
        {
          programAddress: address("swigypWHEksbC64pWKwah1WTeh9JXwx8H1rJHLdbQMB"),
          accounts: [],
          data: new Uint8Array([0x42, addAuthorityCalls + 1]),
        },
      ];
    },
  };

  return {
    AddMultipleAuthoritiesInstructionBuilder: {
      withCreateSwigInstruction(args: any) {
        builderCalls++;
        lastWithCreateArgs = args;
        return stubBuilder;
      },
    },
    findSwigPda: async (id: Uint8Array) => {
      const bytes = new Uint8Array(32);
      bytes.set(id.subarray(0, 32));
      return getAddressDecoder().decode(bytes);
    },
  };
});

import { buildCreateMultiAuthoritySwigTx } from "../../passkey/multi-authority";
import { testPasskeyKeypair } from "./helpers";

function resetCounters() {
  builderCalls = 0;
  addAuthorityCalls = 0;
  getInstructionsCalls = 0;
  lastWithCreateArgs = null;
  lastAddAuthorityArgs = [];
}

describe("buildCreateMultiAuthoritySwigTx", () => {
  it("builds one instruction containing both authorities (session + direct)", async () => {
    resetCounters();
    const pub = testPasskeyKeypair().publicKey; // real compressed-P256 (0x02/0x03 prefix)
    const result = await buildCreateMultiAuthoritySwigTx({
      sponsor: "FeePayer11111111111111111111111111111111111" as Address,
      latestBlockhash: { blockhash: "x".repeat(43), lastValidBlockHeight: 1n },
      passkeyPublicKeyBytes: pub,
      authorities: ["session", "direct"],
      walletId: new Uint8Array(32).fill(9),
    });

    expect(builderCalls).toBe(1);
    expect(addAuthorityCalls).toBe(1); // first authority via constructor, second via addAuthority
    expect(getInstructionsCalls).toBe(1);
    expect(lastWithCreateArgs).not.toBeNull();
    expect(lastWithCreateArgs.payer).toBe("FeePayer11111111111111111111111111111111111");
    expect(result.walletAddress).toBeDefined();
    expect(result.message).toBeDefined();
    expect(result.walletId).toEqual(new Uint8Array(32).fill(9));
  });

  it("builds one instruction containing one authority when authorities=['session']", async () => {
    resetCounters();
    const pub = testPasskeyKeypair().publicKey;
    await buildCreateMultiAuthoritySwigTx({
      sponsor: "FeePayer11111111111111111111111111111111111" as Address,
      latestBlockhash: { blockhash: "x".repeat(43), lastValidBlockHeight: 1n },
      passkeyPublicKeyBytes: pub,
      authorities: ["session"],
      walletId: new Uint8Array(32).fill(9),
    });

    expect(builderCalls).toBe(1);
    expect(addAuthorityCalls).toBe(0); // only the constructor authority
    expect(getInstructionsCalls).toBe(1);
    // Ported from the deleted passkey/wallet.test.ts: the kind→authorityInfo
    // mapping must pick the SessionAuthorityInfo branch (AuthorityType
    // Secp256r1Session = 6) — not the direct one (Secp256r1 = 5).
    expect((lastWithCreateArgs.authorityInfo as { type: number }).type).toBe(6);
  });

  it("builds one instruction containing one authority when authorities=['direct']", async () => {
    resetCounters();
    const pub = testPasskeyKeypair().publicKey;
    await buildCreateMultiAuthoritySwigTx({
      sponsor: "FeePayer11111111111111111111111111111111111" as Address,
      latestBlockhash: { blockhash: "x".repeat(43), lastValidBlockHeight: 1n },
      passkeyPublicKeyBytes: pub,
      authorities: ["direct"],
      walletId: new Uint8Array(32).fill(9),
    });

    expect(builderCalls).toBe(1);
    expect(addAuthorityCalls).toBe(0);
    // Ported from the deleted passkey/wallet.test.ts: direct picks the
    // non-session authority info (AuthorityType Secp256r1 = 5).
    expect((lastWithCreateArgs.authorityInfo as { type: number }).type).toBe(5);
  });

  it("rejects empty authorities array", async () => {
    resetCounters();
    const pub = testPasskeyKeypair().publicKey;
    await expect(
      buildCreateMultiAuthoritySwigTx({
        sponsor: "FeePayer11111111111111111111111111111111111" as Address,
        latestBlockhash: { blockhash: "x".repeat(43), lastValidBlockHeight: 1n },
        passkeyPublicKeyBytes: pub,
        authorities: [],
        walletId: new Uint8Array(32).fill(9),
      }),
    ).rejects.toThrow(/at least one authority/);
    expect(builderCalls).toBe(0);
  });

  it("rejects duplicate authorities (would brick the wallet)", async () => {
    resetCounters();
    const pub = testPasskeyKeypair().publicKey;
    await expect(
      buildCreateMultiAuthoritySwigTx({
        sponsor: "FeePayer11111111111111111111111111111111111" as Address,
        latestBlockhash: { blockhash: "x".repeat(43), lastValidBlockHeight: 1n },
        passkeyPublicKeyBytes: pub,
        authorities: ["session", "session"],
        walletId: new Uint8Array(32).fill(9),
      }),
    ).rejects.toThrow(/must not contain duplicates/);
    expect(builderCalls).toBe(0);

    await expect(
      buildCreateMultiAuthoritySwigTx({
        sponsor: "FeePayer11111111111111111111111111111111111" as Address,
        latestBlockhash: { blockhash: "x".repeat(43), lastValidBlockHeight: 1n },
        passkeyPublicKeyBytes: pub,
        authorities: ["direct", "direct"],
        walletId: new Uint8Array(32).fill(9),
      }),
    ).rejects.toThrow(/must not contain duplicates/);
    expect(builderCalls).toBe(0);
  });
});
