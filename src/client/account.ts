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
import { requireLegacySponsorship } from "../sponsorship.js";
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
import type { ZeroDevSponsorClient } from "./index.js";

export type AttachAccountParams = {
  wallet: PasskeyWallet;
  client: ZeroDevSponsorClient;
  /**
   * Internal signer lookup from `client.passkey.*`; callers can still pass
   * `passkeySigner` explicitly.
   */
  signerLookup?: (credentialId: Uint8Array) => PasskeySigner | undefined;
  /** Internal pre-fetched swig; avoids a second RPC/read race. */
  swig?: Swig;
};

/**
 * Authority that approves the swig inner instructions. Passkey signer is
 * optional when the account was attached through `client.passkey.*`.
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
  /** Swig PDA (control account). */
  readonly address: Address;
  /**
   * Inner address where funds live. Undefined until resolved for lazy accounts.
   */
  readonly depositAddress: Address | undefined;
  readonly credentialId: Uint8Array;
  readonly publicKeyBytes: Uint8Array;
  /** Resolve and cache `depositAddress` for lazy accounts. */
  ready(): Promise<{ depositAddress: Address }>;
  /**
   * Convenience SOL transfer from `depositAddress`. For custom batches, call
   * `ready()` to resolve `depositAddress`, then use `send()`.
   */
  transferSol(params: {
    to: Address;
    lamports: bigint;
    signWith: SignWith;
    confirm?: SignatureConfirmationOptions | false;
  }): Promise<AccountSendResult>;
  /**
   * Convenience SPL token transfer. Uses source/destination ATAs and prepends
   * idempotent destination ATA creation. `decimals` must match the mint.
   * `tokenProgram` defaults to the legacy Token program.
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
   * Wrap inner instructions with the swig sign CPI and broadcast through the
   * sponsor client.
   */
  send(params: AccountSendParams): Promise<AccountSendResult>;
  /**
   * Create a session key for `durationSlots`. `passkeySigner` is optional
   * when the account was attached through `client.passkey.*`; `confirm`
   * defaults to confirmed polling.
   */
  createSession(params: {
    durationSlots: bigint;
    passkeySigner?: PasskeySigner;
    confirm?: SignatureConfirmationOptions | false;
  }): Promise<{ session: SessionKey; signature: string }>;
  /** Serialize `session` as JSON bound to this account address. */
  exportSession(session: SessionKey): Promise<string>;
  /** Deserialize a session, throwing on wrong account or expired session. */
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

/** Internal lazy account for `confirm: false`; first use fetches the swig. */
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

  /** Resolve and memoize `depositAddress`; concurrent lazy calls coalesce. */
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

  /** Send using an already-fetched swig and seed the lazy address cache. */
  const sendWithSwig = async (
    { signWith, instructions, confirm }: AccountSendParams,
    currentSwig: Swig,
    feePayer: Address,
  ): Promise<AccountSendResult> => {
    if ("kind" in signWith && signWith.kind === "passkey") {
      requireLegacySponsorship(client.sponsorshipMode, "account.send with a direct passkey");
    }
    // Resolve optional passkey signer before the signing layer.
    const resolvedSignWith: ResolvedSignWith =
      typeof signWith === "object" &&
      "kind" in signWith &&
      signWith.kind === "passkey"
        ? {
            kind: "passkey",
            signer: resolvePasskeySigner(signWith.signer, "account.send"),
          }
        : signWith;

    // Seed lazy `depositAddress` cache from the fetched swig.
    await resolveDepositAddress(currentSwig);

    const sendPayload = await buildAccountSendPayload({
      signWith: resolvedSignWith,
      instructions,
      currentSwig,
      getCurrentSlot: async () => BigInt(await client.solanaRpc.getSlot().send()),
      feePayer,
      wallet,
    });

    // Pin fee payer so the swig CPI and transaction fee payer match.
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
      // One fetch covers deposit-address derivation and role selection.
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
      // One fetch covers deposit-address derivation and role selection.
      const [currentSwig, feePayer] = await Promise.all([
        fetchSwig(client.solanaRpc, walletAddress),
        client.getFeePayer(),
      ]);
      const depositAddress = await resolveDepositAddress(currentSwig);
      const tokenProgramAddress = tokenProgram ?? TOKEN_PROGRAM_ADDRESS;

      // Local PDA derivations; no RPC.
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
      return exportSessionImpl(session, walletAddress, client.chainId);
    },
    importSession(blob) {
      return importSessionImpl(blob, {
        walletAddress,
        solanaRpc: client.solanaRpc,
        chainId: client.chainId,
      });
    },
  };
}
