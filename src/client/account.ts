import {
  type Address,
  type IInstruction,
  type KeyPairSigner,
} from "@solana/kit";
import { fetchSwig, getSwigWalletAddress } from "@swig-wallet/kit";
import type { Swig } from "@swig-wallet/lib";

import { createSessionInternal } from "../passkey/session.js";
import type {
  PasskeySigner,
  PasskeyWallet,
  SessionKey,
  SignatureConfirmationOptions,
} from "../passkey/types.js";

import {
  buildAccountSendPayload,
  type ResolvedSignWith,
} from "./account-signing.js";
import {
  exportSession as exportSessionImpl,
  importSession as importSessionImpl,
} from "./session-persist.js";
import { getSwigTransferSolInstruction } from "./swig-instructions.js";
import type { SponsorAndSendResult } from "./sponsor-and-send.js";
// Type-only import — erased at compile time, no runtime cycle.
import type { ZeroDevSponsorClient } from "./index.js";

export type AttachAccountParams = {
  wallet: PasskeyWallet;
  client: ZeroDevSponsorClient;
  /**
   * Internal — supplied by `client.passkey.*` so `account.createSession`
   * can resolve the per-credential `PasskeySigner` from the client's cache
   * when the caller omits `passkeySigner` from `createSession({...})`.
   * External `attachAccount` callers can leave this undefined and pass
   * `passkeySigner` explicitly on every `createSession`.
   */
  signerLookup?: (credentialId: Uint8Array) => PasskeySigner | undefined;
  /**
   * Internal — when `client.passkey.attachAccount` already had to
   * `fetchSwig` (to verify the credential matches an on-chain role),
   * it threads the result here so this layer doesn't re-fetch. Eliminates
   * the redundant RPC round-trip and closes the TOCTOU window between
   * the two reads.
   */
  swig?: Swig;
};

/**
 * Authority that approves the inner instructions on the swig wallet.
 *
 * For `{ kind: "passkey" }` the `signer` is optional — when omitted, the
 * account resolves it from the same per-credential cache that
 * `account.createSession` uses (primed by `client.passkey.createAccount`
 * and `client.passkey.attachAccount`). Pass `signer` explicitly to override
 * the cached entry or when the cache cannot be primed.
 */
export type SignWith =
  | SessionKey
  | { kind: "passkey"; signer?: PasskeySigner }
  | { kind: "ed25519"; signer: KeyPairSigner };

export type AccountSendParams = {
  signWith: SignWith;
  instructions: IInstruction[];
  confirm?: SignatureConfirmationOptions | false;
};

export type AccountSendResult = SponsorAndSendResult;

export interface PasskeyAccount {
  /** The swig PDA (the "wallet" — the control account). */
  readonly address: Address;
  /** The inner address where funds actually live. Use this for "fund me" displays. */
  readonly depositAddress: Address;
  readonly credentialId: Uint8Array;
  readonly publicKeyBytes: Uint8Array;
  /**
   * Send SOL from this account's `depositAddress` to `to`. Wraps the
   * system-program transfer in the swig sign CPI and broadcasts through
   * the sponsor. Single-call convenience for the dominant use case —
   * for multi-instruction sends, build the inner ix with the exported
   * `getSwigTransferSolInstruction({ from: account.depositAddress, ... })`
   * helper and pass it through `account.send({...})` directly.
   */
  transferSol(params: {
    to: Address;
    lamports: bigint;
    signWith: SignWith;
    confirm?: SignatureConfirmationOptions | false;
  }): Promise<AccountSendResult>;
  /**
   * Wrap raw inner instructions with the swig sign CPI for the supplied
   * authority and broadcast through the sponsor. Delegates to
   * `client.sponsorAndSend`, so the cached fee payer and parallel
   * blockhash fetch are reused automatically.
   */
  send(params: AccountSendParams): Promise<AccountSendResult>;
  /**
   * Create a session keypair authorized to act on behalf of this account
   * for `durationSlots` slots. Routes the sponsor fee-payer lookup through
   * `client.getFeePayer()` so the client's cache is honored.
   *
   * `passkeySigner` is optional. When omitted, the account looks up the
   * signer from the `client.passkey` namespace cache via the credential id
   * the account was attached with — primed by `client.passkey.createAccount`
   * and `client.passkey.attachAccount`. If the cache has no entry, an
   * actionable error is thrown asking the caller to pass `passkeySigner`
   * explicitly or attach via `client.passkey.attachAccount`.
   */
  createSession(params: {
    durationSlots: bigint;
    passkeySigner?: PasskeySigner;
  }): Promise<{ session: SessionKey; signature: string }>;
  /**
   * Serialize `session` as a JSON string bound to this account's wallet
   * address. Caller no longer has to pass walletAddress explicitly; the
   * binding is implicit in "whose session is this".
   */
  exportSession(session: SessionKey): Promise<string>;
  /**
   * Deserialize a session previously exported via `exportSession`. Throws
   * `WrongAccountError` when the blob's walletAddress doesn't match this
   * account, and `SessionExpiredError` when the session is past its expiry.
   */
  importSession(blob: string): Promise<SessionKey>;
}

