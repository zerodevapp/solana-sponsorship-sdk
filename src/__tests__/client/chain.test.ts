import { describe, it, expect } from "bun:test";
import { ChainId, sponsorshipEndpointFor } from "../../client/chain";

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

  it("rejects an empty projectId", () => {
    expect(() =>
      sponsorshipEndpointFor({ projectId: "", network: "devnet" })
    ).toThrow(/projectId/);
  });
});
