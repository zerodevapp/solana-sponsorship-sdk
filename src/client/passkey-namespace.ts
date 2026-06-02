import { type Address, compileTransaction } from "@solana/kit";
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
import { createBrowserPasskeySigner } from "../passkey/signer.js";
import type {
  PasskeySigner,
  SessionKey,
  SignatureConfirmationOptions,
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

export type CreateAccountParams = {
  credential: Credential;
  authorities?: AuthorityKind[];
  walletId?: Uint8Array;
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

/**
 * Internal test seam for the per-credential signer cache. Public entrypoints
 * do not export this symbol.
 */
export const INTERNAL_SIGNER_CACHE = Symbol("zerodev/passkey/signerCache");

export interface PasskeyNamespace {
  createAccount(params: CreateAccountParams): Promise<CreateAccountResult>;
  attachAccount(params: AttachAccountByAddressParams): Promise<PasskeyAccount>;
  createAccountWithSession(
    params: CreateAccountWithSessionParams,
  ): Promise<CreateAccountWithSessionResult>;
  /** Internal signer cache, reachable only by importing the test seam symbol. */
  readonly [INTERNAL_SIGNER_CACHE]: Map<string, PasskeySigner>;
}

export function createPasskeyNamespace(
  client: ZeroDevSponsorClient,
  signerCache: Map<string, PasskeySigner>,
): PasskeyNamespace {
  const signerLookup = (credentialId: Uint8Array): PasskeySigner | undefined =>
    signerCache.get(hexCredentialId(credentialId));

  /** Check cached credential consistency without mutating the cache. */
  function validateSignerCache(credential: Credential): void {
    const key = hexCredentialId(credential.credentialId);
    const existing = signerCache.get(key);
    if (!existing) return;
    if (existing.rpId !== credential.rpId) {
      throw new CredentialMismatchError(key, "rpId");
    }
    if (!bytesEqual(existing.publicKeyBytes, credential.publicKeyBytes)) {
      throw new CredentialMismatchError(key, "publicKeyBytes");
    }
  }

  /** Return the cached signer or create and cache one after validation. */
  function cacheSigner(credential: Credential): PasskeySigner {
    validateSignerCache(credential);
    const key = hexCredentialId(credential.credentialId);
    const existing = signerCache.get(key);
    if (existing) return existing;
    const signer = createBrowserPasskeySigner(credential);
    signerCache.set(key, signer);
    return signer;
  }

  async function createAccount(
    params: CreateAccountParams,
  ): Promise<CreateAccountResult> {
    const authorities = params.authorities ?? ["session", "direct"];
    const walletId =
      params.walletId ?? crypto.getRandomValues(new Uint8Array(32));

    if (walletId.length !== 32) {
      throw new Error(
        `client.passkey.createAccount: walletId must be exactly 32 bytes (got ${walletId.length})`,
      );
    }

    // Fail credential mismatches before broadcasting; cache only after attach.
    validateSignerCache(params.credential);

    // Validate confirmation options before broadcasting.
    const confirmSettings =
      params.confirm === false
        ? null
        : resolveSignatureConfirmationOptions(params.confirm);

    const [sponsor, latestBlockhash] = await Promise.all([
      client.getFeePayer(),
      client.solanaRpc.getLatestBlockhash({ commitment: "finalized" }).send(),
    ]);

    const { message, walletAddress } = await buildCreateMultiAuthoritySwigTx({
      sponsor,
      latestBlockhash: latestBlockhash.value,
      passkeyPublicKeyBytes: params.credential.publicKeyBytes,
      authorities,
      walletId,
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

    // Cache only after account construction succeeds.
    cacheSigner(params.credential);

    return { account, signature };
  }

  async function attachAccountByAddress(
    params: AttachAccountByAddressParams,
  ): Promise<PasskeyAccount> {
    // Fail credential mismatches before RPC; cache only after role validation.
    validateSignerCache(params.credential);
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
        let attached: PasskeyAccount | undefined;
        try {
          attached = await attachAccountByAddress({
            walletAddress: e.walletAddress,
            credential: params.credential,
          });
        } catch {
          attached = undefined;
        }
        if (!attached) {
          throw new SessionBootstrapError(
            `session bootstrap failed: wallet creation confirmation did not complete: ${e.message}`,
            e,
          );
        }
        return {
          kind: "session_failed",
          account: attached,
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
    [INTERNAL_SIGNER_CACHE]: signerCache,
  };
}
