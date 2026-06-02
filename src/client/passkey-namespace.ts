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

import {
  attachAccount,
  attachAccountLazy,
  type PasskeyAccount,
} from "./account.js";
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
   * real RPC.
   *
   * Pass `false` to skip confirmation AND defer the post-broadcast
   * `fetchSwig`. The returned `account.depositAddress` is `undefined`
   * until the caller invokes `account.ready()`, `account.send()`, or
   * `account.transferSol()` — those are the methods that lazy-attach on
   * first call so a `confirm: false` opt-out never races `fetchSwig` into
   * a 404 against the freshly-broadcast PDA.
   * `account.createSession()`, `account.exportSession()`, and
   * `account.importSession()` do not require `depositAddress` and do not
   * trigger resolution.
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
      /**
       * Wallet broadcast + confirmation succeeded; the session-creation
       * step failed. `account` is the live `PasskeyAccount`, so the
       * caller can retry via `account.createSession(...)`.
       *
       * Also used for confirmation-timeout (`WalletConfirmationError`
       * kind: 'timeout') because the wallet MAY have landed — we just
       * couldn't confirm. `account` is the best-effort attached account.
       */
      kind: "session_failed";
      account: PasskeyAccount;
      walletSignature: string;
      sessionError: SessionBootstrapError;
    }
  | {
      /**
       * Wallet confirmation surfaced a hard failure
       * (`WalletConfirmationError` kind: 'failed', e.g. swig program
       * returned an InstructionError). The PDA almost certainly does
       * NOT exist, so there is no `account` to expose. The caller can
       * inspect `walletError` (which carries `signature` + `walletAddress`)
       * to surface a clean error or retry with a different `walletId`.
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

    // Prime the signer cache (and run the rpId/publicKeyBytes mismatch
    // check) BEFORE any network side-effect so a `CredentialMismatchError`
    // never costs the caller a sponsored swig broadcast that gets dropped
    // on the floor. Doubles as the cache-prime so `account.createSession`
    // (no explicit passkeySigner) resolves via the namespace lookup.
    cacheSigner(params.credential);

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

    const wallet = {
      address: walletAddress,
      credentialId: params.credential.credentialId,
      publicKeyBytes: params.credential.publicKeyBytes,
    };
    // When the caller opted out of confirmation, defer the `fetchSwig`
    // round-trip too — otherwise we'd just race the freshly-broadcast
    // wallet PDA into a 404 here, defeating the opt-out. The shell
    // account lazy-attaches on first send/transferSol/createSession/etc.
    const account =
      confirmSettings === null
        ? attachAccountLazy({ wallet, client, signerLookup })
        : await attachAccount({ wallet, client, signerLookup });
    return { account, signature };
  }

  async function attachAccountByAddress(
    params: AttachAccountByAddressParams,
  ): Promise<PasskeyAccount> {
    // Run the cache mismatch check BEFORE any RPC so a stale credential
    // never costs the caller a `fetchSwig` round-trip — symmetric with
    // `createAccount`, where the check moves before the sponsored broadcast.
    cacheSigner(params.credential);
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
        // `kind: 'timeout'` — wallet MAY have landed; attempt best-effort
        // attach and surface a `session_failed` (caller can keep retrying
        // confirmation / session creation). `kind: 'failed'` — wallet
        // definitely did NOT land (e.g. swig program InstructionError);
        // surface a structured `wallet_failed` with the original error
        // intact. Attaching in this branch would either error out (no
        // PDA) or pin the type to a non-existent account — neither is
        // useful to the caller.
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
    _signerCache: signerCache,
  };
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  return a.every((byte, index) => byte === b[index]);
}
