import { describe, it, expect, mock } from "bun:test";
import {
  findAssociatedTokenPda,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token";
import type { Address } from "@solana/kit";

// Record the ActionsBuilder method chain. `Actions.set()` returns this recorder;
// every builder method pushes its name+arg and returns `this`; `.get()` returns
// a sentinel so callers can pass it on unchanged.
const calls: Array<{ method: string; arg?: unknown }> = [];
const GET_SENTINEL = { __actions: true };
function makeRecorder() {
  const rec: Record<string, unknown> = {};
  for (const m of [
    "all",
    "solRecurringLimit",
    "solLimit",
    "tokenLimit",
    "tokenRecurringLimit",
    "tokenDestinationLimit",
    "programCurated",
  ]) {
    rec[m] = (arg?: unknown) => {
      calls.push({ method: m, arg });
      return rec;
    };
  }
  rec["get"] = () => GET_SENTINEL;
  return rec;
}
mock.module("@swig-wallet/lib", () => ({
  Actions: { set: () => makeRecorder() },
}));

import {
  buildDelegateActions,
  SLOTS_PER_WEEK,
} from "../../passkey/permissions";

const USDC = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU" as Address;
// Any valid 32-byte address works as an ATA owner in a unit test.
const PAYEE = "11111111111111111111111111111111" as Address;

describe("buildDelegateActions", () => {
  it("maps {kind:'all'} to a single .all() call", async () => {
    calls.length = 0;
    const result = await buildDelegateActions({ kind: "all" });
    expect(calls).toEqual([{ method: "all", arg: undefined }]);
    expect(result).toBe(GET_SENTINEL);
  });

  it("maps a weekly SOL cap to solRecurringLimit with SLOTS_PER_WEEK window", async () => {
    calls.length = 0;
    await buildDelegateActions({
      kind: "guardrails",
      solWeeklyLimitLamports: 500_000_000n,
    });
    expect(calls).toEqual([
      {
        method: "solRecurringLimit",
        arg: { recurringAmount: 500_000_000n, window: SLOTS_PER_WEEK },
      },
    ]);
  });

  it("chains every requested guardrail in order", async () => {
    calls.length = 0;
    await buildDelegateActions({
      kind: "guardrails",
      solWeeklyLimitLamports: 1n,
      solPerTxLimitLamports: 2n,
      tokenLimit: { mint: "Mint11111111111111111111111111111111111111" as never, amount: 3n },
      programsCurated: true,
    });
    expect(calls.map((c) => c.method)).toEqual([
      "solRecurringLimit",
      "solLimit",
      "tokenLimit",
      "programCurated",
    ]);
  });

  it("maps tokenRecurringLimit to a recurring token action", async () => {
    calls.length = 0;
    await buildDelegateActions({
      kind: "guardrails",
      tokenRecurringLimit: { mint: USDC, amount: 1_000_000n, window: 30n },
    });
    expect(calls).toEqual([
      {
        method: "tokenRecurringLimit",
        arg: { mint: USDC, recurringAmount: 1_000_000n, window: 30n },
      },
    ]);
  });

  it("maps tokenDestinationLimit to a destination action on the owner's ATA (derived by the SDK)", async () => {
    calls.length = 0;
    const [ata] = await findAssociatedTokenPda({
      mint: USDC,
      owner: PAYEE,
      tokenProgram: TOKEN_PROGRAM_ADDRESS,
    });
    await buildDelegateActions({
      kind: "guardrails",
      tokenDestinationLimit: { mint: USDC, destinationOwner: PAYEE, amount: 2_000_000n },
    });
    expect(calls).toEqual([
      {
        method: "tokenDestinationLimit",
        arg: { mint: USDC, amount: 2_000_000n, destination: ata },
      },
    ]);
  });

  it("throws when guardrails specify no limit (empty authority is useless)", async () => {
    await expect(buildDelegateActions({ kind: "guardrails" })).rejects.toThrow(
      /at least one/i,
    );
  });
});
