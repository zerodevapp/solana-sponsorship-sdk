import { describe, it, expect } from "bun:test";
import {
  ChainId,
  chainIdForNetwork,
  defaultSolanaRpcUrlForNetwork,
  NETWORKS,
  networkForChainId,
  sponsorshipEndpointFor,
} from "../../client/chain";

describe("ChainId", () => {
  it("exposes SolanaMainnet as the production svm chain id", () => {
    expect(ChainId.SolanaMainnet).toBe(9034109930);
  });

  it("exposes SolanaDevnet as the devnet svm chain id", () => {
    expect(ChainId.SolanaDevnet).toBe(9034109931);
  });
});

describe("sponsorshipEndpointFor", () => {
  it("builds the v3 svm endpoint from projectId + chainId", () => {
    expect(
      sponsorshipEndpointFor({
        projectId: "abc",
        chainId: ChainId.SolanaDevnet,
      })
    ).toBe("https://rpc.zerodev.app/api/v3/svm/abc/chain/9034109931");
  });

  it("accepts network shorthand 'devnet'", () => {
    expect(
      sponsorshipEndpointFor({ projectId: "abc", network: "devnet" })
    ).toBe("https://rpc.zerodev.app/api/v3/svm/abc/chain/9034109931");
  });

  it("accepts network shorthand 'mainnet'", () => {
    expect(
      sponsorshipEndpointFor({ projectId: "abc", network: "mainnet" })
    ).toBe("https://rpc.zerodev.app/api/v3/svm/abc/chain/9034109930");
  });

  it("opts a funded project into the separate fee-only route", () => {
    expect(sponsorshipEndpointFor({ projectId: "abc", network: "mainnet", mode: "sign-only" }))
      .toBe("https://rpc.zerodev.app/api/v3/svm/abc/chain/9034109930/fee-only");
  });

  it("rejects an empty projectId", () => {
    expect(() =>
      sponsorshipEndpointFor({ projectId: "", network: "devnet" })
    ).toThrow(/projectId/);
  });
});

describe("NETWORKS table (consolidated source of truth)", () => {
  it("maps each Network to its ChainId via chainIdForNetwork", () => {
    expect(chainIdForNetwork("mainnet")).toBe(ChainId.SolanaMainnet);
    expect(chainIdForNetwork("devnet")).toBe(ChainId.SolanaDevnet);
  });

  it("round-trips Network <-> ChainId via networkForChainId", () => {
    expect(networkForChainId(ChainId.SolanaMainnet)).toBe("mainnet");
    expect(networkForChainId(ChainId.SolanaDevnet)).toBe("devnet");
    expect(networkForChainId(0 as ChainId)).toBeNull();
  });

  it("exposes a default Solana RPC URL for devnet only", () => {
    expect(defaultSolanaRpcUrlForNetwork("devnet")).toBe(
      "https://api.devnet.solana.com",
    );
    expect(defaultSolanaRpcUrlForNetwork("mainnet")).toBeNull();
  });

  it("keeps the NETWORKS table the single source of truth", () => {
    // If a new network is added, both helpers above stay correct because they
    // read from the same table. This test enforces the contract.
    for (const [network, config] of Object.entries(NETWORKS)) {
      expect(chainIdForNetwork(network as "mainnet" | "devnet")).toBe(
        config.chainId,
      );
      expect(networkForChainId(config.chainId)).toBe(network);
    }
  });
});
