import { describe, it, expect, mock } from "bun:test";
import { type Address } from "@solana/kit";

import { buildSwigKitMockFactory } from "../client/helpers";

type WithCreateArgs = {
  payer: Address;
  authorityInfo: { type: number };
};

let lastWithCreateArgs: WithCreateArgs | undefined;

function captureWithCreateArgs(args: unknown) {
  lastWithCreateArgs = args as WithCreateArgs;
}

const swigMock = buildSwigKitMockFactory({
  onWithCreateSwigInstruction: captureWithCreateArgs,
});

mock.module("@swig-wallet/kit", swigMock.factory);

import { buildCreateMultiAuthoritySwigTx } from "../../passkey/multi-authority";
import { testPasskeyKeypair } from "./helpers";

const TEST_FEE_PAYER = "FeePayer11111111111111111111111111111111111" as Address;
const TEST_BLOCKHASH = "x".repeat(43);
const TEST_WALLET_ID = new Uint8Array(32).fill(9);

function resetMock() {
  lastWithCreateArgs = undefined;
  swigMock.reset();
  swigMock.setKnobs({ onWithCreateSwigInstruction: captureWithCreateArgs });
}

function buildArgs(authorities: ("session" | "direct")[]) {
  return {
    sponsor: TEST_FEE_PAYER,
    latestBlockhash: { blockhash: TEST_BLOCKHASH, lastValidBlockHeight: 1n },
    passkeyPublicKeyBytes: testPasskeyKeypair().publicKey,
    authorities,
    walletId: TEST_WALLET_ID,
  };
}

describe("buildCreateMultiAuthoritySwigTx", () => {
  it("builds one instruction containing both authorities (session + direct)", async () => {
    resetMock();
    const result = await buildCreateMultiAuthoritySwigTx(
      buildArgs(["session", "direct"]),
    );

    expect(swigMock.counters.withCreateSwigInstructionCalls).toBe(1);
    expect(swigMock.counters.addAuthorityCalls).toBe(1);
    expect(swigMock.counters.getInstructionsCalls).toBe(1);
    expect(lastWithCreateArgs?.payer).toBe(TEST_FEE_PAYER);
    expect(result.walletAddress).toBeDefined();
    expect(result.message).toBeDefined();
    expect(result.walletId).toEqual(TEST_WALLET_ID);
  });

  it("builds one instruction containing one authority when authorities=['session']", async () => {
    resetMock();
    await buildCreateMultiAuthoritySwigTx(buildArgs(["session"]));

    expect(swigMock.counters.withCreateSwigInstructionCalls).toBe(1);
    expect(swigMock.counters.addAuthorityCalls).toBe(0);
    expect(swigMock.counters.getInstructionsCalls).toBe(1);
    expect(lastWithCreateArgs?.authorityInfo.type).toBe(6);
  });

  it("builds one instruction containing one authority when authorities=['direct']", async () => {
    resetMock();
    await buildCreateMultiAuthoritySwigTx(buildArgs(["direct"]));

    expect(swigMock.counters.withCreateSwigInstructionCalls).toBe(1);
    expect(swigMock.counters.addAuthorityCalls).toBe(0);
    expect(lastWithCreateArgs?.authorityInfo.type).toBe(5);
  });

  it("rejects empty authorities array", async () => {
    resetMock();
    await expect(
      buildCreateMultiAuthoritySwigTx(buildArgs([])),
    ).rejects.toThrow(/at least one authority/);
    expect(swigMock.counters.withCreateSwigInstructionCalls).toBe(0);
  });

  it("rejects duplicate authorities (would brick the wallet)", async () => {
    resetMock();
    await expect(
      buildCreateMultiAuthoritySwigTx(buildArgs(["session", "session"])),
    ).rejects.toThrow(/must not contain duplicates/);
    expect(swigMock.counters.withCreateSwigInstructionCalls).toBe(0);

    await expect(
      buildCreateMultiAuthoritySwigTx(buildArgs(["direct", "direct"])),
    ).rejects.toThrow(/must not contain duplicates/);
    expect(swigMock.counters.withCreateSwigInstructionCalls).toBe(0);
  });
});
