import type { Address } from "@solana/kit";
import { Actions } from "@swig-wallet/lib";

// ~1 week of slots at ~400 ms/slot. The window governs when a recurring limit
// resets; the demo asserts the cap, not the reset cadence, so a nominal week is
// fine.
export const SLOTS_PER_WEEK = 1_512_000n;

export type DelegatePermissions =
  | { kind: "all" }
  | {
      kind: "guardrails";
      /** Recurring SOL cap (lamports) over SLOTS_PER_WEEK → solRecurringLimit. */
      solWeeklyLimitLamports?: bigint;
      /** Per-transaction SOL cap (lamports) → solLimit. */
      solPerTxLimitLamports?: bigint;
      /** Per-mint SPL token cap → tokenLimit. */
      tokenLimit?: { mint: Address; amount: bigint };
      /** Restrict CPIs to the curated System + SPL-Token set → programCurated. */
      programsCurated?: boolean;
    };

export function buildDelegateActions(permissions: DelegatePermissions) {
  if (permissions.kind === "all") {
    return Actions.set().all().get();
  }
  let b = Actions.set();
  let added = false;
  if (permissions.solWeeklyLimitLamports !== undefined) {
    b = b.solRecurringLimit({
      recurringAmount: permissions.solWeeklyLimitLamports,
      window: SLOTS_PER_WEEK,
    });
    added = true;
  }
  if (permissions.solPerTxLimitLamports !== undefined) {
    b = b.solLimit({ amount: permissions.solPerTxLimitLamports });
    added = true;
  }
  if (permissions.tokenLimit !== undefined) {
    b = b.tokenLimit({
      mint: permissions.tokenLimit.mint,
      amount: permissions.tokenLimit.amount,
    });
    added = true;
  }
  if (permissions.programsCurated) {
    b = b.programCurated();
    added = true;
  }
  if (!added) {
    throw new Error(
      "buildDelegateActions: guardrails must specify at least one limit — an authority with no actions cannot do anything",
    );
  }
  return b.get();
}
