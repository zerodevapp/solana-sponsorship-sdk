import { describe, it, expect, beforeEach, afterEach, mock } from "bun:test";
import {
  AccountRole,
  address,
  type Address,
  generateKeyPairSigner,
  type IInstruction,
  type KeyPairSigner,
} from "@solana/kit";

// =========================================================================
// Module-level stubs for @swig-wallet/kit.
// =========================================================================
const DEPOSIT_ADDR = address("SysvarRent111111111111111111111111111111111");
const SWIG_PROGRAM = address("swigypWHEksbC64pWKwah1WTeh9JXwx8H1rJHLdbQMB");

type FakeRole = { id: number; isSessionBased: () => boolean };
type FakeSwig = {
  findRoleBySessionKey: (sessionKey: Address) => FakeRole | null;
  findRolesByAuthorityAddress: (pubkey: Uint8Array) => FakeRole[];
  findRolesByEd25519SignerPk: (signer: Address) => FakeRole[];
};

let stubSwig: FakeSwig;
let getSignInstructionsArgs: unknown[];
let currentAuthoritySignerAddress: Address | null;

mock.module("@swig-wallet/kit", () => {
  return {
    get SWIG_PROGRAM_ADDRESS() {
      return SWIG_PROGRAM;
    },
    fetchSwig: async (_rpc: unknown, _wallet: Address) => stubSwig,
    getSwigWalletAddress: async (_swig: unknown) => DEPOSIT_ADDR,
    getSignInstructions: async (
      swig: unknown,
      roleId: number,
      innerIxs: unknown[],
      withSubAccount: boolean,
      options: unknown,
    ) => {
      getSignInstructionsArgs = [
        swig,
        roleId,
        innerIxs,
        withSubAccount,
        options,
      ];
      // Direct passkey signing carries its authorization in the swig
      // precompile payload, so no local Ed25519 signer is required.
      if (!currentAuthoritySignerAddress) {
        return [
          {
            programAddress: SWIG_PROGRAM,
            accounts: [],
            data: new Uint8Array([0xab]),
          },
        ];
      }
      return [
        {
          programAddress: SWIG_PROGRAM,
          accounts: [
            {
              address: currentAuthoritySignerAddress,
              role: AccountRole.READONLY_SIGNER,
            },
          ],
          data: new Uint8Array([0xab]),
        },
      ];
    },
  };
});

const PASSKEY_PUBLIC_KEY = new Uint8Array([2, ...new Array(32).fill(7)]);

import { attachAccount } from "../../client/account";
import { createZeroDevSponsorClient } from "../../client";
import type {
  PasskeySigner,
  PasskeyWallet,
  SessionKey,
} from "../../passkey/types";

const TEST_BLOCKHASH = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi";
const TEST_SIGNATURE = "1".repeat(64);
const WALLET_ADDR = address("So11111111111111111111111111111111111111112");
let TEST_FEE_PAYER: Address;

function makeWallet(): PasskeyWallet {
  return {
    address: WALLET_ADDR,
    credentialId: new Uint8Array([1, 2, 3]),
    publicKeyBytes: PASSKEY_PUBLIC_KEY,
  };
}

async function makeSession(expiresAtSlot = 1_000_000n): Promise<SessionKey> {
  const signer = await generateKeyPairSigner();
  currentAuthoritySignerAddress = signer.address;
  return { signer, expiresAtSlot };
}

function makePasskeySigner(publicKeyBytes = PASSKEY_PUBLIC_KEY): PasskeySigner {
  return {
    publicKeyBytes,
    credentialId: new Uint8Array([1, 2, 3]),
    rpId: "app.test",
    sign: async () => ({
      signature: new Uint8Array(64),
      authenticatorData: new Uint8Array(37),
      clientDataJSON: new TextEncoder().encode(
        '{"type":"webauthn.get","challenge":"AAAA","origin":"https://app.test"}',
      ),
    }),
  };
}

type SponsoredCall = { method: string; params: unknown[] };

function setupHappyPath(opts: { currentSlot?: number } = {}) {
  const calls: SponsoredCall[] = [];
  const currentSlot = opts.currentSlot ?? 100;

  const fetchMock = mock(
    async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse((init?.body as string) || "{}");
      calls.push({ method: body.method, params: body.params });

      if (body.method === "zd_getFeePayer") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: { feePayer: TEST_FEE_PAYER },
          }),
        );
      }
      if (body.method === "zd_sponsorSolanaTransaction") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              signature: TEST_SIGNATURE,
              feePayer: TEST_FEE_PAYER,
              fee: 5000,
              message: "encodedWireTx",
            },
          }),
        );
      }
      if (body.method === "getLatestBlockhash") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              context: { slot: currentSlot },
              value: {
                blockhash: TEST_BLOCKHASH,
                lastValidBlockHeight: 100,
              },
            },
          }),
        );
      }
      if (body.method === "getSlot") {
        return new Response(
          JSON.stringify({ jsonrpc: "2.0", id: body.id, result: currentSlot }),
        );
      }
      if (body.method === "getSignatureStatuses") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              context: { slot: currentSlot },
              value: [{ confirmationStatus: "confirmed", err: null }],
            },
          }),
        );
      }
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          error: { code: -32601, message: `Method not found: ${body.method}` },
        }),
      );
    },
  );
  globalThis.fetch = fetchMock as typeof fetch;
  return { calls };
}

