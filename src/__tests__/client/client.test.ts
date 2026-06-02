import { describe, it, expect, beforeEach, afterEach, mock } from "bun:test";
import { createZeroDevSponsorClient } from "../../client";
import { ChainId } from "../../client/chain";

const TEST_FEE_PAYER = "11111111111111111111111111111111";

let originalFetch: typeof globalThis.fetch;
beforeEach(() => {
  originalFetch = globalThis.fetch;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

function mockSponsorFetch(responseMap: Record<string, unknown>) {
  const fetchMock = mock(
    async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse((init?.body as string) || "{}");
      const result = responseMap[body.method];
      if (result === undefined) {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            error: { code: -32601, message: `Method not found: ${body.method}` },
          }),
        );
      }
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: body.id, result }),
      );
    },
  );
  globalThis.fetch = fetchMock as typeof fetch;
  return fetchMock;
}

describe("createZeroDevSponsorClient", () => {
  it("returns a client with projectId and chainId derived from network", () => {
    const client = createZeroDevSponsorClient({
      projectId: "abc",
      network: "devnet",
    });

    expect(client.projectId).toBe("abc");
    expect(client.chainId).toBe(ChainId.SolanaDevnet);
  });

  it("accepts chainId directly via { chainId }", () => {
    const client = createZeroDevSponsorClient({
      projectId: "abc",
      chainId: ChainId.SolanaDevnet,
    });

    expect(client.chainId).toBe(ChainId.SolanaDevnet);
  });

  it("accepts chainId directly with explicit solanaRpcUrl on mainnet", () => {
    const client = createZeroDevSponsorClient({
      projectId: "abc",
      chainId: ChainId.SolanaMainnet,
      solanaRpcUrl: "https://my-mainnet-rpc.example.com",
    });

    expect(client.chainId).toBe(ChainId.SolanaMainnet);
  });

  it("exposes a sponsorshipRpc whose endpoint is templated from projectId+chainId", async () => {
    const fetchMock = mockSponsorFetch({
      zd_getFeePayer: { feePayer: TEST_FEE_PAYER },
    });

    const client = createZeroDevSponsorClient({
      projectId: "abc",
      network: "devnet",
    });
    await client.sponsorshipRpc.getFeePayer().send();

    const callArgs = fetchMock.mock.calls[0] as [
      RequestInfo | URL,
      RequestInit,
    ];
    expect(callArgs[0].toString()).toBe(
      "https://rpc.zerodev.app/api/v3/svm/abc/chain/9034109931",
    );
  });

  it("exposes a solanaRpc bound to the configured solanaRpcUrl", async () => {
    // Solana Kit's RPC posts JSON-RPC bodies; intercept to confirm URL.
    const fetchMock = mock(
      async (_url: RequestInfo | URL, _init?: RequestInit) =>
        new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: { context: { slot: 1 }, value: 0 },
          }),
        ),
    );
    globalThis.fetch = fetchMock as typeof fetch;

    const client = createZeroDevSponsorClient({
      projectId: "abc",
      network: "devnet",
      solanaRpcUrl: "https://my-rpc.example.com",
    });
    // Any call works — pick one that exists on SolanaRpcApi.
    await client.solanaRpc
      .getBalance("11111111111111111111111111111111" as any)
      .send();

    const callArgs = fetchMock.mock.calls[0] as [
      RequestInfo | URL,
      RequestInit,
    ];
    expect(callArgs[0].toString()).toBe("https://my-rpc.example.com");
  });

  it("defaults solanaRpcUrl to api.devnet.solana.com on devnet", async () => {
    const fetchMock = mock(
      async (_url: RequestInfo | URL) =>
        new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: { context: { slot: 1 }, value: 0 },
          }),
        ),
    );
    globalThis.fetch = fetchMock as typeof fetch;

    const client = createZeroDevSponsorClient({
      projectId: "abc",
      network: "devnet",
    });
    await client.solanaRpc
      .getBalance("11111111111111111111111111111111" as any)
      .send();

    const callArgs = fetchMock.mock.calls[0] as [
      RequestInfo | URL,
      RequestInit,
    ];
    expect(callArgs[0].toString()).toBe("https://api.devnet.solana.com");
  });

  it("requires solanaRpcUrl on mainnet (no public default)", () => {
    expect(() =>
      createZeroDevSponsorClient({ projectId: "abc", network: "mainnet" }),
    ).toThrow(/solanaRpcUrl/);
  });

  it("uses sponsorshipRpcUrl override when supplied", async () => {
    const fetchMock = mockSponsorFetch({
      zd_getFeePayer: { feePayer: TEST_FEE_PAYER },
    });

    const client = createZeroDevSponsorClient({
      projectId: "abc",
      network: "devnet",
      sponsorshipRpcUrl: "http://127.0.0.1:8989/custom",
    });
    await client.sponsorshipRpc.getFeePayer().send();

    const callArgs = fetchMock.mock.calls[0] as [
      RequestInfo | URL,
      RequestInit,
    ];
    expect(callArgs[0].toString()).toBe("http://127.0.0.1:8989/custom");
  });

  it("falls back to the derived endpoint when sponsorshipRpcUrl is omitted", async () => {
    const fetchMock = mockSponsorFetch({
      zd_getFeePayer: { feePayer: TEST_FEE_PAYER },
    });

    const client = createZeroDevSponsorClient({
      projectId: "abc",
      network: "devnet",
    });
    await client.sponsorshipRpc.getFeePayer().send();

    const callArgs = fetchMock.mock.calls[0] as [
      RequestInfo | URL,
      RequestInit,
    ];
    expect(callArgs[0].toString()).toBe(
      "https://rpc.zerodev.app/api/v3/svm/abc/chain/9034109931",
    );
  });

  it("invokes sponsorshipRpcUrl callable with (projectId, chainId) and uses the returned URL", async () => {
    const fetchMock = mockSponsorFetch({
      zd_getFeePayer: { feePayer: TEST_FEE_PAYER },
    });

    const calls: Array<[string, ChainId]> = [];
    const urlFor = mock((projectId: string, chainId: ChainId) => {
      calls.push([projectId, chainId]);
      return `https://sponsor.example.com/${projectId}/chain/${chainId}`;
    });

    const client = createZeroDevSponsorClient({
      projectId: "myProj",
      chainId: ChainId.SolanaDevnet,
      sponsorshipRpcUrl: urlFor,
    });

    // (a) callable invoked with the right (projectId, chainId)
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual(["myProj", ChainId.SolanaDevnet]);

    // (b) the returned URL is what the sponsor RPC uses
    await client.sponsorshipRpc.getFeePayer().send();
    const callArgs = fetchMock.mock.calls[0] as [
      RequestInfo | URL,
      RequestInit,
    ];
    expect(callArgs[0].toString()).toBe(
      `https://sponsor.example.com/myProj/chain/${ChainId.SolanaDevnet}`,
    );
  });
});
