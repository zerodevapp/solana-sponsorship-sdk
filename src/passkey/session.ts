import {
  createKeyPairSignerFromPrivateKeyBytes,
  type Transaction,
} from "@solana/kit";
import {
  fetchSwig,
  getCreateSessionInstructions,
  getSignInstructions,
} from "@swig-wallet/kit";
import type { KitInstruction } from "@swig-wallet/lib";

import { sponsorTransaction } from "../sponsorship.js";
import { compileWithSponsor } from "./compile.js";
import {
  resolveSignatureConfirmationOptions,
  waitForSignatureConfirmation,
} from "./confirmation.js";
import { MAX_SESSION_SLOTS } from "./constants.js";
import { SessionBootstrapError, SessionExpiredError } from "./errors.js";
import { requirePasskeyRoleId } from "./role.js";
import { passkeySignerToSigningFn } from "./signing-fn.js";
import type {
  BuildSessionSignedTransactionParams,
  CreatePasskeyWalletWithSessionParams,
  CreatePasskeyWalletWithSessionResult,
  CreateSessionKeyParams,
  SessionKey,
} from "./types.js";
import { createPasskeyWallet } from "./wallet.js";

// =========================================================================
// createSessionKey
// =========================================================================

export async function createSessionKey(
  params: CreateSessionKeyParams,
): Promise<{ session: SessionKey; signature: string }> {
  if (params.durationSlots > MAX_SESSION_SLOTS) {
    throw new Error(
      `durationSlots (${params.durationSlots}) exceeds max session length (${MAX_SESSION_SLOTS} slots)`,
    );
  }

  // extractable: true so the session can be serialized via exportSession
  const sessionSeed = crypto.getRandomValues(new Uint8Array(32));
  const sessionSigner = await createKeyPairSignerFromPrivateKeyBytes(
    sessionSeed,
    true,
  );

  const sponsor = await params.sponsorshipRpc.getFeePayer().send();
  const { value: latest } = await params.solanaRpc.getLatestBlockhash().send();
  const currentSlot = await params.solanaRpc.getSlot().send();

  const swig = await fetchSwig(params.solanaRpc, params.wallet);
  const parentRoleId = requirePasskeyRoleId(
    swig,
    params.passkeySigner,
    params.wallet,
  );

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
    feePayer: sponsor,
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

export async function buildSessionSignedTransaction(
  params: BuildSessionSignedTransactionParams,
): Promise<Transaction> {
  const sponsor = await params.sponsorshipRpc.getFeePayer().send();
  const { value: latest } = await params.solanaRpc.getLatestBlockhash().send();
  const currentSlot = await params.solanaRpc.getSlot().send();

  if (currentSlot >= params.session.expiresAtSlot) {
    throw new SessionExpiredError(currentSlot, params.session.expiresAtSlot);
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
    feePayer: sponsor,
    instructions: swigIxs,
    latestBlockhash: latest,
    extraSigner: params.session.signer,
  });
}

// =========================================================================
// createPasskeyWalletWithSession (convenience orchestration)
// =========================================================================

export async function createPasskeyWalletWithSession(
  params: CreatePasskeyWalletWithSessionParams,
): Promise<CreatePasskeyWalletWithSessionResult> {
  const walletConfirmation = resolveSignatureConfirmationOptions(
    params.walletConfirmation,
  );

  // Step 1: wallet creation. Errors here propagate — there's nothing to keep.
  const { wallet, signature: walletSignature } = await createPasskeyWallet({
    sponsorshipRpc: params.sponsorshipRpc,
    solanaRpc: params.solanaRpc,
    credentialId: params.credentialId,
    publicKeyBytes: params.publicKeyBytes,
    walletId: params.walletId,
  });

  const confirmation = await waitForSignatureConfirmation(
    params.solanaRpc,
    walletSignature,
    walletConfirmation,
  );

  if (confirmation.kind === "failed") {
    throw new Error(confirmation.message);
  }
  if (confirmation.kind === "timeout") {
    return {
      wallet,
      walletSignature,
      sessionError: new SessionBootstrapError(
        `session bootstrap failed: wallet creation confirmation did not complete: ${confirmation.message}`,
        confirmation,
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
