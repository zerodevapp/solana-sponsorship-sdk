import type { SponsorshipMode } from "../sponsorship.js";

export const ChainId = {
  SolanaMainnet: 9034109930,
  SolanaDevnet: 9034109931,
} as const;

export type ChainId = (typeof ChainId)[keyof typeof ChainId];

export type Network = "mainnet" | "devnet";

/**
 * Single source of truth for network metadata: chain id + optional default
 * Solana RPC URL. Add new networks here; helpers below stay correct.
 */
export const NETWORKS = {
  mainnet: {
    chainId: ChainId.SolanaMainnet,
    defaultSolanaRpcUrl: null,
  },
  devnet: {
    chainId: ChainId.SolanaDevnet,
    defaultSolanaRpcUrl: "https://api.devnet.solana.com",
  },
} as const satisfies Record<
  Network,
  { chainId: ChainId; defaultSolanaRpcUrl: string | null }
>;

export function chainIdForNetwork(network: Network): ChainId {
  return NETWORKS[network].chainId;
}

export function networkForChainId(chainId: ChainId): Network | null {
  for (const network of Object.keys(NETWORKS) as Network[]) {
    if (NETWORKS[network].chainId === chainId) return network;
  }
  return null;
}

export function defaultSolanaRpcUrlForNetwork(
  network: Network,
): string | null {
  return NETWORKS[network].defaultSolanaRpcUrl;
}

export type SponsorshipEndpointParams = { mode?: SponsorshipMode } & (
  | { projectId: string; chainId: ChainId; network?: never }
  | { projectId: string; network: Network; chainId?: never }
);

export function sponsorshipEndpointFor(
  params: SponsorshipEndpointParams,
): string {
  if (!params.projectId) {
    throw new Error("sponsorshipEndpointFor: projectId is required");
  }
  const chainId =
    params.chainId !== undefined
      ? params.chainId
      : chainIdForNetwork(params.network);
  const cohort = params.mode === "sign-only" ? "/fee-only" : "";
  return `https://rpc.zerodev.app/api/v3/svm/${params.projectId}/chain/${chainId}${cohort}`;
}
