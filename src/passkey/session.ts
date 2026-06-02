import { createKeyPairSignerFromPrivateKeyBytes } from "@solana/kit";
import { fetchSwig, getCreateSessionInstructions } from "@swig-wallet/kit";

import { sponsorTransaction } from "../sponsorship.js";
import { compileWithSponsor } from "./compile.js";
import {
  resolveSignatureConfirmationOptions,
  waitForSignatureConfirmation,
} from "./confirmation.js";
import { MAX_SESSION_SLOTS } from "./constants.js";
import { SessionBootstrapError } from "./errors.js";
import { requireSessionPasskeyRoleId } from "./role.js";
import { passkeySignerToSigningFn } from "./signing-fn.js";
import type {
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

  const [sponsor, latestBlockhash, currentSlot, swig] = await Promise.all([
    params.sponsorshipRpc.getFeePayer().send(),
    params.solanaRpc.getLatestBlockhash().send(),
    params.solanaRpc.getSlot().send(),
    fetchSwig(params.solanaRpc, params.wallet),
  ]);
  const parentRoleId = requireSessionPasskeyRoleId(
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
    latestBlockhash: latestBlockhash.value,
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
