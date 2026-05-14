import {
  type Rpc,
  type Signature,
  type SolanaRpcApi,
} from "@solana/kit";

import type {
  WalletConfirmationOptions,
  WalletConfirmationResult,
  WalletConfirmationSettings,
} from "./types";

const COMMITMENT_RANK = {
  processed: 0,
  confirmed: 1,
  finalized: 2,
} as const;

export function resolveWalletConfirmationOptions(
  options: WalletConfirmationOptions = {},
): WalletConfirmationSettings {
  const settings = {
    commitment: options.commitment ?? "confirmed",
    maxAttempts: options.maxAttempts ?? 30,
    intervalMs: options.intervalMs ?? 1_000,
    searchTransactionHistory: options.searchTransactionHistory ?? true,
  };

  if (settings.maxAttempts < 1) {
    throw new RangeError("walletConfirmation.maxAttempts must be at least 1");
  }
  if (settings.intervalMs < 0) {
    throw new RangeError("walletConfirmation.intervalMs must be non-negative");
  }

  return settings;
}

export async function waitForSignatureConfirmation(
  rpc: Rpc<SolanaRpcApi>,
  rawSignature: string,
  options: WalletConfirmationSettings,
): Promise<WalletConfirmationResult> {
  const { commitment, maxAttempts, intervalMs, searchTransactionHistory } =
    options;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const { value } = await rpc
      .getSignatureStatuses(
        [rawSignature as Signature],
        { searchTransactionHistory },
      )
      .send();
    const status = value[0];

    if (status?.err) {
      return {
        kind: "failed",
        message: `wallet creation transaction failed: ${formatRpcValue(status.err)}`,
      };
    }
    if (
      status?.confirmationStatus &&
      COMMITMENT_RANK[status.confirmationStatus] >= COMMITMENT_RANK[commitment]
    ) {
      return { kind: "confirmed" };
    }

    if (attempt < maxAttempts - 1) {
      await sleep(intervalMs);
    }
  }

  return {
    kind: "timeout",
    message: `wallet creation transaction ${rawSignature} was not ${commitment} after ${maxAttempts} status checks`,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatRpcValue(value: unknown): string {
  return (
    JSON.stringify(value, (_key, v) =>
      typeof v === "bigint" ? v.toString() : v,
    ) ?? String(value)
  );
}
