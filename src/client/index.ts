import {
  type Address,
  createSolanaRpc,
  type Rpc,
  type SolanaRpcApi,
} from "@solana/kit";

import { createSponsorshipRpc, type SponsorshipRpc } from "../sponsorship.js";
import {
  resolveSignatureConfirmationOptions,
  waitForSignatureConfirmation,
} from "../passkey/confirmation.js";
import type {
  PasskeySigner,
  SignatureConfirmationOptions,
  SignatureConfirmationResult,
} from "../passkey/types.js";

import {
  ChainId,
  chainIdForNetwork,
  defaultSolanaRpcUrlForNetwork,
  type Network,
  networkForChainId,
  sponsorshipEndpointFor,
} from "./chain.js";
import {
  createPasskeyNamespace,
  type PasskeyNamespace,
} from "./passkey-namespace.js";
import {
  sponsorAndSend as sponsorAndSendImpl,
  type SponsorAndSendParams,
  type SponsorAndSendResult,
} from "./sponsor-and-send.js";

const DEFAULT_FEE_PAYER_TTL_MS = 5 * 60_000;

export type ZeroDevSponsorClientCacheConfig = {
  /**
   * Fee payer cache TTL. Default 5 minutes. Set to 0 to disable.
   */
  feePayerTtlMs?: number;
};

export type ZeroDevSponsorClientConfig = {
  projectId: string;
  solanaRpcUrl?: string;
  /**
   * Optional. Overrides the default
   * https://rpc.zerodev.app/api/v3/svm/<projectId>/chain/<chainId> endpoint.
   *
   * Accepts either:
   * - a static `string` — used as-is for every request (typical for local
   *   sponsor binaries or a fixed staging deployment), or
   * - a callable `(projectId, chainId) => string` — invoked once at client
   *   construction with the resolved `projectId` / `chainId`. Use for
   *   per-chain or per-environment templating without hard-coding URL
   *   fragments at the call site.
   *
   * @example
   * ```ts
   * // Per-chain templating: route mainnet to a paid sponsor, devnet to
   * // a free one — both keyed off the same projectId.
   * createZeroDevSponsorClient({
   *   projectId: "abc",
   *   network: "mainnet",
   *   sponsorshipRpcUrl: (projectId, chainId) =>
   *     chainId === ChainId.SolanaMainnet
   *       ? `https://prod-sponsor.example.com/${projectId}/${chainId}`
   *       : `https://staging-sponsor.example.com/${projectId}/${chainId}`,
   * });
   * ```
   */
  sponsorshipRpcUrl?: string | ((projectId: string, chainId: ChainId) => string);
  cache?: ZeroDevSponsorClientCacheConfig;
} & (
  | { network: Network; chainId?: never }
  | { network?: never; chainId: ChainId }
);

export interface ZeroDevSponsorClient {
  readonly projectId: string;
  readonly chainId: ChainId;
  readonly sponsorshipRpc: SponsorshipRpc;
  readonly solanaRpc: Rpc<SolanaRpcApi>;
  confirm(
    signature: string,
    options?: SignatureConfirmationOptions,
  ): Promise<SignatureConfirmationResult>;
  sponsorAndSend(params: SponsorAndSendParams): Promise<SponsorAndSendResult>;
  /**
   * Returns the sponsor's fee payer address, served from cache when fresh.
   */
  getFeePayer(): Promise<Address>;
  /**
   * Clears the cached fee payer so the next call refetches from the sponsor.
   */
  invalidateFeePayer(): void;
  /**
   * Passkey account namespace — create/attach accounts and bootstrap
   * sessions for WebAuthn-backed swig wallets. Owns a per-client
   * `PasskeySigner` cache keyed by `credentialId` so
   * `account.createSession({durationSlots})` resolves the signer
   * without the caller threading it through.
   */
  readonly passkey: PasskeyNamespace;
}

export function createZeroDevSponsorClient(
  config: ZeroDevSponsorClientConfig,
): ZeroDevSponsorClient {
  const chainId =
    config.chainId !== undefined
      ? config.chainId
      : chainIdForNetwork(config.network);
  const endpoint =
    typeof config.sponsorshipRpcUrl === "function"
      ? config.sponsorshipRpcUrl(config.projectId, chainId)
      : (config.sponsorshipRpcUrl ??
        sponsorshipEndpointFor({
          projectId: config.projectId,
          chainId,
        }));
  const sponsorshipRpc = createSponsorshipRpc({ endpoint });

  const network = config.network ?? networkForChainId(chainId);
  const solanaRpcUrl =
    config.solanaRpcUrl ?? (network ? defaultSolanaRpcUrlForNetwork(network) : null);
  if (!solanaRpcUrl) {
    throw new Error(
      "createZeroDevSponsorClient: solanaRpcUrl is required (no public default for this network)",
    );
  }
  const solanaRpc = createSolanaRpc(solanaRpcUrl);

  const feePayerTtlMs =
    config.cache?.feePayerTtlMs ?? DEFAULT_FEE_PAYER_TTL_MS;
  let feePayerCache: { value: Address; fetchedAt: number } | null = null;

  const getFeePayer = async (): Promise<Address> => {
    const now = Date.now();
    if (
      feePayerTtlMs > 0 &&
      feePayerCache &&
      now - feePayerCache.fetchedAt < feePayerTtlMs
    ) {
      return feePayerCache.value;
    }
    const value = await sponsorshipRpc.getFeePayer().send();
    feePayerCache = { value, fetchedAt: now };
    return value;
  };

  const invalidateFeePayer = () => {
    feePayerCache = null;
  };

  const baseClient: Omit<ZeroDevSponsorClient, "passkey"> = {
    projectId: config.projectId,
    chainId,
    sponsorshipRpc,
    solanaRpc,
    confirm(signature, options) {
      return waitForSignatureConfirmation(
        solanaRpc,
        signature,
        resolveSignatureConfirmationOptions(options),
      );
    },
    sponsorAndSend(params) {
      return sponsorAndSendImpl(
        { sponsorshipRpc, solanaRpc, getFeePayer },
        params,
      );
    },
    getFeePayer,
    invalidateFeePayer,
  };

  // The namespace closes over the client so its methods can call
  // `client.confirm`, `client.getFeePayer`, etc. Build the full client
  // by mutation here — the type system sees `passkey` as required, but
  // construction happens in two steps because the namespace needs the
  // client reference at build time.
  const client = baseClient as ZeroDevSponsorClient;
  const signerCache = new Map<string, PasskeySigner>();
  (client as { passkey: PasskeyNamespace }).passkey = createPasskeyNamespace(
    client,
    signerCache,
  );
  return client;
}

export { ChainId, sponsorshipEndpointFor } from "./chain.js";
export type { Network } from "./chain.js";
export type {
  SponsorAndSendParams,
  SponsorAndSendResult,
} from "./sponsor-and-send.js";
export {
  getSwigCreateAssociatedTokenIdempotentInstruction,
  getSwigTransferSolInstruction,
  getSwigTransferTokenInstruction,
  type SwigCreateAssociatedTokenIdempotentParams,
  type SwigTransferSolParams,
  type SwigTransferTokenParams,
} from "./swig-instructions.js";
export type {
  ExportedSession,
  ImportSessionOptions,
} from "./session-persist.js";
export type {
  PasskeyAccount,
  AccountSendParams,
  AccountSendResult,
  SignWith,
} from "./account.js";
