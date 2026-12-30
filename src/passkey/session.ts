import {
  type Address,
  createKeyPairSignerFromPrivateKeyBytes,
} from "@solana/kit";
import { fetchSwig, getCreateSessionInstructions } from "@swig-wallet/kit";

import type { ZeroDevSponsorClient } from "../client/index.js";
import { requireLegacySponsorship, sponsorTransaction } from "../sponsorship.js";
import { compileWithSponsor } from "./compile.js";
import { resolveSignatureConfirmationOptions } from "./confirmation.js";
import { MAX_SESSION_SLOTS } from "./constants.js";
import { SessionConfirmationError } from "./errors.js";
import { requireSessionPasskeyRoleId } from "./role.js";
import { passkeySignerToSigningFn } from "./signing-fn.js";
import type {
  PasskeySigner,
  SessionKey,
  SignatureConfirmationOptions,
} from "./types.js";

// =========================================================================
// createSessionInternal — the live path used by `account.createSession`.
// Routes the sponsor fee-payer lookup through `client.getFeePayer()` so the
// client's TTL cache is honored (callers that warm the cache via other
// sponsorAndSend calls see zero extra `zd_getFeePayer` round-trips here).
// =========================================================================

export type CreateSessionInternalParams = {
  wallet: Address;
  passkeySigner: PasskeySigner;
  durationSlots: bigint;
  client: Pick<
    ZeroDevSponsorClient,
    "sponsorshipRpc" | "sponsorshipMode" | "solanaRpc" | "getFeePayer" | "confirm"
  >;
  /**
   * Confirmation gate for the session-create broadcast. Defaults to
   * `'confirmed'`; pass `false` to skip the poll (caller takes
   * responsibility for confirming the returned `signature` before use).
   *
   * @see CreateAccountParams.confirm — the same contract applies here for
   *   session-create timing relative to subsequent session-signed sends.
   */
  confirm?: SignatureConfirmationOptions | false;
};

export async function createSessionInternal(
  params: CreateSessionInternalParams,
): Promise<{ session: SessionKey; signature: string }> {
  requireLegacySponsorship(params.client.sponsorshipMode, "account.createSession");
  if (params.durationSlots <= 0n) {
    throw new Error(
      `durationSlots must be > 0 (got ${params.durationSlots}) — a session with zero or negative duration would be expired on creation`,
    );
  }
  if (params.durationSlots > MAX_SESSION_SLOTS) {
    throw new Error(
      `durationSlots (${params.durationSlots}) exceeds max session length (${MAX_SESSION_SLOTS} slots)`,
    );
  }

  // Validate the confirmation config BEFORE broadcast — an invalid
  // `maxAttempts: 0` etc. should not cost the caller a sponsored session
  // create. Mirrors the same gate in `createAccount` / `createAccountWithSession`.
  if (params.confirm !== false) {
    resolveSignatureConfirmationOptions(params.confirm);
  }

  // extractable: true so the session can be serialized via exportSession
  const sessionSeed = crypto.getRandomValues(new Uint8Array(32));
  const sessionSigner = await createKeyPairSignerFromPrivateKeyBytes(
    sessionSeed,
    true,
  );

  const [sponsor, latestBlockhash, currentSlot, swig] = await Promise.all([
    params.client.getFeePayer(),
    params.client.solanaRpc.getLatestBlockhash({ commitment: "finalized" }).send(),
    params.client.solanaRpc.getSlot().send(),
    fetchSwig(params.client.solanaRpc, params.wallet),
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
    params.client.sponsorshipRpc,
    transaction,
  );

  // Confirm the session-create broadcast before returning. Without this,
  // a caller doing `const {session} = await account.createSession(...);
  // await account.send({signWith: session, ...})` races the broadcast and
  // the inner-send `findRoleBySessionKey` returns null.
  if (params.confirm !== false) {
    const confirmation = await params.client.confirm(signature, params.confirm);
    if (confirmation.kind === "failed") {
      throw new SessionConfirmationError(
        params.wallet,
        signature,
        "failed",
        `session creation transaction failed on-chain: ${confirmation.message}`,
      );
    }
    if (confirmation.kind === "timeout") {
      throw new SessionConfirmationError(
        params.wallet,
        signature,
        "timeout",
        `session creation confirmation did not complete: ${confirmation.message}`,
      );
    }
  }

  return {
    session: {
      signer: sessionSigner,
      expiresAtSlot: currentSlot + params.durationSlots,
    },
    signature,
  };
}
