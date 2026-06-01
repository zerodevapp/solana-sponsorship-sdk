import { describe, it, expect, beforeEach, afterEach, mock } from "bun:test";
import { createZeroDevSponsorClient } from "../../client";

const SIG = "1".repeat(64);

let originalFetch: typeof globalThis.fetch;
beforeEach(() => {
  originalFetch = globalThis.fetch;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

type StatusValue = {
  err: unknown;
  confirmationStatus: "processed" | "confirmed" | "finalized" | null;
} | null;

/**
 * Sequentially returns each provided statuses array on successive
 * getSignatureStatuses calls. Other solana methods return a generic ok body.
 */
function mockSolanaStatuses(statuses: StatusValue[][]) {
  let i = 0;
  const fetchMock = mock(async (_url: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse((init?.body as string) || "{}");
    if (body.method === "getSignatureStatuses") {
      const value = statuses[Math.min(i, statuses.length - 1)] ?? [null];
      i += 1;
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: { context: { slot: 1 }, value },
        }),
      );
    }
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: body.id,
        result: { context: { slot: 1 }, value: 0 },
      }),
    );
  });
  globalThis.fetch = fetchMock as typeof fetch;
  return fetchMock;
}

function makeClient() {
  return createZeroDevSponsorClient({
    projectId: "abc",
    network: "devnet",
  });
}

describe("client.confirm", () => {
  it("returns { kind: 'confirmed' } when status reaches the requested commitment", async () => {
    mockSolanaStatuses([
      [{ err: null, confirmationStatus: "confirmed" }],
    ]);

    const client = makeClient();
    const result = await client.confirm(SIG);

    expect(result.kind).toBe("confirmed");
  });

  it("returns { kind: 'failed' } when the signature status carries an err", async () => {
    mockSolanaStatuses([
      [{ err: { InstructionError: [0, "Custom"] }, confirmationStatus: null }],
    ]);

    const client = makeClient();
    const result = await client.confirm(SIG);

    expect(result.kind).toBe("failed");
  });

  it("returns { kind: 'timeout' } when status never reaches commitment within maxAttempts", async () => {
    mockSolanaStatuses([[null], [null]]);

    const client = makeClient();
    const result = await client.confirm(SIG, {
      maxAttempts: 2,
      intervalMs: 0,
    });

    expect(result.kind).toBe("timeout");
  });

  it("respects a custom commitment (treats finalized < requested as not-yet-confirmed)", async () => {
    mockSolanaStatuses([
      [{ err: null, confirmationStatus: "confirmed" }],
      [{ err: null, confirmationStatus: "finalized" }],
    ]);

    const client = makeClient();
    const result = await client.confirm(SIG, {
      commitment: "finalized",
      maxAttempts: 2,
      intervalMs: 0,
    });

    expect(result.kind).toBe("confirmed");
  });

  it("polls maxAttempts times before timing out", async () => {
    const fetchMock = mockSolanaStatuses([[null]]);

    const client = makeClient();
    await client.confirm(SIG, { maxAttempts: 3, intervalMs: 0 });

    const statusCalls = fetchMock.mock.calls.filter((c) => {
      const body = JSON.parse((c[1] as RequestInit).body as string);
      return body.method === "getSignatureStatuses";
    });
    expect(statusCalls).toHaveLength(3);
  });
});
