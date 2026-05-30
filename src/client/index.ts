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
  SignatureConfirmationOptions,
  SignatureConfirmationResult,
} from "../passkey/types.js";

import {
  ChainId,
  type Network,
  sponsorshipEndpointFor,
} from "./chain.js";
import {
  sponsorAndSend as sponsorAndSendImpl,
  type SponsorAndSendParams,
  type SponsorAndSendResult,
} from "./sponsor-and-send.js";

const DEFAULT_SOLANA_RPC_URL: Partial<Record<Network, string>> = {
  devnet: "https://api.devnet.solana.com",
};

const NETWORK_BY_CHAIN_ID: Partial<Record<ChainId, Network>> = {
  [ChainId.SolanaMainnet]: "mainnet",
  [ChainId.SolanaDevnet]: "devnet",
};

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
}

export function createZeroDevSponsorClient(
  config: ZeroDevSponsorClientConfig,
): ZeroDevSponsorClient {
  const chainId =
    config.chainId !== undefined
      ? config.chainId
      : networkChainId(config.network);
  const endpoint = sponsorshipEndpointFor({
    projectId: config.projectId,
    chainId,
  });
  const sponsorshipRpc = createSponsorshipRpc({ endpoint });

  const solanaRpcUrl =
    config.solanaRpcUrl ??
    defaultSolanaRpcUrl(config.network ?? NETWORK_BY_CHAIN_ID[chainId]);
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

  return {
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
}

function networkChainId(network: Network): ChainId {
  return network === "mainnet" ? ChainId.SolanaMainnet : ChainId.SolanaDevnet;
}

function defaultSolanaRpcUrl(network: Network | undefined): string {
  if (network && DEFAULT_SOLANA_RPC_URL[network]) {
    return DEFAULT_SOLANA_RPC_URL[network] as string;
  }
  throw new Error(
    "createZeroDevSponsorClient: solanaRpcUrl is required (no public default for this network)",
  );
}

export { ChainId, sponsorshipEndpointFor } from "./chain.js";
export type { Network } from "./chain.js";
export type {
  SponsorAndSendParams,
  SponsorAndSendResult,
} from "./sponsor-and-send.js";
export {
  getSwigTransferSolInstruction,
  type SwigTransferSolParams,
} from "./swig-instructions.js";
export {
  exportSession,
  importSession,
  type ExportedSession,
  type ImportSessionOptions,
} from "./session-persist.js";
export {
  attachAccount,
  type PasskeyAccount,
  type AttachAccountParams,
  type AccountSendParams,
  type AccountSendResult,
} from "./account.js";
