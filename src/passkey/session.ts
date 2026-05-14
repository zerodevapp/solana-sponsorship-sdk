import {
  appendTransactionMessageInstructions,
  blockhash,
  compileTransaction,
  createNoopSigner,
  createTransactionMessage,
  generateKeyPairSigner,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type IInstruction,
  type KeyPairSigner,
  type Rpc,
  type Signature,
  type SolanaRpcApi,
  type Transaction,
} from "@solana/kit";
import {
  fetchSwig,
  getCreateSessionInstructions,
  getSignInstructions,
} from "@swig-wallet/kit";
import type { KitInstruction } from "@swig-wallet/lib";

import type { SponsorshipRpc } from "../sponsorship";
import { sponsorTransaction } from "../sponsorship";
import { MAX_SESSION_SLOTS } from "./constants";
import { passkeySignerToSigningFn } from "./signing-fn";
import type { PasskeySigner, PasskeyWallet, SessionKey } from "./types";
import {
  createPasskeyWallet,
  type CreatePasskeyWalletParams,
} from "./wallet";

export class SessionExpiredError extends Error {
  readonly name = "SessionExpiredError";
}

export class SessionBootstrapError extends Error {
  readonly name = "SessionBootstrapError";
  readonly cause: unknown;
  constructor(message: string, cause: unknown) {
    super(message);
    this.cause = cause;
  }
}

class WalletCreationTransactionError extends Error {
  readonly name = "WalletCreationTransactionError";
}

class WalletConfirmationConfigError extends Error {
  readonly name = "WalletConfirmationConfigError";
}

class WalletConfirmationTimeoutError extends Error {
  readonly name = "WalletConfirmationTimeoutError";
}

// =========================================================================
// createSessionKey
// =========================================================================

export type CreateSessionKeyParams = {
  wallet: Address;
  passkeySigner: PasskeySigner;
  durationSlots: bigint;
  sponsorshipRpc: SponsorshipRpc;
  solanaRpc: Rpc<SolanaRpcApi>;
};

export async function createSessionKey(
  params: CreateSessionKeyParams,
): Promise<{ session: SessionKey; signature: string }> {
  if (params.durationSlots > MAX_SESSION_SLOTS) {
    throw new Error(
      `durationSlots (${params.durationSlots}) exceeds max session length (${MAX_SESSION_SLOTS} slots)`,
    );
  }

  const sessionSigner = await generateKeyPairSigner();

  const sponsor = await params.sponsorshipRpc.getFeePayer().send();
  const { value: latest } = await params.solanaRpc.getLatestBlockhash().send();
  const currentSlot = await params.solanaRpc.getSlot().send();

  const swig = await fetchSwig(params.solanaRpc, params.wallet);
  const roles = swig.findRolesByAuthorityAddress(
    params.passkeySigner.publicKeyBytes,
  );
  if (roles.length === 0) {
    throw new Error(
      `no role found for passkey on swig ${params.wallet}`,
    );
  }
  const parentRoleId = roles[0].id;

  const sessionIxs = await getCreateSessionInstructions(
    swig,
    parentRoleId,
    sessionSigner.address,
    params.durationSlots,
    {
      signingFn: passkeySignerToSigningFn(params.passkeySigner),
      currentSlot,
      payer: sponsor,
    },
  );

  const transaction = await compileWithSponsor({
    sponsorshipRpc: params.sponsorshipRpc,
    instructions: sessionIxs,
    latestBlockhash: latest,
    extraSigner: null,
  });

  const { signature } = await sponsorTransaction(
    params.sponsorshipRpc,
    transaction,
  );

  return {
    session: {
      signer: sessionSigner,
      expiresAtSlot: currentSlot + params.durationSlots,
    },
    signature,
  };
}

// =========================================================================
// buildSessionSignedTransaction
// =========================================================================

export type BuildSessionSignedTransactionParams = {
  wallet: Address;
  session: SessionKey;
  innerInstructions: IInstruction[];
  sponsorshipRpc: SponsorshipRpc;
  solanaRpc: Rpc<SolanaRpcApi>;
};

export async function buildSessionSignedTransaction(
  params: BuildSessionSignedTransactionParams,
): Promise<Transaction> {
  const sponsor = await params.sponsorshipRpc.getFeePayer().send();
  const { value: latest } = await params.solanaRpc.getLatestBlockhash().send();
  const currentSlot = await params.solanaRpc.getSlot().send();

  if (currentSlot >= params.session.expiresAtSlot) {
    throw new SessionExpiredError(
      `session expired: currentSlot=${currentSlot} >= expiresAtSlot=${params.session.expiresAtSlot}`,
    );
  }

  const swig = await fetchSwig(params.solanaRpc, params.wallet);
  const role = swig.findRoleBySessionKey(params.session.signer.address);
  if (!role) {
    throw new Error(
      `no session role found for ${params.session.signer.address} on swig ${params.wallet}`,
    );
  }

  const swigIxs = await getSignInstructions(
    swig,
    role.id,
    params.innerInstructions as KitInstruction[],
    false,
    { payer: sponsor },
  );

  return compileWithSponsor({
    sponsorshipRpc: params.sponsorshipRpc,
    instructions: swigIxs,
    latestBlockhash: latest,
    extraSigner: params.session.signer,
  });
}

// =========================================================================
// createPasskeyWalletWithSession (convenience orchestration)
// =========================================================================

