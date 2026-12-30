import { describe, it, expect, beforeEach, afterEach, mock } from "bun:test";
import {
  address,
  type Address,
  createKeyPairSignerFromPrivateKeyBytes,
} from "@solana/kit";

const DEPOSIT_ADDR_A = address("SysvarRent111111111111111111111111111111111");
const WALLET_A = address("So11111111111111111111111111111111111111112");
const WALLET_B = address("SysvarS1otHashes111111111111111111111111111");

mock.module("@swig-wallet/kit", () => ({
  fetchSwig: async (_rpc: unknown, _wallet: Address) => ({}),
  getSwigWalletAddress: async () => DEPOSIT_ADDR_A,
}));

import { attachAccount } from "../../client/account";
import { createZeroDevSponsorClient } from "../../client";
import { ChainId } from "../../client/chain";
import {
  MalformedSessionBlobError,
  WrongAccountError,
} from "../../passkey/errors";
import type { PasskeyWallet, SessionKey } from "../../passkey/types";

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
    sponsorshipMode: "legacy-broadcast",
  });
}

async function makeAccount(addr = WALLET_A) {
  return attachAccount({
    wallet: makeWallet(addr),
    client: makeClient(),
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
  globalThis.fetch = mock(
    async (_url: RequestInfo | URL, init?: RequestInit) => {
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
    },
  ) as typeof fetch;
}

const VALID_SECRET = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

function validSessionBlob(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    v: 2,
    secret: VALID_SECRET,
    expiresAtSlot: "100",
    walletAddress: WALLET_A,
    chainId: ChainId.SolanaDevnet,
    ...overrides,
  });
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
    const account = await makeAccount();
    const session = await makeExtractableSession(5_000n);

    const blob = await account.exportSession(session);

    const parsed = JSON.parse(blob);
    expect(parsed.v).toBe(2);
    expect(parsed.walletAddress).toBe(account.address);
    expect(typeof parsed.secret).toBe("string");
    expect(parsed.expiresAtSlot).toBe("5000");
    expect(typeof parsed.chainId).toBe("number");
  });
});

describe("account.importSession", () => {
  it("round-trips an exported session back to a working SessionKey", async () => {
    const account = await makeAccount();
    const session = await makeExtractableSession(5_000n);
    const originalAddress = session.signer.address;

    const blob = await account.exportSession(session);
    mockSlot(0);

    const imported = await account.importSession(blob);
    expect(imported.signer.address).toBe(originalAddress);
    expect(imported.expiresAtSlot).toBe(5_000n);
  });

  it("throws WrongAccountError when blob was bound to a different account", async () => {
    const accountA = await makeAccount(WALLET_A);
    const accountB = await makeAccount(WALLET_B);
    const session = await makeExtractableSession(5_000n);

    const blob = await accountA.exportSession(session);
    mockSlot(0);

    await expect(accountB.importSession(blob)).rejects.toBeInstanceOf(
      WrongAccountError,
    );
  });

  it("throws MalformedSessionBlobError on structurally invalid input", async () => {
    const account = await makeAccount();
    const malformedCases = [
      ["invalid JSON", "not json {"],
      ["null", "null"],
      ["array", "[]"],
      ["scalar", '"hello"'],
      ["missing fields", JSON.stringify({})],
      ["unsupported version", validSessionBlob({ v: 1 })],
      ["non-string secret", validSessionBlob({ secret: 123 })],
      [
        "missing chainId",
        JSON.stringify({
          v: 2,
          secret: VALID_SECRET,
          expiresAtSlot: "100",
          walletAddress: WALLET_A,
        }),
      ],
      ["non-number chainId", validSessionBlob({ chainId: "devnet" })],
    ] as const;

    for (const [, blob] of malformedCases) {
      await expect(account.importSession(blob)).rejects.toBeInstanceOf(
        MalformedSessionBlobError,
      );
    }
  });

  it("wraps non-numeric expiresAtSlot in MalformedSessionBlobError (BigInt SyntaxError leakage guard)", async () => {
    const account = await makeAccount();
    mockSlot(0);

    for (const bad of ["abc", "1.5", "1e3", "true"]) {
      await expect(
        account.importSession(validSessionBlob({ expiresAtSlot: bad })),
      ).rejects.toBeInstanceOf(MalformedSessionBlobError);
    }
  });

  it("wraps invalid base64 secret in MalformedSessionBlobError (atob DOMException leakage guard)", async () => {
    const account = await makeAccount();
    mockSlot(0);

    await expect(
      account.importSession(validSessionBlob({ secret: "***" })),
    ).rejects.toBeInstanceOf(MalformedSessionBlobError);
  });
});
