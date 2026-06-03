import { describe, it, expect, beforeEach, afterEach, mock } from "bun:test";
import {
  type Address,
  address,
  createKeyPairSignerFromPrivateKeyBytes,
  generateKeyPairSigner,
} from "@solana/kit";

import { ChainId } from "../../client/chain";
import {
  exportSession,
  importSession,
} from "../../client/session-persist";
import {
  MalformedSessionBlobError,
  UnexportableSessionError,
  WrongNetworkError,
} from "../../passkey/errors";
import type { SessionKey } from "../../passkey/types";

const WALLET = address("So11111111111111111111111111111111111111112");
const CHAIN = ChainId.SolanaDevnet;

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
  it("returns a JSON string carrying v=2, secret, expiresAtSlot, walletAddress, and chainId", async () => {
    const { session } = await makeExtractableSession(1000n);

    const serialized = await exportSession(session, WALLET, CHAIN);

    const parsed = JSON.parse(serialized);
    expect(parsed.v).toBe(2);
    expect(typeof parsed.secret).toBe("string");
    expect(parsed.secret.length).toBeGreaterThan(0);
    expect(parsed.expiresAtSlot).toBe("1000");
    expect(parsed.walletAddress).toBe(WALLET);
    expect(parsed.chainId).toBe(CHAIN);
  });

  it("throws UnexportableSessionError if the session signer is non-extractable", async () => {
    // generateKeyPairSigner() returns a non-extractable signer by default.
    const signer = await generateKeyPairSigner();
    const session: SessionKey = { signer, expiresAtSlot: 1n };

    await expect(exportSession(session, WALLET, CHAIN)).rejects.toBeInstanceOf(
      UnexportableSessionError,
    );
  });
});

describe("importSession", () => {
  it("round-trips a session: importSession(exportSession(s)) reproduces the signer address and expiresAtSlot", async () => {
    const { session } = await makeExtractableSession(5_000n);
    const originalAddress = session.signer.address;

    const serialized = await exportSession(session, WALLET, CHAIN);
    mockSlot(0); // current slot well before expiry

    const imported = await importSession(serialized, {
      walletAddress: WALLET,
      solanaRpc: makeMockRpc(0),
      chainId: CHAIN,
    });

    expect(imported.signer.address).toBe(originalAddress);
    expect(imported.expiresAtSlot).toBe(5_000n);
  });

  it("throws SessionExpiredError when expiresAtSlot is in the past relative to currentSlot", async () => {
    const { session } = await makeExtractableSession(10n);
    const serialized = await exportSession(session, WALLET, CHAIN);

    await expect(
      importSession(serialized, {
        walletAddress: WALLET,
        solanaRpc: makeMockRpc(100), // currentSlot 100 > expiresAtSlot 10
        chainId: CHAIN,
      }),
    ).rejects.toThrow(/expir/i);
  });

  it("throws when the serialized walletAddress does not match the importing wallet", async () => {
    const { session } = await makeExtractableSession(1000n);
    const serialized = await exportSession(session, WALLET, CHAIN);
    const otherWallet = address(
      "SysvarS1otHashes111111111111111111111111111",
    );

    await expect(
      importSession(serialized, {
        walletAddress: otherWallet,
        solanaRpc: makeMockRpc(0),
        chainId: CHAIN,
      }),
    ).rejects.toThrow(/wallet/i);
  });

  it("refuses to import a payload with an unsupported version field", async () => {
    const { session } = await makeExtractableSession(1000n);
    const serialized = await exportSession(session, WALLET, CHAIN);
    const tampered = JSON.stringify({
      ...JSON.parse(serialized),
      v: 99,
    });

    await expect(
      importSession(tampered, {
        walletAddress: WALLET,
        solanaRpc: makeMockRpc(0),
        chainId: CHAIN,
      }),
    ).rejects.toThrow(/version|v/i);
  });

  it("throws WrongNetworkError when the serialized chainId differs from the importing chainId", async () => {
    const { session } = await makeExtractableSession(1000n);
    const serialized = await exportSession(session, WALLET, ChainId.SolanaDevnet);

    await expect(
      importSession(serialized, {
        walletAddress: WALLET,
        solanaRpc: makeMockRpc(0),
        chainId: ChainId.SolanaMainnet,
      }),
    ).rejects.toBeInstanceOf(WrongNetworkError);
  });

  it("throws MalformedSessionBlobError when expiresAtSlot is more than MAX_SESSION_SLOTS past currentSlot", async () => {
    const { session } = await makeExtractableSession(10_000_000n);
    const serialized = await exportSession(session, WALLET, CHAIN);

    await expect(
      importSession(serialized, {
        walletAddress: WALLET,
        solanaRpc: makeMockRpc(0),
        chainId: CHAIN,
      }),
    ).rejects.toBeInstanceOf(MalformedSessionBlobError);
  });

  it("rejects v1 blobs (pre-chainId format) with MalformedSessionBlobError", async () => {
    // Hand-craft a v1 blob (old format, missing chainId) — what a consumer
    // who upgraded the SDK would find in their localStorage.
    const v1Blob = JSON.stringify({
      v: 1,
      secret: "abc",
      expiresAtSlot: "1000",
      walletAddress: WALLET,
    });

    await expect(
      importSession(v1Blob, {
        walletAddress: WALLET,
        solanaRpc: makeMockRpc(0),
        chainId: CHAIN,
      }),
    ).rejects.toBeInstanceOf(MalformedSessionBlobError);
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
