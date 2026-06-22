import {
  type Address,
  compileTransaction,
  isSolanaError,
  SOLANA_ERROR__ACCOUNTS__ACCOUNT_NOT_FOUND,
} from "@solana/kit";
import { fetchSwig } from "@swig-wallet/kit";

import { resolveSignatureConfirmationOptions } from "../passkey/confirmation.js";
import {
  AttachAccountMismatchError,
  CredentialMismatchError,
  SessionBootstrapError,
  WalletConfirmationError,
} from "../passkey/errors.js";
import { bytesEqual, hexCredentialId } from "../passkey/extract.js";
import {
  buildCreateMultiAuthoritySwigTx,
  type AuthorityKind,
} from "../passkey/multi-authority.js";
import type { DelegatePermissions } from "../passkey/permissions.js";
import {
  browserPasskeySignerAvailable,
  createBrowserPasskeySigner,
} from "../passkey/signer.js";
import { passkeySignerToSigningFn } from "../passkey/signing-fn.js";
import type {
  PasskeySigner,
  SessionKey,
  SignatureConfirmationOptions,
  UpstreamSigningFn,
} from "../passkey/types.js";
import { sponsorTransaction } from "../sponsorship.js";

import {
  attachAccount,
  attachAccountLazy,
  type PasskeyAccount,
} from "./account.js";
// Type-only to avoid a runtime cycle.
import type { ZeroDevSponsorClient } from "./index.js";

export type Credential = {
  credentialId: Uint8Array;
  publicKeyBytes: Uint8Array;
  rpId: string;
};

/**
 * The two signals that a just-broadcast wallet-create simply has not landed
 * yet — as opposed to a genuine failure: the swig PDA does not exist (Solana
 * account-not-found), or it exists but no role matches the credential yet
 * (`AttachAccountMismatchError`). Anything else (RPC transport failure,
 * credential mismatch, decode error) is a real error and must not be masked
 * as a usable account.
 */
function isWalletNotYetVisible(error: unknown): boolean {
  return (
    error instanceof AttachAccountMismatchError ||
    isSolanaError(error, SOLANA_ERROR__ACCOUNTS__ACCOUNT_NOT_FOUND)
  );
}

export type CreateAccountParams = {
  credential: Credential;
  authorities?: AuthorityKind[];
  walletId?: Uint8Array;
  /** Guardrails for the delegate (session) authority; owner stays `.all()`. */
  permissions?: DelegatePermissions;
  /**
   * Wallet-create confirmation gate. Defaults to confirmed polling before
   * attach reads the new PDA.
   *
   * Pass `false` to skip confirmation and lazy-attach later; until then
   * `account.depositAddress` is undefined.
   *
   * Failure/timeout throws `WalletConfirmationError` with signature + address.
   */
  confirm?: SignatureConfirmationOptions | false;
};

export type CreateAccountResult = {
  account: PasskeyAccount;
  signature: string;
};

export type AttachAccountByAddressParams = {
  walletAddress: Address;
  credential: Credential;
};

export type CreateAccountWithSessionParams = {
  credential: Credential;
  authorities?: AuthorityKind[];
  sessionDurationSlots: bigint;
  walletConfirmation?: SignatureConfirmationOptions;
  /**
   * Session-create confirmation gate. Defaults to confirmed polling before
   * returning `kind: "ok"`; pass `false` to confirm externally.
   */
  sessionConfirmation?: SignatureConfirmationOptions | false;
  /** Optional deterministic 32-byte wallet id. */
  walletId?: Uint8Array;
  /** Guardrails for the delegate (session) authority; owner stays `.all()`. */
  permissions?: DelegatePermissions;
};

