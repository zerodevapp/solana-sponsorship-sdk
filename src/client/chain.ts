export const ChainId = {
  SolanaMainnet: 9034109930,
  SolanaDevnet: 9034109931,
} as const;

export type ChainId = (typeof ChainId)[keyof typeof ChainId];

export type Network = "mainnet" | "devnet";

const CHAIN_ID_BY_NETWORK: Record<Network, ChainId> = {
  mainnet: ChainId.SolanaMainnet,
  devnet: ChainId.SolanaDevnet,
};

export type SponsorshipEndpointParams =
  | { projectId: string; chainId: ChainId; network?: never }
  | { projectId: string; network: Network; chainId?: never };

export function sponsorshipEndpointFor(
  params: SponsorshipEndpointParams,
): string {
  if (!params.projectId) {
    throw new Error("sponsorshipEndpointFor: projectId is required");
  }
  const chainId =
    params.chainId !== undefined
      ? params.chainId
      : CHAIN_ID_BY_NETWORK[params.network];
  return `https://rpc.zerodev.app/api/v3/svm/${params.projectId}/chain/${chainId}`;
}
