import {
  commitmentComparator,
  type Rpc,
  type Signature,
  type SolanaRpcApi,
} from "@solana/kit";

import type {
  SignatureConfirmationOptions,
  SignatureConfirmationResult,
  SignatureConfirmationSettings,
} from "./types.js";

export function resolveSignatureConfirmationOptions(
  options: SignatureConfirmationOptions = {},
): SignatureConfirmationSettings {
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
  options: SignatureConfirmationSettings,
  lastValidBlockHeight?: bigint,
): Promise<SignatureConfirmationResult> {
  const { commitment, maxAttempts, intervalMs, searchTransactionHistory } =
    options;

  const signatureStatus = async (searchHistory: boolean) => {
    const { value } = await rpc.getSignatureStatuses(
      [rawSignature as Signature], { searchTransactionHistory: searchHistory },
    ).send();
    const status = value[0];
    if (status === undefined) {
      throw new Error("Solana RPC returned no signature status entry");
    }
    return status;
  };
  const confirmation = (
    status: Awaited<ReturnType<typeof signatureStatus>>,
  ): SignatureConfirmationResult | undefined => {
    const reachedCommitment = status?.confirmationStatus &&
      commitmentComparator(status.confirmationStatus, commitment) >= 0;
    if (status?.err && (lastValidBlockHeight === undefined || reachedCommitment)) {
      return {
        kind: "failed",
        message: `transaction failed: ${formatRpcValue(status.err)}`,
      };
    }
    if (reachedCommitment) {
      return { kind: "confirmed" };
    }
    return undefined;
  };

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const status = await signatureStatus(searchTransactionHistory);
      const result = confirmation(status);
      if (result) return result;

      if (lastValidBlockHeight !== undefined) {
        const { blockHeight } = await rpc.getEpochInfo({ commitment: "finalized" }).send();
        if (blockHeight > lastValidBlockHeight) {
          const history = await signatureStatus(true).catch(() => null);
          return confirmation(history) ?? {
            kind: "unknown",
            blockhashExpired: true,
            message: `transaction ${rawSignature} can no longer be submitted and prior inclusion is unconfirmed`,
          };
        }
      }
    } catch (error) {
      if (lastValidBlockHeight === undefined) throw error;
    }

    if (attempt < maxAttempts - 1) {
      await sleep(intervalMs);
    }
  }

  return {
    kind: lastValidBlockHeight === undefined ? "timeout" : "unknown",
    message: `transaction ${rawSignature} was not ${commitment} after ${maxAttempts} status checks`,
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