export async function attachAccount(
  params: AttachAccountParams,
): Promise<PasskeyAccount> {
  const { client, wallet, signerLookup } = params;
  const swig =
    params.swig ?? (await fetchSwig(client.solanaRpc, wallet.address));
  const depositAddress = await getSwigWalletAddress(swig);
  const walletAddress = wallet.address;

  const resolvePasskeySigner = (
    explicit: PasskeySigner | undefined,
    callerLabel: string,
  ): PasskeySigner => {
    if (explicit) return explicit;
    const cached = signerLookup?.(wallet.credentialId);
    if (cached) return cached;
    throw new Error(
      `${callerLabel}: passkeySigner not found in cache — pass it explicitly or attach via client.passkey.attachAccount`,
    );
  };

  const send = async ({
    signWith,
    instructions,
    confirm,
  }: AccountSendParams): Promise<AccountSendResult> => {
    // Resolve passkey signer at the public boundary so the inner
    // signing layer keeps its `signer: PasskeySigner` invariant.
    const resolvedSignWith: ResolvedSignWith =
      typeof signWith === "object" &&
      "kind" in signWith &&
      signWith.kind === "passkey"
        ? {
            kind: "passkey",
            signer: resolvePasskeySigner(signWith.signer, "account.send"),
          }
        : signWith;

    const [currentSwig, feePayer] = await Promise.all([
      fetchSwig(client.solanaRpc, walletAddress),
      client.getFeePayer(),
    ]);
    const sendPayload = await buildAccountSendPayload({
      signWith: resolvedSignWith,
      instructions,
      currentSwig,
      getCurrentSlot: async () => BigInt(await client.solanaRpc.getSlot().send()),
      feePayer,
      wallet,
    });

    // Pin `feePayer` so `sponsorAndSend` doesn't double-fetch the cached
    // value and the swig CPI's embedded payer stays in lockstep with the
    // transaction's actual fee payer (the swig program checks this).
    return client.sponsorAndSend({
      instructions: sendPayload.instructions,
      signers: sendPayload.signers,
      feePayer,
      confirm,
    });
  };

  return {
    address: walletAddress,
    depositAddress,
    credentialId: wallet.credentialId,
    publicKeyBytes: wallet.publicKeyBytes,
    send,
    transferSol({ to, lamports, signWith, confirm }) {
      return send({
        signWith,
        instructions: [
          getSwigTransferSolInstruction({ from: depositAddress, to, lamports }),
        ],
        confirm,
      });
    },
    createSession({ durationSlots, passkeySigner }) {
      return createSessionInternal({
        wallet: walletAddress,
        passkeySigner: resolvePasskeySigner(passkeySigner, "account.createSession"),
        durationSlots,
        client,
      });
    },
    exportSession(session) {
      return exportSessionImpl(session, walletAddress);
    },
    importSession(blob) {
      return importSessionImpl(blob, {
        walletAddress,
        solanaRpc: client.solanaRpc,
      });
    },
  };
}
