import { describe, it, expect, mock } from "bun:test";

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

describe("buildDelegateActions", () => {
  it("maps {kind:'all'} to a single .all() call", () => {
    calls.length = 0;
    const result = buildDelegateActions({ kind: "all" });
    expect(calls).toEqual([{ method: "all", arg: undefined }]);
    expect(result).toBe(GET_SENTINEL);
  });

  it("maps a weekly SOL cap to solRecurringLimit with SLOTS_PER_WEEK window", () => {
    calls.length = 0;
    buildDelegateActions({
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

  it("chains every requested guardrail in order", () => {
    calls.length = 0;
    buildDelegateActions({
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

  it("throws when guardrails specify no limit (empty authority is useless)", () => {
    expect(() => buildDelegateActions({ kind: "guardrails" })).toThrow(
      /at least one/i,
    );
  });
});
