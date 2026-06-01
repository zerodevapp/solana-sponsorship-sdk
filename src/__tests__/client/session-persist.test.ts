import { describe, it, expect, beforeEach, afterEach, mock } from "bun:test";
import {
  type Address,
  address,
  createKeyPairSignerFromPrivateKeyBytes,
  generateKeyPairSigner,
} from "@solana/kit";

import {
  exportSession,
  importSession,
} from "../../client/session-persist";
import type { SessionKey } from "../../passkey/types";

const WALLET = address("So11111111111111111111111111111111111111112");

let originalFetch: typeof globalThis.fetch;
beforeEach(() => {
  originalFetch = globalThis.fetch;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

function randomSeed(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(32));
}

async function makeExtractableSession(
  expiresAtSlot: bigint,
): Promise<{ session: SessionKey; seed: Uint8Array }> {
  const seed = randomSeed();
  const signer = await createKeyPairSignerFromPrivateKeyBytes(seed, true);
  return { session: { signer, expiresAtSlot }, seed };
}

function mockSlot(slot: number) {
  globalThis.fetch = mock(async (_url: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse((init?.body as string) || "{}");
    if (body.method === "getSlot") {
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: body.id, result: slot }),
      );
    }
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: body.id,
        error: { code: -32601, message: "not mocked" },
      }),
    );
  }) as typeof fetch;
}

describe("exportSession", () => {
  it("returns a JSON string carrying v=1, secret, expiresAtSlot, and walletAddress", async () => {
    const { session } = await makeExtractableSession(1000n);

    const serialized = await exportSession(session, WALLET);

    const parsed = JSON.parse(serialized);
    expect(parsed.v).toBe(1);
    expect(typeof parsed.secret).toBe("string");
    expect(parsed.secret.length).toBeGreaterThan(0);
    expect(parsed.expiresAtSlot).toBe("1000");
    expect(parsed.walletAddress).toBe(WALLET);
  });

  it("throws if the session signer is non-extractable", async () => {
    // generateKeyPairSigner() returns a non-extractable signer by default.
    const signer = await generateKeyPairSigner();
    const session: SessionKey = { signer, expiresAtSlot: 1n };

    await expect(exportSession(session, WALLET)).rejects.toThrow(/extractable|export/i);
  });
});

describe("importSession", () => {
  it("round-trips a session: importSession(exportSession(s)) reproduces the signer address and expiresAtSlot", async () => {
    const { session } = await makeExtractableSession(5_000n);
    const originalAddress = session.signer.address;

    const serialized = await exportSession(session, WALLET);
    mockSlot(0); // current slot well before expiry

    const imported = await importSession(serialized, {
      walletAddress: WALLET,
      solanaRpc: makeMockRpc(0),
    });

    expect(imported.signer.address).toBe(originalAddress);
    expect(imported.expiresAtSlot).toBe(5_000n);
  });

  it("throws SessionExpiredError when expiresAtSlot is in the past relative to currentSlot", async () => {
    const { session } = await makeExtractableSession(10n);
    const serialized = await exportSession(session, WALLET);

    await expect(
      importSession(serialized, {
        walletAddress: WALLET,
        solanaRpc: makeMockRpc(100), // currentSlot 100 > expiresAtSlot 10
      }),
    ).rejects.toThrow(/expir/i);
  });

  it("throws when the serialized walletAddress does not match the importing wallet", async () => {
    const { session } = await makeExtractableSession(1000n);
    const serialized = await exportSession(session, WALLET);
    const otherWallet = address(
      "SysvarS1otHashes111111111111111111111111111",
    );

    await expect(
      importSession(serialized, {
        walletAddress: otherWallet,
        solanaRpc: makeMockRpc(0),
      }),
    ).rejects.toThrow(/wallet/i);
  });

  it("refuses to import a payload with an unsupported version field", async () => {
    const { session } = await makeExtractableSession(1000n);
    const serialized = await exportSession(session, WALLET);
    const tampered = JSON.stringify({
      ...JSON.parse(serialized),
      v: 99,
    });

    await expect(
      importSession(tampered, {
        walletAddress: WALLET,
        solanaRpc: makeMockRpc(0),
      }),
    ).rejects.toThrow(/version|v/i);
  });
});

function makeMockRpc(slot: number) {
  // Minimal SolanaRpc surface: only getSlot is needed by importSession.
  return {
    getSlot() {
      return {
        send: async () => slot,
      };
    },
  } as unknown as Parameters<typeof importSession>[1]["solanaRpc"];
}
