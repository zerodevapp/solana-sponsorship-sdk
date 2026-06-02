import {
  type Address,
  createKeyPairSignerFromPrivateKeyBytes,
  type Rpc,
  type SolanaRpcApi,
} from "@solana/kit";
import { fetchSwig, getCreateSessionInstructions } from "@swig-wallet/kit";

import type { ZeroDevSponsorClient } from "../client/index.js";
import { sponsorTransaction } from "../sponsorship.js";
import { compileWithSponsor } from "./compile.js";
import {
  resolveSignatureConfirmationOptions,
  waitForSignatureConfirmation,
} from "./confirmation.js";
import { MAX_SESSION_SLOTS } from "./constants.js";
import {
  SessionBootstrapError,
  SessionConfirmationError,
} from "./errors.js";
import { requireSessionPasskeyRoleId } from "./role.js";
import { passkeySignerToSigningFn } from "./signing-fn.js";
import type {
  CreatePasskeyWalletWithSessionParams,
  CreatePasskeyWalletWithSessionResult,
  CreateSessionKeyParams,
  PasskeySigner,
  SessionKey,
  SignatureConfirmationOptions,
} from "./types.js";
import { createPasskeyWallet } from "./wallet.js";

// =========================================================================
// createSessionInternal — preferred path used by account.createSession.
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
    "sponsorshipRpc" | "solanaRpc" | "getFeePayer" | "confirm"
  >;
  /**
   * Confirmation level for the session-create broadcast.
   * - Default: `'confirmed'` — `account.createSession` resolves only after
   *   the session role is queryable on the supplied `solanaRpc`. Subsequent
   *   `account.send({signWith: session})` calls won't race the broadcast.
   * - `false` — skip the confirmation poll entirely; the returned session
   *   may not yet be usable. The caller is responsible for polling
   *   `client.confirm(signature, ...)` before any session-signed send.
   * - Object — passed through to `client.confirm(signature, opts)`.
   */
  confirm?: SignatureConfirmationOptions | false;
};

export async function createSessionInternal(
  params: CreateSessionInternalParams,
): Promise<{ session: SessionKey; signature: string }> {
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

// =========================================================================
// createSessionKey — compat shim around createSessionInternal.
// Adapts the older `{ sponsorshipRpc, solanaRpc }` shape used by
// createPasskeyWalletWithSession and existing tests onto the new internal
// helper. Slated for removal in Task 11.
// =========================================================================

export async function createSessionKey(
  params: CreateSessionKeyParams,
): Promise<{ session: SessionKey; signature: string }> {
  const client = adaptLegacyClient(params.sponsorshipRpc, params.solanaRpc);
  return createSessionInternal({
    wallet: params.wallet,
    passkeySigner: params.passkeySigner,
    durationSlots: params.durationSlots,
    client,
  });
}

function adaptLegacyClient(
  sponsorshipRpc: CreateSessionKeyParams["sponsorshipRpc"],
  solanaRpc: Rpc<SolanaRpcApi>,
): CreateSessionInternalParams["client"] {
  return {
    sponsorshipRpc,
    solanaRpc,
    getFeePayer: () => sponsorshipRpc.getFeePayer().send(),
    confirm: (signature, options) =>
      waitForSignatureConfirmation(
        solanaRpc,
        signature,
        resolveSignatureConfirmationOptions(options),
      ),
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
