import { type Address, compileTransaction } from "@solana/kit";
import { fetchSwig } from "@swig-wallet/kit";

import { AttachAccountMismatchError, SessionBootstrapError } from "../passkey/errors.js";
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

    const [sponsor, latestBlockhash] = await Promise.all([
      client.getFeePayer(),
      client.solanaRpc.getLatestBlockhash().send(),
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
    return attachAccount({
      wallet: {
        address: params.walletAddress,
        credentialId: params.credential.credentialId,
        publicKeyBytes: params.credential.publicKeyBytes,
      },
      client,
      signerLookup,
    });
  }

  async function createAccountWithSession(
    params: CreateAccountWithSessionParams,
  ): Promise<CreateAccountWithSessionResult> {
    // Step 1: wallet creation. Failures here propagate as throws — no
    // partial result, no session attempted.
    const { account, signature: walletSignature } = await createAccount({
      credential: params.credential,
      authorities: params.authorities,
    });

    // Step 2: confirm the wallet broadcast before attempting the session.
    const confirmation = await client.confirm(
      walletSignature,
      params.walletConfirmation,
    );
    if (confirmation.kind === "failed") {
      throw new Error(confirmation.message);
    }
    if (confirmation.kind === "timeout") {
      return {
        kind: "session_failed",
        account,
        walletSignature,
        sessionError: new SessionBootstrapError(
          `session bootstrap failed: wallet creation confirmation did not complete: ${confirmation.message}`,
          confirmation,
        ),
      };
    }

    // Step 3: session creation. Failures wrap in SessionBootstrapError; the
    // wallet is still good, so the consumer keeps `account` and can retry
    // via `account.createSession(...)`.
    try {
      const { session, signature: sessionSignature } = await account.createSession({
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
  }

  return {
    createAccount,
    attachAccount: attachAccountByAddress,
    createAccountWithSession,
    _signerCache: signerCache,
  };
}
