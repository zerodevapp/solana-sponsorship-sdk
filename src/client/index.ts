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
  type Credential,
  type PasskeyNamespace,
} from "./passkey-namespace.js";
import {
  sponsorAndSend as sponsorAndSendImpl,
  type SponsorAndSendParams,
  type SponsorAndSendResult,
} from "./sponsor-and-send.js";

const DEFAULT_FEE_PAYER_TTL_MS = 5 * 60_000;

export type ZeroDevSponsorClientCacheConfig = {
  /** Fee payer cache TTL. Default 5 minutes. Set 0 to disable. */
  feePayerTtlMs?: number;
};

export type ZeroDevSponsorClientConfig = {
  projectId: string;
  solanaRpcUrl?: string;
  /**
   * Sponsor RPC override. String is used as-is; function receives the resolved
   * `projectId` and `chainId` once during client construction.
   */
  sponsorshipRpcUrl?: string | ((projectId: string, chainId: ChainId) => string);
  cache?: ZeroDevSponsorClientCacheConfig;
  /**
   * Passkey signer factory. Defaults to the browser WebAuthn signer
   * (`createBrowserPasskeySigner`). Override to supply signers outside a
   * browser — tests, server-side — e.g. a software signer. The returned
   * signer must match the credential's `publicKeyBytes`/`rpId` (mismatches
   * throw `CredentialMismatchError` before any sponsored broadcast).
   * Invoked at most once per createAccount; the result is cached per
   * credential and reused (later calls with a cold cache invoke it again).
   */
  createPasskeySigner?: (credential: Credential) => PasskeySigner;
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
  /** Returns the sponsor fee payer, cached while fresh. */
  getFeePayer(): Promise<Address>;
  /** Clears the cached fee payer. */
  invalidateFeePayer(): void;
  /**
   * Passkey account namespace with a per-client signer cache.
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

  // Build in two steps because the passkey namespace closes over the client.
  const client = baseClient as ZeroDevSponsorClient;
  const signerCache = new Map<string, PasskeySigner>();
  (client as { passkey: PasskeyNamespace }).passkey = createPasskeyNamespace(
    client,
    signerCache,
    config.createPasskeySigner,
  );
  return client;
}

export { ChainId, sponsorshipEndpointFor } from "./chain.js";
export type { Network } from "./chain.js";
export {
  buildAssociatedTokenAccountInstructions,
  type BuildAssociatedTokenAccountInstructionsParams,
  type AssociatedTokenAccountPreparationResult,
} from "./associated-token-preparation.js";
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
export type { Credential } from "./passkey-namespace.js";
