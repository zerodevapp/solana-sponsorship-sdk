import {
  type Address,
  type IInstruction,
  type KeyPairSigner,
} from "@solana/kit";
import { fetchSwig, getSwigWalletAddress } from "@swig-wallet/kit";
import type { Swig } from "@swig-wallet/lib";

import {
  findAssociatedTokenPda,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token";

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
import {
  getSwigCreateAssociatedTokenIdempotentInstruction,
  getSwigTransferSolInstruction,
  getSwigTransferTokenInstruction,
} from "./swig-instructions.js";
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
  /**
   * The inner address where funds actually live. Use this for "fund me"
   * displays. May be `undefined` until the first method call resolves it.
   *
   * @see CreateAccountParams.confirm for the lazy-attach contract.
   */
  readonly depositAddress: Address | undefined;
  readonly credentialId: Uint8Array;
  readonly publicKeyBytes: Uint8Array;
  /**
   * Resolve and return `depositAddress`, triggering a single `fetchSwig`
   * when it isn't already cached.
   *
   * @see CreateAccountParams.confirm for the lazy-attach contract.
   */
  ready(): Promise<{ depositAddress: Address }>;
  /**
   * Send SOL from this account's `depositAddress` to `to`. Wraps the
   * system-program transfer in the swig sign CPI and broadcasts through
   * the sponsor. Single-call convenience for the dominant use case.
   *
   * Multi-instruction sends: call `await account.ready()` first to resolve
   * `depositAddress`, then `getSwigTransferSolInstruction({ from:
   * depositAddress, ... })`. Example:
   *
   * ```ts
   * const { depositAddress } = await account.ready();
   * await account.send({
   *   signWith: session,
   *   instructions: [
   *     getSwigTransferSolInstruction({ from: depositAddress, to, lamports }),
   *     someOtherInnerIx,
   *   ],
   * });
   * ```
   */
  transferSol(params: {
    to: Address;
    lamports: bigint;
    signWith: SignWith;
    confirm?: SignatureConfirmationOptions | false;
  }): Promise<AccountSendResult>;
  /**
   * Send SPL tokens from this account's `depositAddress` to `to`. Wraps a
   * `TransferChecked` (Token program) in the swig sign CPI and broadcasts
   * through the sponsor. The source token account is the ATA for
   * `(mint, depositAddress)`; the destination is the ATA for `(mint, to)`.
   * A `CreateAssociatedTokenIdempotent` is prepended so the destination
   * ATA is initialized on-demand (no-op when it already exists).
   *
   * `decimals` is required and must match the mint — the Token program's
   * `TransferChecked` instruction enforces this at runtime to guard
   * against decimal mis-encoding at the boundary. Callers typically know
   * their token's decimals up front; fetching the mint here would add an
   * unnecessary RPC round-trip.
   *
   * @param tokenProgram - Defaults to the legacy Token program. Pass
   *   `TOKEN_2022_PROGRAM_ADDRESS` (from `@solana-program/token-2022`)
   *   for Token-2022 mints.
   */
  transferToken(params: {
    mint: Address;
    to: Address;
    amount: bigint;
    decimals: number;
    signWith: SignWith;
    confirm?: SignatureConfirmationOptions | false;
    tokenProgram?: Address;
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
   * for `durationSlots` slots. `passkeySigner` is optional — the account
   * resolves it from the same per-credential cache that `client.passkey.*`
   * primes. `confirm` defaults to `'confirmed'`; pass `false` to skip the
   * confirmation poll. Throws `SessionConfirmationError` on failure /
   * timeout.
   *
   * @see CreateAccountParams.confirm for the lazy-attach contract that
   *   governs this method's interaction with `confirm: false` creation
   *   flows (this method does NOT trigger lazy resolution).
   */
  createSession(params: {
    durationSlots: bigint;
    passkeySigner?: PasskeySigner;
    confirm?: SignatureConfirmationOptions | false;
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
  const { client, wallet } = params;
  const swig =
    params.swig ?? (await fetchSwig(client.solanaRpc, wallet.address));
  const depositAddress = await getSwigWalletAddress(swig);
  return buildPasskeyAccount({
    ...params,
    initialDepositAddress: depositAddress,
  });
}

/**
 * Internal — build a `PasskeyAccount` whose `fetchSwig` is deferred until
 * the first method invocation. Used by `client.passkey.createAccount` when
 * the caller opts out of confirmation via `confirm: false` so the
 * just-broadcast wallet PDA isn't raced into a 404.
 *
 * The lazy resolution is memoized — only the first method call pays the
 * `fetchSwig` round-trip; subsequent calls reuse the resolved
 * `depositAddress`.
 */
export function attachAccountLazy(
  params: AttachAccountParams,
): PasskeyAccount {
  return buildPasskeyAccount({ ...params, initialDepositAddress: undefined });
}

type BuildPasskeyAccountParams = AttachAccountParams & {
  initialDepositAddress: Address | undefined;
};

function buildPasskeyAccount(params: BuildPasskeyAccountParams): PasskeyAccount {
  const { client, wallet, signerLookup, initialDepositAddress } = params;
  const walletAddress = wallet.address;

  let resolvedDepositAddress: Address | undefined = initialDepositAddress;
  let pendingResolution: Promise<Address> | null = null;

  /**
   * Resolve `depositAddress`, populating the lazy cache on first call.
   *
   * When `swig` is supplied, derive from it and skip the `fetchSwig`
   * round-trip — used by `send()` to seed the cache as a side-effect of
   * its own already-fresh `fetchSwig`, so a lazy `transferSol` doesn't
   * pay two RPC round-trips.
   *
   * Concurrent calls during the no-swig path are coalesced via
   * `pendingResolution` so `Promise.all([account.ready(), account.ready()])`
   * issues exactly one `fetchSwig`.
   */
  const resolveDepositAddress = async (swig?: Swig): Promise<Address> => {
    if (resolvedDepositAddress !== undefined) return resolvedDepositAddress;
    if (swig) {
      const addr = await getSwigWalletAddress(swig);
      resolvedDepositAddress = addr;
      return addr;
    }
    if (pendingResolution) return pendingResolution;
    pendingResolution = (async () => {
      const fetched = await fetchSwig(client.solanaRpc, walletAddress);
      const addr = await getSwigWalletAddress(fetched);
      resolvedDepositAddress = addr;
      return addr;
    })();
    try {
      return await pendingResolution;
    } finally {
      pendingResolution = null;
    }
  };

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

  /**
   * Internal — takes a pre-fetched `Swig` so callers that already had to
   * fetch (notably `transferSol`, which needs `depositAddress` to build
   * the inner ix) don't issue a second `fetchSwig` round-trip. Also seeds
   * the lazy `depositAddress` cache off the supplied swig.
   */
  const sendWithSwig = async (
    { signWith, instructions, confirm }: AccountSendParams,
    currentSwig: Swig,
    feePayer: Address,
  ): Promise<AccountSendResult> => {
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

    // Seed the lazy `depositAddress` cache off the swig the caller
    // already fetched. No-op when the cache is already populated.
    await resolveDepositAddress(currentSwig);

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

  const send = async (params: AccountSendParams): Promise<AccountSendResult> => {
    const [currentSwig, feePayer] = await Promise.all([
      fetchSwig(client.solanaRpc, walletAddress),
      client.getFeePayer(),
    ]);
    return sendWithSwig(params, currentSwig, feePayer);
  };

  return {
    address: walletAddress,
    get depositAddress() {
      return resolvedDepositAddress;
    },
    credentialId: wallet.credentialId,
    publicKeyBytes: wallet.publicKeyBytes,
    async ready() {
      const depositAddress = await resolveDepositAddress();
      return { depositAddress };
    },
    send,
    async transferSol({ to, lamports, signWith, confirm }) {
      // Fetch swig + fee payer once and thread both through `sendWithSwig`.
      // Without this, a lazy `transferSol` (post `confirm:false`) would
      // pay two `fetchSwig` round-trips: one to derive `from`, one inside
      // `send` for role selection.
      const [currentSwig, feePayer] = await Promise.all([
        fetchSwig(client.solanaRpc, walletAddress),
        client.getFeePayer(),
      ]);
      const from = await resolveDepositAddress(currentSwig);
      return sendWithSwig(
        {
          signWith,
          instructions: [
            getSwigTransferSolInstruction({ from, to, lamports }),
          ],
          confirm,
        },
        currentSwig,
        feePayer,
      );
    },
    async transferToken({
      mint,
      to,
      amount,
      decimals,
      signWith,
      confirm,
      tokenProgram,
    }) {
      // Fetch swig + fee payer once (same pattern as `transferSol`) so a
      // lazy `transferToken` doesn't pay two `fetchSwig` round-trips when
      // the deposit-address cache is cold.
      const [currentSwig, feePayer] = await Promise.all([
        fetchSwig(client.solanaRpc, walletAddress),
        client.getFeePayer(),
      ]);
      const depositAddress = await resolveDepositAddress(currentSwig);
      const tokenProgramAddress = tokenProgram ?? TOKEN_PROGRAM_ADDRESS;

      // Derive both ATAs in parallel — pure local crypto, no RPC.
      const [[sourceAta], [destinationAta]] = await Promise.all([
        findAssociatedTokenPda({
          mint,
          owner: depositAddress,
          tokenProgram: tokenProgramAddress,
        }),
        findAssociatedTokenPda({
          mint,
          owner: to,
          tokenProgram: tokenProgramAddress,
        }),
      ]);

      return sendWithSwig(
        {
          signWith,
          instructions: [
            getSwigCreateAssociatedTokenIdempotentInstruction({
              payer: feePayer,
              ata: destinationAta,
              owner: to,
              mint,
              tokenProgram,
            }),
            getSwigTransferTokenInstruction({
              source: sourceAta,
              destination: destinationAta,
              mint,
              authority: depositAddress,
              amount,
              decimals,
              tokenProgram,
            }),
          ],
          confirm,
        },
        currentSwig,
        feePayer,
      );
    },
    createSession({ durationSlots, passkeySigner, confirm }) {
      return createSessionInternal({
        wallet: walletAddress,
        passkeySigner: resolvePasskeySigner(passkeySigner, "account.createSession"),
        durationSlots,
        client,
        confirm,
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
