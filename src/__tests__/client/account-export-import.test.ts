import { describe, it, expect, beforeEach, afterEach, mock } from "bun:test";
import {
  address,
  type Address,
  createKeyPairSignerFromPrivateKeyBytes,
} from "@solana/kit";

// =========================================================================
// Module-level stubs. fetchSwig + getSwigWalletAddress are stubbed because
// attachAccount calls them; their return shape doesn't matter for export
// /import which are pure helpers off the account.
// =========================================================================
const DEPOSIT_ADDR_A = address("SysvarRent111111111111111111111111111111111");
const WALLET_A = address("So11111111111111111111111111111111111111112");
const WALLET_B = address("SysvarS1otHashes111111111111111111111111111");

mock.module("@swig-wallet/kit", () => ({
  fetchSwig: async (_rpc: unknown, _wallet: Address) => ({}),
  getSwigWalletAddress: async () => DEPOSIT_ADDR_A,
}));

import { attachAccount } from "../../client/account";
import { createZeroDevSponsorClient } from "../../client";
import {
  MalformedSessionBlobError,
  WrongAccountError,
} from "../../passkey/errors";
import type {
  PasskeyWallet,
  SessionKey,
} from "../../passkey/types";

function makeWallet(addr: Address): PasskeyWallet {
  return {
    address: addr,
    credentialId: new Uint8Array([1, 2, 3]),
    publicKeyBytes: new Uint8Array(33),
  };
}

function makeClient() {
  return createZeroDevSponsorClient({
    projectId: "abc",
    network: "devnet",
  });
}

async function makeExtractableSession(
  expiresAtSlot: bigint,
): Promise<SessionKey> {
  const seed = crypto.getRandomValues(new Uint8Array(32));
  const signer = await createKeyPairSignerFromPrivateKeyBytes(seed, true);
  return { signer, expiresAtSlot };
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

let originalFetch: typeof globalThis.fetch;
beforeEach(() => {
  originalFetch = globalThis.fetch;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("account.exportSession", () => {
  it("serializes a session to JSON bound to this account", async () => {
    const client = makeClient();
    const account = await attachAccount({
      wallet: makeWallet(WALLET_A),
      client,
    });
    const session = await makeExtractableSession(5_000n);

    const blob = await account.exportSession(session);

    const parsed = JSON.parse(blob);
    expect(parsed.v).toBe(2);
    expect(parsed.walletAddress).toBe(account.address);
    expect(typeof parsed.secret).toBe("string");
    expect(parsed.expiresAtSlot).toBe("5000");
    // chainId is now bound into the blob (devnet by default in this test).
    expect(typeof parsed.chainId).toBe("number");
  });
});

describe("account.importSession", () => {
  it("round-trips an exported session back to a working SessionKey", async () => {
    const client = makeClient();
    const account = await attachAccount({
      wallet: makeWallet(WALLET_A),
      client,
    });
    const session = await makeExtractableSession(5_000n);
    const originalAddress = session.signer.address;

    const blob = await account.exportSession(session);
    mockSlot(0); // currentSlot well before expiry

    const imported = await account.importSession(blob);
    expect(imported.signer.address).toBe(originalAddress);
    expect(imported.expiresAtSlot).toBe(5_000n);
  });

  it("throws WrongAccountError when blob was bound to a different account", async () => {
    const client = makeClient();
    const accountA = await attachAccount({
      wallet: makeWallet(WALLET_A),
      client,
    });
    const accountB = await attachAccount({
      wallet: makeWallet(WALLET_B),
      client,
    });
    const session = await makeExtractableSession(5_000n);

    const blob = await accountA.exportSession(session);
    mockSlot(0);

    await expect(accountB.importSession(blob)).rejects.toBeInstanceOf(
      WrongAccountError,
    );
  });

  it("throws MalformedSessionBlobError on structurally invalid input", async () => {
    const client = makeClient();
    const account = await attachAccount({
      wallet: makeWallet(WALLET_A),
      client,
    });

    // Invalid JSON.
    await expect(account.importSession("not json {")).rejects.toBeInstanceOf(
      MalformedSessionBlobError,
    );

    // JSON null / array / scalar — not an object.
    await expect(account.importSession("null")).rejects.toBeInstanceOf(
      MalformedSessionBlobError,
    );
    await expect(account.importSession("[]")).rejects.toBeInstanceOf(
      MalformedSessionBlobError,
    );
    await expect(account.importSession('"hello"')).rejects.toBeInstanceOf(
      MalformedSessionBlobError,
    );

    // Object missing required fields / wrong types.
    await expect(
      account.importSession(JSON.stringify({})),
    ).rejects.toBeInstanceOf(MalformedSessionBlobError);
    await expect(
      account.importSession(
        JSON.stringify({
          v: 1,
          secret: "abc",
          expiresAtSlot: "100",
          walletAddress: undefined,
        }),
      ),
    ).rejects.toBeInstanceOf(MalformedSessionBlobError);
    await expect(
      account.importSession(
        JSON.stringify({
          v: 2,
          secret: "abc",
          expiresAtSlot: "100",
          walletAddress: WALLET_A,
        }),
      ),
    ).rejects.toBeInstanceOf(MalformedSessionBlobError);
    await expect(
      account.importSession(
        JSON.stringify({
          v: 1,
          secret: 123,
          expiresAtSlot: "100",
          walletAddress: WALLET_A,
        }),
      ),
    ).rejects.toBeInstanceOf(MalformedSessionBlobError);
  });

  it("wraps non-numeric expiresAtSlot in MalformedSessionBlobError (BigInt SyntaxError leakage guard)", async () => {
    const client = makeClient();
    const account = await attachAccount({
      wallet: makeWallet(WALLET_A),
      client,
    });
    mockSlot(0);

    // NB: `BigInt('')` is `0n` and `BigInt('0x10')` is `16n` — both
    // parse successfully and would hit `SessionExpiredError` instead.
    // Only test inputs the spec actually rejects with `SyntaxError`.
    for (const bad of ["abc", "1.5", "1e3", "true"]) {
      await expect(
        account.importSession(
          JSON.stringify({
            v: 1,
            // 32 bytes base64url so a valid expiresAtSlot would actually
            // exercise the BigInt parse path that we're checking.
            secret: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
            expiresAtSlot: bad,
            walletAddress: WALLET_A,
          }),
        ),
      ).rejects.toBeInstanceOf(MalformedSessionBlobError);
    }
  });

  it("wraps invalid base64 secret in MalformedSessionBlobError (atob DOMException leakage guard)", async () => {
    const client = makeClient();
    const account = await attachAccount({
      wallet: makeWallet(WALLET_A),
      client,
    });
    mockSlot(0);

    // `***` contains characters outside the base64url alphabet — `atob`
    // throws `InvalidCharacterError`. Must surface as a wrapped
    // MalformedSessionBlobError, not raw DOMException.
    await expect(
      account.importSession(
        JSON.stringify({
          v: 1,
          secret: "***",
          expiresAtSlot: "100",
          walletAddress: WALLET_A,
        }),
      ),
    ).rejects.toBeInstanceOf(MalformedSessionBlobError);
  });
});
