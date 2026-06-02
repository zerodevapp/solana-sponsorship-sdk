import { type Address, compileTransaction } from "@solana/kit";
import { fetchSwig } from "@swig-wallet/kit";

import { resolveSignatureConfirmationOptions } from "../passkey/confirmation.js";
import {
  AttachAccountMismatchError,
  CredentialMismatchError,
  SessionBootstrapError,
  WalletConfirmationError,
} from "../passkey/errors.js";
import { hexCredentialId } from "../passkey/extract.js";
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

import { attachAccount, type PasskeyAccount } from "./account.js";
// Type-only import — erased at compile time, no runtime cycle.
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
   * Wallet-creation confirmation gate. Defaults to `'confirmed'` polling
   * via `client.confirm` so subsequent on-chain reads (notably the
   * `fetchSwig` inside `attachAccount`) see the freshly-created PDA on
   * real RPC. Pass `false` to skip confirmation entirely — caller must
   * then call `client.confirm(signature)` themselves before any read.
   *
   * On confirmation failure or timeout a `WalletConfirmationError` is
   * thrown carrying the wallet `signature` + intended `walletAddress` so
   * the caller can recover state.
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
   * Optional deterministic walletId (32 bytes). Forwarded to
   * `createAccount`; defaults to a fresh random 32-byte value.
   */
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
      kind: "session_failed";
      account: PasskeyAccount;
      walletSignature: string;
      sessionError: SessionBootstrapError;
    };

export interface PasskeyNamespace {
  createAccount(params: CreateAccountParams): Promise<CreateAccountResult>;
  attachAccount(params: AttachAccountByAddressParams): Promise<PasskeyAccount>;
  createAccountWithSession(
    params: CreateAccountWithSessionParams,
  ): Promise<CreateAccountWithSessionResult>;
  /**
   * Internal — exposed for tests so they can verify the per-credential
   * signer cache is reused across calls.
   */
  readonly _signerCache: Map<string, PasskeySigner>;
}

export function createPasskeyNamespace(
  client: ZeroDevSponsorClient,
  signerCache: Map<string, PasskeySigner>,
): PasskeyNamespace {
  const signerLookup = (credentialId: Uint8Array): PasskeySigner | undefined =>
    signerCache.get(hexCredentialId(credentialId));

  function cacheSigner(credential: Credential): PasskeySigner {
    const key = hexCredentialId(credential.credentialId);
    const existing = signerCache.get(key);
    if (existing) {
      // Defensive integrity check — the cache is keyed by credentialId only,
      // but `rpId` and `publicKeyBytes` are bound into the cached signer.
      // A mismatch on either signals a programming bug or a corrupted
      // session and must fail loudly, not silently reuse the wrong signer.
      if (existing.rpId !== credential.rpId) {
        throw new CredentialMismatchError(key, "rpId");
      }
      if (!bytesEqual(existing.publicKeyBytes, credential.publicKeyBytes)) {
        throw new CredentialMismatchError(key, "publicKeyBytes");
      }
      return existing;
    }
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

    // Validate confirmation options *before* any network side-effect so
    // an invalid `confirm` config never costs the caller a sponsored tx.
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

    // Confirm the wallet broadcast before any on-chain read (notably the
    // `fetchSwig` inside `attachAccount`). On real RPC the sponsor returns
    // the signature as soon as the tx is broadcast, NOT once confirmed —
    // skipping this gate races the swig PDA into 404 territory.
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

    // Prime the signer cache so `account.createSession({durationSlots})`
    // (no explicit passkeySigner) resolves via the namespace lookup.
    cacheSigner(params.credential);

    const account = await attachAccount({
      wallet: {
        address: walletAddress,
        credentialId: params.credential.credentialId,
        publicKeyBytes: params.credential.publicKeyBytes,
      },
      client,
      signerLookup,
    });
    return { account, signature };
  }

  async function attachAccountByAddress(
    params: AttachAccountByAddressParams,
  ): Promise<PasskeyAccount> {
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
    cacheSigner(params.credential);
    // Thread the already-fetched swig through so the inner attachAccount
    // doesn't re-fetch (no wasted RPC round-trip, no TOCTOU window).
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
    // Validate the confirmation config BEFORE broadcast so an invalid
    // walletConfirmation (e.g. maxAttempts < 1) never costs the caller
    // a sponsored swig creation. Threaded directly into `createAccount`
    // so the validation happens exactly once.
    const walletConfirmation = resolveSignatureConfirmationOptions(
      params.walletConfirmation,
    );

    // Step 1: wallet creation + confirmation. `createAccount` performs the
    // confirmation gate internally and throws a `WalletConfirmationError`
    // on confirmation timeout / on-chain failure. We catch that and
    // surface it as a structured `session_failed` so the caller keeps
    // the wallet signature + address and can retry confirmation / session
    // creation later. Other broadcast failures (e.g. sponsor rejection)
    // propagate as throws — there's no wallet state to keep.
    try {
      const { account, signature: walletSignature } = await createAccount({
        credential: params.credential,
        authorities: params.authorities,
        walletId: params.walletId,
        confirm: walletConfirmation,
      });

      // Step 2: session creation. Failures wrap in SessionBootstrapError;
      // the wallet is still good, so the consumer keeps `account` and
      // can retry via `account.createSession(...)`.
      try {
        const { session, signature: sessionSignature } =
          await account.createSession({
            durationSlots: params.sessionDurationSlots,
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
        // Wallet broadcast succeeded; on-chain confirmation timed out OR
        // surfaced a failure. Symmetric with the session-failure branch:
        // attempt to attach the account so the caller has the full
        // PasskeyAccount surface (depositAddress, retry methods, etc.).
        // If attach also fails (PDA not yet visible on the RPC), surface
        // the SessionBootstrapError with the structured details inside —
        // callers can read `sessionError.cause` for the original
        // WalletConfirmationError, which carries `signature` + `walletAddress`.
        let attached: PasskeyAccount | undefined;
        try {
          attached = await attachAccountByAddress({
            walletAddress: e.walletAddress as Address,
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
    _signerCache: signerCache,
  };
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  return a.every((byte, index) => byte === b[index]);
}