export type CreatePasskeyWalletWithSessionParams = CreatePasskeyWalletParams & {
  passkeySigner: PasskeySigner;
  sessionDurationSlots: bigint;
  walletConfirmation?: WalletConfirmationOptions;
};

export type WalletConfirmationOptions = {
  commitment?: "processed" | "confirmed" | "finalized";
  maxAttempts?: number;
  intervalMs?: number;
  searchTransactionHistory?: boolean;
};

export type CreatePasskeyWalletWithSessionResult =
  | {
      wallet: PasskeyWallet;
      walletSignature: string;
      session: SessionKey;
      sessionSignature: string;
    }
  | {
      wallet: PasskeyWallet;
      walletSignature: string;
      sessionError: SessionBootstrapError;
    };

export async function createPasskeyWalletWithSession(
  params: CreatePasskeyWalletWithSessionParams,
): Promise<CreatePasskeyWalletWithSessionResult> {
  // Step 1: wallet creation. Errors here propagate — there's nothing to keep.
  const { wallet, signature: walletSignature } = await createPasskeyWallet({
    sponsorshipRpc: params.sponsorshipRpc,
    solanaRpc: params.solanaRpc,
    credentialId: params.credentialId,
    publicKeyBytes: params.publicKeyBytes,
    walletId: params.walletId,
  });

  try {
    await waitForSignatureConfirmation(
      params.solanaRpc,
      walletSignature,
      params.walletConfirmation,
    );
  } catch (e) {
    if (e instanceof WalletCreationTransactionError ||
      e instanceof WalletConfirmationConfigError
    ) {
      throw e;
    }
    return {
      wallet,
      walletSignature,
      sessionError: new SessionBootstrapError(
        `session bootstrap failed: wallet creation confirmation did not complete: ${e instanceof Error ? e.message : String(e)}`,
        e,
      ),
    };
  }

  // Step 2: session creation. If this fails the wallet is still good — caller
  // keeps the wallet and can retry session creation later.
  try {
    const sessionResult = await createSessionKey({
      wallet: wallet.address,
      passkeySigner: params.passkeySigner,
      durationSlots: params.sessionDurationSlots,
      sponsorshipRpc: params.sponsorshipRpc,
      solanaRpc: params.solanaRpc,
    });
    return {
      wallet,
      walletSignature,
      session: sessionResult.session,
      sessionSignature: sessionResult.signature,
    };
  } catch (e) {
    return {
      wallet,
      walletSignature,
      sessionError: new SessionBootstrapError(
        `session bootstrap failed: ${e instanceof Error ? e.message : String(e)}`,
        e,
      ),
    };
  }
}

const COMMITMENT_RANK = {
  processed: 0,
  confirmed: 1,
  finalized: 2,
} as const;

async function waitForSignatureConfirmation(
  rpc: Rpc<SolanaRpcApi>,
  rawSignature: string,
  options: WalletConfirmationOptions = {},
): Promise<void> {
  const commitment = options.commitment ?? "confirmed";
  const maxAttempts = options.maxAttempts ?? 30;
  const intervalMs = options.intervalMs ?? 1_000;
  const searchTransactionHistory = options.searchTransactionHistory ?? true;

  if (maxAttempts < 1) {
    throw new WalletConfirmationConfigError(
      "walletConfirmation.maxAttempts must be at least 1",
    );
  }
  if (intervalMs < 0) {
    throw new WalletConfirmationConfigError(
      "walletConfirmation.intervalMs must be non-negative",
    );
  }

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const { value } = await rpc
      .getSignatureStatuses(
        [rawSignature as Signature],
        { searchTransactionHistory },
      )
      .send();
    const status = value[0];

    if (status?.err) {
      throw new WalletCreationTransactionError(
        `wallet creation transaction failed: ${formatRpcValue(status.err)}`,
      );
    }
    if (status?.confirmationStatus &&
      COMMITMENT_RANK[status.confirmationStatus] >= COMMITMENT_RANK[commitment]
    ) {
      return;
    }

    if (attempt < maxAttempts - 1) {
      await sleep(intervalMs);
    }
  }

  throw new WalletConfirmationTimeoutError(
    `wallet creation transaction ${rawSignature} was not ${commitment} after ${maxAttempts} status checks`,
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatRpcValue(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    typeof v === "bigint" ? v.toString() : v,
  ) ?? String(value);
}

// =========================================================================
// Helpers
// =========================================================================

async function compileWithSponsor(args: {
  sponsorshipRpc: SponsorshipRpc;
  instructions: KitInstruction[];
  latestBlockhash: { blockhash: string; lastValidBlockHeight: bigint };
  extraSigner: KeyPairSigner | null;
}): Promise<Transaction> {
  const sponsorAddress = await args.sponsorshipRpc.getFeePayer().send();
  const sponsorSigner = createNoopSigner(sponsorAddress);

  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(sponsorSigner, m),
    (m) => appendTransactionMessageInstructions(args.instructions, m),
    (m) =>
      setTransactionMessageLifetimeUsingBlockhash(
        {
          blockhash: blockhash(args.latestBlockhash.blockhash),
          lastValidBlockHeight: args.latestBlockhash.lastValidBlockHeight,
        },
        m,
      ),
  );

  const compiled = compileTransaction(message);
  if (!args.extraSigner) return compiled;

  const [sigDict] = await args.extraSigner.signTransactions([compiled]);
  return {
    ...compiled,
    signatures: { ...compiled.signatures, ...sigDict },
  };
}
