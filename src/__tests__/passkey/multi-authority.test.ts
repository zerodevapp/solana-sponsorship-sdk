import { describe, it, expect, mock } from "bun:test";
import { type Address } from "@solana/kit";

import { buildSwigKitMockFactory } from "../client/helpers";

type WithCreateArgs = {
  payer: Address;
  authorityInfo: { type: number };
  options?: { signingFn?: unknown; currentSlot?: bigint };
};

let lastWithCreateArgs: WithCreateArgs | undefined;

function captureWithCreateArgs(args: unknown) {
  lastWithCreateArgs = args as WithCreateArgs;
}

const swigMock = buildSwigKitMockFactory({
  onWithCreateSwigInstruction: captureWithCreateArgs,
});

mock.module("@swig-wallet/kit", swigMock.factory);

const actionCalls: string[] = [];
function makeActionsRecorder() {
  const r: Record<string, unknown> = {};
  for (const m of ["all", "solRecurringLimit", "solLimit", "tokenLimit", "programCurated"]) {
    r[m] = () => { actionCalls.push(m); return r; };
  }
  r["get"] = () => ({});
  return r;
}
mock.module("@swig-wallet/lib", () => ({
  Actions: { set: () => makeActionsRecorder() },
  createSecp256r1AuthorityInfo: (pk: Uint8Array) => ({ type: 5, pk }),
  createSecp256r1SessionAuthorityInfo: (pk: Uint8Array) => ({ type: 6, pk }),
}));

import { buildCreateMultiAuthoritySwigTx } from "../../passkey/multi-authority";
import { testPasskeyKeypair } from "./helpers";

const TEST_FEE_PAYER = "FeePayer11111111111111111111111111111111111" as Address;
const TEST_BLOCKHASH = "x".repeat(43);
const TEST_WALLET_ID = new Uint8Array(32).fill(9);
const TEST_CURRENT_SLOT = 123n;
// Never invoked — swig is mocked; identity is asserted via forwarding.
const TEST_SIGNING_FN = async (message: Uint8Array) => ({
  signature: new Uint8Array(64),
  prefix: new Uint8Array(0),
  message,
});

function resetMock() {
  lastWithCreateArgs = undefined;
  swigMock.reset();
  swigMock.setKnobs({ onWithCreateSwigInstruction: captureWithCreateArgs });
}

function buildArgs(
  authorities: ("session" | "direct")[],
  extra: {
    rootSignature?: { signingFn: typeof TEST_SIGNING_FN; currentSlot: bigint };
  } = {},
) {
  return {
    sponsor: TEST_FEE_PAYER,
    latestBlockhash: { blockhash: TEST_BLOCKHASH, lastValidBlockHeight: 1n },
    passkeyPublicKeyBytes: testPasskeyKeypair().publicKey,
    authorities,
    walletId: TEST_WALLET_ID,
    ...extra,
  };
}

function multiAuthorityArgs(authorities: ("session" | "direct")[]) {
  return buildArgs(authorities, {
    rootSignature: {
      signingFn: TEST_SIGNING_FN,
      currentSlot: TEST_CURRENT_SLOT,
    },
  });
}

describe("buildCreateMultiAuthoritySwigTx", () => {
  it("builds one instruction containing both authorities (direct root + added session)", async () => {
    resetMock();
    const result = await buildCreateMultiAuthoritySwigTx(
      multiAuthorityArgs(["direct", "session"]),
    );

    expect(swigMock.counters.withCreateSwigInstructionCalls).toBe(1);
    expect(swigMock.counters.addAuthorityCalls).toBe(1);
    expect(swigMock.counters.getInstructionsCalls).toBe(1);
    expect(lastWithCreateArgs?.payer).toBe(TEST_FEE_PAYER);
    // Root must be the direct authority (type 5).
    expect(lastWithCreateArgs?.authorityInfo.type).toBe(5);
    // signingFn/currentSlot must be forwarded into the builder options —
    // swig stores them and reuses them for every eager addAuthority build.
    expect(lastWithCreateArgs?.options?.signingFn).toBe(TEST_SIGNING_FN);
    expect(lastWithCreateArgs?.options?.currentSlot).toBe(TEST_CURRENT_SLOT);
    expect(result.walletAddress).toBeDefined();
    expect(result.message).toBeDefined();
    expect(result.walletId).toEqual(TEST_WALLET_ID);
  });

  it("rejects multi-authority creation without rootSignature (pre-empts swig's opaque error)", async () => {
    resetMock();
    await expect(
      buildCreateMultiAuthoritySwigTx(buildArgs(["direct", "session"])),
    ).rejects.toThrow(/signingFn and currentSlot are required/);
    expect(swigMock.counters.withCreateSwigInstructionCalls).toBe(0);
  });

  it("canonicalizes a session-first order so 'direct' is root (authorities is order-insensitive)", async () => {
    resetMock();
    const result = await buildCreateMultiAuthoritySwigTx(
      multiAuthorityArgs(["session", "direct"]),
    );
    // Same shape as the ["direct","session"] case: root is the direct
    // authority (type 5), session is added — array order carries no
    // caller-facing meaning.
    expect(swigMock.counters.withCreateSwigInstructionCalls).toBe(1);
    expect(swigMock.counters.addAuthorityCalls).toBe(1);
    expect(lastWithCreateArgs?.authorityInfo.type).toBe(5);
    expect(result.walletAddress).toBeDefined();
  });

  it("builds one instruction containing one authority when authorities=['session']", async () => {
    resetMock();
    await buildCreateMultiAuthoritySwigTx(buildArgs(["session"]));

    expect(swigMock.counters.withCreateSwigInstructionCalls).toBe(1);
    expect(swigMock.counters.addAuthorityCalls).toBe(0);
    expect(swigMock.counters.getInstructionsCalls).toBe(1);
    expect(lastWithCreateArgs?.authorityInfo.type).toBe(6);
    // Single-authority creation stays signer-free.
    expect(lastWithCreateArgs?.options?.signingFn).toBeUndefined();
    expect(lastWithCreateArgs?.options?.currentSlot).toBeUndefined();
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

  it("gives the direct (owner) authority .all() and the session (delegate) authority the guardrail actions", async () => {
    resetMock();
    actionCalls.length = 0;
    await buildCreateMultiAuthoritySwigTx({
      ...multiAuthorityArgs(["direct", "session"]),
      permissions: { kind: "guardrails", solWeeklyLimitLamports: 500_000_000n },
    });
    // Root (.all()) is built once; the delegate's solRecurringLimit once.
    expect(actionCalls).toContain("all");
    expect(actionCalls).toContain("solRecurringLimit");
  });

  it("defaults both authorities to .all() when no permissions are given", async () => {
    resetMock();
    actionCalls.length = 0;
    await buildCreateMultiAuthoritySwigTx(multiAuthorityArgs(["direct", "session"]));
    expect(actionCalls.filter((m) => m === "all").length).toBe(2);
    expect(actionCalls).not.toContain("solRecurringLimit");
  });

  it("rejects guardrail permissions on a session-only wallet (would brick it — no authority left to escalate)", async () => {
    resetMock();
    await expect(
      buildCreateMultiAuthoritySwigTx({
        ...buildArgs(["session"]),
        permissions: { kind: "guardrails", solWeeklyLimitLamports: 1n },
      }),
    ).rejects.toThrow(/brick|direct|owner/i);
    expect(swigMock.counters.withCreateSwigInstructionCalls).toBe(0);
  });
});