function makeClient() {
  return createZeroDevSponsorClient({
    projectId: "abc",
    network: "devnet",
  });
}

let originalFetch: typeof globalThis.fetch;
beforeEach(async () => {
  originalFetch = globalThis.fetch;
  const sponsorKp = await generateKeyPairSigner();
  TEST_FEE_PAYER = sponsorKp.address;
  // Default stub: session-key lookup resolves to role id 7.
  stubSwig = {
    findRoleBySessionKey: () => ({ id: 7, isSessionBased: () => true }),
    findRolesByAuthorityAddress: () => [],
    findRolesByEd25519SignerPk: () => [],
  };
  getSignInstructionsArgs = [];
  currentAuthoritySignerAddress = null;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("account.send (session)", () => {
  it("is exposed on PasskeyAccount", async () => {
    setupHappyPath();
    const client = makeClient();
    const account = await attachAccount({
      wallet: makeWallet(),
      client,
    });

    expect(typeof account.send).toBe("function");
  });

  it("routes inner instructions through swig getSignInstructions with the session role id", async () => {
    const { calls } = setupHappyPath();
    const client = makeClient();
    const session = await makeSession();
    const account = await attachAccount({
      wallet: makeWallet(),
      client,
    });

    const innerIx: IInstruction = {
      programAddress: address("11111111111111111111111111111111"),
      accounts: [
        { address: DEPOSIT_ADDR, role: AccountRole.WRITABLE_SIGNER },
        { address: WALLET_ADDR, role: AccountRole.WRITABLE },
      ],
      data: new Uint8Array([2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]),
    };

    const result = await account.send({
      signWith: session,
      instructions: [innerIx],
      confirm: false,
    });

    // Upstream getSignInstructions called with session role id and the
    // caller's inner instructions verbatim.
    expect(getSignInstructionsArgs).not.toHaveLength(0);
    const [, roleId, forwardedIxs] = getSignInstructionsArgs as [
      unknown,
      number,
      IInstruction[],
      boolean,
      unknown,
    ];
    expect(roleId).toBe(7);
    expect(forwardedIxs).toEqual([innerIx]);

    // Sponsor was actually called with a wire transaction.
    const sponsorCall = calls.find(
      (c) => c.method === "zd_sponsorSolanaTransaction",
    );
    expect(sponsorCall).toBeDefined();
    expect(typeof sponsorCall!.params[0]).toBe("string");

    expect(result.signature).toBe(TEST_SIGNATURE);
  });

  it("throws a clear error when the session is expired", async () => {
    setupHappyPath({ currentSlot: 2_000_000 });
    const client = makeClient();
    const session = await makeSession(1_000n); // expires well before currentSlot
    const account = await attachAccount({
      wallet: makeWallet(),
      client,
    });

    await expect(
      account.send({
        signWith: session,
        instructions: [],
        confirm: false,
      }),
    ).rejects.toThrow(/expired|expir/i);
  });

  it("transferSol sends a SOL transfer in one call (no staged IInstruction)", async () => {
    const { calls } = setupHappyPath();
    const client = makeClient();
    const session = await makeSession();
    const account = await attachAccount({
      wallet: makeWallet(),
      client,
    });

    const to = address("SysvarS1otHashes111111111111111111111111111");
    const result = await account.transferSol({
      to,
      lamports: 1_000n,
      signWith: session,
      confirm: false,
    });

    // Verify the inner ix passed to swig.getSignInstructions is a SOL
    // transfer sourced from depositAddress (WRITABLE_SIGNER) — the only
    // shape that lets the swig signV1 CPI satisfy the signer requirement.
    const [, , forwardedIxs] = getSignInstructionsArgs as [
      unknown,
      number,
      IInstruction[],
    ];
    expect(forwardedIxs).toHaveLength(1);
    expect(forwardedIxs[0].accounts?.[0]?.address).toBe(account.depositAddress);
    expect(forwardedIxs[0].accounts?.[1]?.address).toBe(to);

    expect(result.signature).toBe(TEST_SIGNATURE);
    expect(calls.some((c) => c.method === "zd_sponsorSolanaTransaction")).toBe(
      true,
    );
  });

  it("routes signWith.kind='passkey' through the direct passkey role", async () => {
    const { calls } = setupHappyPath({ currentSlot: 321 });
    stubSwig = {
      findRoleBySessionKey: () => null,
      findRolesByAuthorityAddress: (pubkey) =>
        pubkey === PASSKEY_PUBLIC_KEY
          ? [
              { id: 7, isSessionBased: () => true },
              { id: 8, isSessionBased: () => false },
            ]
          : [],
      findRolesByEd25519SignerPk: () => [],
    };
    const client = makeClient();
    const account = await attachAccount({
      wallet: makeWallet(),
      client,
      passkeySigner: makePasskeySigner(),
    });

    const result = await account.send({
      signWith: { kind: "passkey" },
      instructions: [],
      confirm: false,
    });

    const [, roleId, , , options] = getSignInstructionsArgs as [
      unknown,
      number,
      unknown[],
      boolean,
      { currentSlot: bigint; payer: Address; signingFn: unknown },
    ];
    expect(roleId).toBe(8);
    expect(options.currentSlot).toBe(321n);
    expect(options.payer).toBe(TEST_FEE_PAYER);
    expect(typeof options.signingFn).toBe("function");
    expect(result.signature).toBe(TEST_SIGNATURE);
    expect(calls.some((c) => c.method === "zd_sponsorSolanaTransaction")).toBe(
      true,
    );
  });

  it("routes signWith.kind='ed25519' through the matching normal Ed25519 role", async () => {
    setupHappyPath();
    const client = makeClient();
    const ed25519Signer = await generateKeyPairSigner();
    currentAuthoritySignerAddress = ed25519Signer.address;
    stubSwig = {
      findRoleBySessionKey: () => null,
      findRolesByAuthorityAddress: () => [],
      findRolesByEd25519SignerPk: (signer) =>
        signer === ed25519Signer.address
          ? [
              { id: 10, isSessionBased: () => true },
              { id: 11, isSessionBased: () => false },
            ]
          : [],
    };
    const account = await attachAccount({
      wallet: makeWallet(),
      client,
    });

    const result = await account.send({
      signWith: { kind: "ed25519", signer: ed25519Signer },
      instructions: [],
      confirm: false,
    });

    const [, roleId] = getSignInstructionsArgs as [
      unknown,
      number,
      unknown[],
      boolean,
      unknown,
    ];
    expect(roleId).toBe(11);
    expect(result.signature).toBe(TEST_SIGNATURE);
  });

  it("throws a clear error when no role is registered for the session key", async () => {
    setupHappyPath();
    stubSwig = {
      findRoleBySessionKey: () => null,
      findRolesByAuthorityAddress: () => [],
      findRolesByEd25519SignerPk: () => [],
    };
    const client = makeClient();
    const session = await makeSession();
    const account = await attachAccount({
      wallet: makeWallet(),
      client,
    });

    await expect(
      account.send({
        signWith: session,
        instructions: [],
        confirm: false,
      }),
    ).rejects.toThrow(/session/i);
  });

  it("issues exactly one zd_getFeePayer across two sends — the cache is honored", async () => {
    // Regression for the cache-bypass: account.send previously went through a
    // helper that called sponsorshipRpc.getFeePayer() directly on every send,
    // bypassing the client's TTL cache. The fix routes the send through
    // client.sponsorAndSend with the cached payer pinned; we should see
    // exactly ONE zd_getFeePayer call on the wire across two sends.
    const { calls } = setupHappyPath();
    const client = makeClient();
    const session1 = await makeSession();
    const account = await attachAccount({
      wallet: makeWallet(),
      client,
    });

    await account.send({
      signWith: session1,
      instructions: [],
      confirm: false,
    });
    // Fresh session for the second send so findRoleBySessionKey matches its
    // address; the cache-reuse claim is independent of the role lookup.
    const session2 = await makeSession();
    await account.send({
      signWith: session2,
      instructions: [],
      confirm: false,
    });

    const feePayerCalls = calls.filter((c) => c.method === "zd_getFeePayer");
    expect(feePayerCalls).toHaveLength(1);
  });

  it("issues exactly one zd_getFeePayer per send — no double-fetch through sponsorAndSend", async () => {
    // Regression for the double-fetch case: account.send fetches the fee payer
    // via client.getFeePayer() and then hands it to client.sponsorAndSend via
    // the `feePayer` pin so sponsorAndSend skips its own fetch. Without the
    // pin, a fresh client (empty cache) would hit zd_getFeePayer twice on the
    // first send.
    const { calls } = setupHappyPath();
    const client = makeClient();
    const session = await makeSession();
    const account = await attachAccount({
      wallet: makeWallet(),
      client,
    });

    await account.send({
      signWith: session,
      instructions: [],
      confirm: false,
    });

    const feePayerCalls = calls.filter((c) => c.method === "zd_getFeePayer");
    expect(feePayerCalls).toHaveLength(1);
  });
});