export type CreateAccountWithSessionResult =
  | {
      kind: "ok";
      account: PasskeyAccount;
      session: SessionKey;
      walletSignature: string;
      sessionSignature: string;
    }
  | {
      /**
       * Wallet exists; session creation/confirmation failed. Caller can retry
       * via `account.createSession(...)`.
       */
      kind: "session_failed";
      account: PasskeyAccount;
      walletSignature: string;
      sessionError: SessionBootstrapError;
    }
  | {
      /**
       * Wallet confirmation failed on-chain; no account is exposed because the
       * PDA is not expected to exist.
       */
      kind: "wallet_failed";
      walletSignature: string;
      walletAddress: Address;
      walletError: WalletConfirmationError;
    };

export interface PasskeyNamespace {
  createAccount(params: CreateAccountParams): Promise<CreateAccountResult>;
  attachAccount(params: AttachAccountByAddressParams): Promise<PasskeyAccount>;
  createAccountWithSession(
    params: CreateAccountWithSessionParams,
  ): Promise<CreateAccountWithSessionResult>;
}

export function createPasskeyNamespace(
  client: ZeroDevSponsorClient,
  signerCache: Map<string, PasskeySigner>,
  createPasskeySigner?: (credential: Credential) => PasskeySigner,
): PasskeyNamespace {
  const buildSigner = createPasskeySigner ?? createBrowserPasskeySigner;

  const signerLookup = (credentialId: Uint8Array): PasskeySigner | undefined =>
    signerCache.get(hexCredentialId(credentialId));

  /** Throw `CredentialMismatchError` unless the signer matches the credential. */
  function assertSignerMatchesCredential(
    signer: PasskeySigner,
    credential: Credential,
  ): void {
    const key = hexCredentialId(credential.credentialId);
    if (!bytesEqual(signer.credentialId, credential.credentialId)) {
      throw new CredentialMismatchError(key, "credentialId");
    }
    if (signer.rpId !== credential.rpId) {
      throw new CredentialMismatchError(key, "rpId");
    }
    if (!bytesEqual(signer.publicKeyBytes, credential.publicKeyBytes)) {
      throw new CredentialMismatchError(key, "publicKeyBytes");
    }
  }

  /**
   * Read the cached signer for this credential, verifying it matches — the
   * single validated read path, so a cache hit can never silently hand back
   * a signer for a different rpId/publicKey. Does not mutate the cache.
   */
  function getValidatedCachedSigner(
    credential: Credential,
  ): PasskeySigner | undefined {
    const existing = signerCache.get(hexCredentialId(credential.credentialId));
    if (existing) assertSignerMatchesCredential(existing, credential);
    return existing;
  }

  /**
   * Build a signer via the configured factory and verify it matches the
   * credential — catches a mis-wired `createPasskeySigner` (wrong signer for
   * this credential) before any sponsored broadcast. Does NOT touch the cache.
   */
  function buildAndValidateSigner(credential: Credential): PasskeySigner {
    const signer = buildSigner(credential);
    assertSignerMatchesCredential(signer, credential);
    return signer;
  }

  /**
   * Resolve the signer that authorizes added (non-root) authorities at wallet
   * creation; `undefined` for single-authority creation, which is signer-free.
   * Reuses a cached signer when present; otherwise builds a TRANSIENT one —
   * the cache itself commits only after attach succeeds, in `createAccount`.
   */
  function resolveMultiAuthoritySigner(
    authorities: AuthorityKind[],
    credential: Credential,
  ): PasskeySigner | undefined {
    if (authorities.length <= 1) return undefined;
    if (!createPasskeySigner && !browserPasskeySignerAvailable()) {
      // The default browser signer cannot sign here; fail with an actionable
      // error instead of the opaque sign-time throw from inside the builder.
      throw new Error(
        "client.passkey.createAccount: creating a wallet with multiple authorities requires a passkey signature, and WebAuthn is unavailable here — pass `createPasskeySigner` in the client config (e.g. a software signer) when running outside a browser",
      );
    }
    return (
      getValidatedCachedSigner(credential) ?? buildAndValidateSigner(credential)
    );
  }

  /**
   * Fetch the current slot and bundle it with the signing fn — the
   * `rootSignature` that authorizes added authorities at build time.
   * Undefined when creation is single-authority (no signer).
   */
  async function resolveRootSignature(
    signer: PasskeySigner | undefined,
  ): Promise<
    { signingFn: UpstreamSigningFn; currentSlot: bigint } | undefined
  > {
    if (!signer) return undefined;
    const currentSlot = await client.solanaRpc.getSlot().send();
    return { signingFn: passkeySignerToSigningFn(signer), currentSlot };
  }

  /**
   * Return the cached signer or commit one — `prebuilt` (already validated;
   * the instance that signed at build time) when supplied, otherwise built
   * via the factory. Together with `resolveMultiAuthoritySigner` this keeps
   * the factory to at most one invocation per createAccount.
   */
  function cacheSigner(
    credential: Credential,
    prebuilt?: PasskeySigner,
  ): PasskeySigner {
    const existing = getValidatedCachedSigner(credential);
    if (existing) return existing;
    const signer = prebuilt ?? buildAndValidateSigner(credential);
    signerCache.set(hexCredentialId(credential.credentialId), signer);
    return signer;
  }

  async function createAccount(
    params: CreateAccountParams,
  ): Promise<CreateAccountResult> {
    // Both authorities by default. Order is irrelevant to the caller — the
    // builder canonicalizes root selection (a session-based authority cannot
    // be the swig root at creation).
    const authorities = params.authorities ?? ["session", "direct"];
    const walletId =
      params.walletId ?? crypto.getRandomValues(new Uint8Array(32));

    if (walletId.length !== 32) {
      throw new Error(
        `client.passkey.createAccount: walletId must be exactly 32 bytes (got ${walletId.length})`,
      );
    }

    // Fail credential mismatches before broadcasting; cache only after attach.
    getValidatedCachedSigner(params.credential);

    // Validate confirmation options before broadcasting.
    const confirmSettings =
      params.confirm === false
        ? null
        : resolveSignatureConfirmationOptions(params.confirm);

    // Every authority after the first is added via swig's add-authority
    // instruction, which the root passkey must sign at build time.
    const signer = resolveMultiAuthoritySigner(authorities, params.credential);

    const [sponsor, latestBlockhash, rootSignature] = await Promise.all([
      client.getFeePayer(),
      client.solanaRpc.getLatestBlockhash({ commitment: "finalized" }).send(),
      resolveRootSignature(signer),
    ]);

    const { message, walletAddress } = await buildCreateMultiAuthoritySwigTx({
      sponsor,
      latestBlockhash: latestBlockhash.value,
      passkeyPublicKeyBytes: params.credential.publicKeyBytes,
      authorities,
      walletId,
      rootSignature,
      permissions: params.permissions,
    });

    const transaction = compileTransaction(message);
    const { signature } = await sponsorTransaction(
      client.sponsorshipRpc,
      transaction,
    );

    // Confirm before attach reads the newly-created PDA.
    if (confirmSettings !== null) {
      const confirmation = await client.confirm(signature, confirmSettings);
      if (confirmation.kind === "failed" || confirmation.kind === "timeout") {
        throw new WalletConfirmationError(
          walletAddress,
          signature,
          confirmation.kind,
          confirmation.message,
        );
      }
    }

    const wallet = {
      address: walletAddress,
      credentialId: params.credential.credentialId,
      publicKeyBytes: params.credential.publicKeyBytes,
    };
    // If confirmation is skipped, lazy-attach so `fetchSwig` cannot race.
    const account =
      confirmSettings === null
        ? attachAccountLazy({ wallet, client, signerLookup })
        : await attachAccount({ wallet, client, signerLookup });

    // Cache only after account construction succeeds — committing the exact
    // instance that signed the multi-authority create, when there is one.
    cacheSigner(params.credential, signer);

    return { account, signature };
  }

  async function attachAccountByAddress(
    params: AttachAccountByAddressParams,
  ): Promise<PasskeyAccount> {
    // Fail credential mismatches before RPC; cache only after role validation.
    getValidatedCachedSigner(params.credential);
    const swig = await fetchSwig(client.solanaRpc, params.walletAddress);
    const roles = swig.findRolesByAuthorityAddress(
      params.credential.publicKeyBytes,
    );
    if (roles.length === 0) {
      throw new AttachAccountMismatchError(
        params.walletAddress,
        "no role found for supplied credential.publicKeyBytes",
      );
    }
    // On-chain validation passed; commit signer cache.
    cacheSigner(params.credential);
    // Reuse the fetched swig; no second RPC or TOCTOU window.
    return attachAccount({
      wallet: {
        address: params.walletAddress,
        credentialId: params.credential.credentialId,
        publicKeyBytes: params.credential.publicKeyBytes,
      },
      client,
      signerLookup,
      swig,
    });
  }

  /**
   * Recovery policy for a wallet-create confirmation timeout: the tx was
   * broadcast, so try an eager attach first; when the PDA is not visible yet,
   * fall back to a lazy attach so the wallet stays usable and the caller can
   * retry `account.createSession()` once it lands.
   */
  async function recoverFromWalletConfirmationTimeout(
    e: WalletConfirmationError,
    credential: Credential,
  ): Promise<PasskeyAccount> {
    try {
      // Eager: the create tx may already be visible; attach validates the role.
      return await attachAccountByAddress({
        walletAddress: e.walletAddress,
        credential,
      });
    } catch (attachError) {
      // Only "not landed yet" is recoverable; a genuine failure (RPC down,
      // credential mismatch, decode error) propagates instead of being masked
      // as a usable account.
      if (!isWalletNotYetVisible(attachError)) throw attachError;
      // Broadcast but not visible yet. Attach lazily so the PDA read defers
      // to first use; no on-chain role check is lost because this credential
      // is the one the wallet was just created with in this call.
      const account = attachAccountLazy({
        wallet: {
          address: e.walletAddress,
          credentialId: credential.credentialId,
          publicKeyBytes: credential.publicKeyBytes,
        },
        client,
        signerLookup,
      });
      cacheSigner(credential); // primed only after the (lazy) attach, per invariant
      return account;
    }
  }

  async function createAccountWithSession(
    params: CreateAccountWithSessionParams,
  ): Promise<CreateAccountWithSessionResult> {
    // Validate wallet confirmation options before broadcasting.
    const walletConfirmation = resolveSignatureConfirmationOptions(
      params.walletConfirmation,
    );

    // Step 1: create + confirm wallet. Broadcast failures still throw.
    try {
      const { account, signature: walletSignature } = await createAccount({
        credential: params.credential,
        authorities: params.authorities,
        walletId: params.walletId,
        confirm: walletConfirmation,
        permissions: params.permissions,
      });

      // Step 2: create + confirm session; failures keep the account retryable.
      try {
        const { session, signature: sessionSignature } =
          await account.createSession({
            durationSlots: params.sessionDurationSlots,
            confirm: params.sessionConfirmation,
          });
        return {
          kind: "ok",
          account,
          session,
          walletSignature,
          sessionSignature,
        };
      } catch (e) {
        return {
          kind: "session_failed",
          account,
          walletSignature,
          sessionError: new SessionBootstrapError(
            `session bootstrap failed: ${e instanceof Error ? e.message : String(e)}`,
            e,
          ),
        };
      }
    } catch (e) {
      if (e instanceof WalletConfirmationError) {
        // Failed means no usable wallet; timeout may still be attachable.
        if (e.kind === "failed") {
          return {
            kind: "wallet_failed",
            walletSignature: e.signature,
            walletAddress: e.walletAddress,
            walletError: e,
          };
        }
        const account = await recoverFromWalletConfirmationTimeout(
          e,
          params.credential,
        );
        return {
          kind: "session_failed",
          account,
          walletSignature: e.signature,
          sessionError: new SessionBootstrapError(
            `session bootstrap failed: wallet creation confirmation did not complete: ${e.message}`,
            e,
          ),
        };
      }
      throw e;
    }
  }

  return {
    createAccount,
    attachAccount: attachAccountByAddress,
    createAccountWithSession,
  };
}
