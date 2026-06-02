import { describe, it, expect, beforeEach, afterEach, mock } from "bun:test";
import {
  address,
  getAddressDecoder,
  type Address,
  generateKeyPairSigner,
} from "@solana/kit";

import { testPasskeyKeypair } from "./helpers";

// =========================================================================
// Module-level stubs for @swig-wallet/kit. Variant of the passkey-namespace
// boilerplate that exposes the args passed into getCreateSessionInstructions
// so the per-call assertions (parent role id, session pubkey, duration,
// payer, currentSlot, signingFn) can be inspected.
// =========================================================================
const SWIG_PROGRAM = address("swigypWHEksbC64pWKwah1WTeh9JXwx8H1rJHLdbQMB");
const DEPOSIT_ADDR = address("SysvarRent111111111111111111111111111111111");

type FakeRole = { id: number; isSessionBased: () => boolean };
type FakeSwig = {
  findRolesByAuthorityAddress: (pubkey: Uint8Array) => FakeRole[];
  findRoleBySessionKey: (sessionKey: Address) => FakeRole | null;
  findRolesByEd25519SignerPk: () => FakeRole[];
};

// Tests update these between cases. The mock factory reads them at call time
// so per-test state flows through without re-mocking the module.
let stubSwig: FakeSwig = {
  findRolesByAuthorityAddress: () => [
    { id: 0, isSessionBased: () => true },
  ],
  findRoleBySessionKey: () => null,
  findRolesByEd25519SignerPk: () => [],
};
let getCreateSessionArgs: unknown[] = [];

mock.module("@swig-wallet/kit", () => {
  const stubBuilder = {
    addAuthority(_authorityInfo: any) {
      return stubBuilder;
    },
    getInstructions: async () => [
      {
        programAddress: SWIG_PROGRAM,
        accounts: [],
        data: new Uint8Array([0x42]),
      },
    ],
  };

  return {
    get SWIG_PROGRAM_ADDRESS() {
      return SWIG_PROGRAM;
    },
    AddMultipleAuthoritiesInstructionBuilder: {
      withCreateSwigInstruction(_args: any) {
        return stubBuilder;
      },
    },
    findSwigPda: async (id: Uint8Array) => {
      const bytes = new Uint8Array(32);
      bytes.set(id.subarray(0, 32));
      return getAddressDecoder().decode(bytes);
    },
    fetchSwig: async () => stubSwig,
    getSwigWalletAddress: async () => DEPOSIT_ADDR,
    getCreateSessionInstructions: async (
      swig: unknown,
      parentRoleId: number,
      sessionKey: Address,
      duration: bigint,
      options: unknown,
    ) => {
      getCreateSessionArgs = [swig, parentRoleId, sessionKey, duration, options];
      return [
        {
          programAddress: SWIG_PROGRAM,
          accounts: [],
          data: new Uint8Array([0xcd]),
        },
      ];
    },
    getSignInstructions: async () => [],
  };
});

import { createZeroDevSponsorClient } from "../../client";

const TEST_BLOCKHASH = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi";
const TEST_SIGNATURE = "1".repeat(64);
let TEST_FEE_PAYER: Address;
let SESSION_SIGNATURE = TEST_SIGNATURE;

function setupHappyPath(opts: { currentSlot?: number; sessionSignature?: string } = {}) {
  const currentSlot = opts.currentSlot ?? 100;
  if (opts.sessionSignature) SESSION_SIGNATURE = opts.sessionSignature;
  let sponsorCalls = 0;
  const fetchMock = mock(
    async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse((init?.body as string) || "{}");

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
        sponsorCalls++;
        // First sponsor call funds the wallet creation tx; subsequent calls
        // (session) get the configurable signature so tests can match on it.
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              signature: sponsorCalls === 1 ? TEST_SIGNATURE : SESSION_SIGNATURE,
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
}

function makeClient() {
  return createZeroDevSponsorClient({
    projectId: "abc",
    network: "devnet",
  });
}

async function makeAccount(opts: { credentialId?: Uint8Array } = {}) {
  const client = makeClient();
  const pub = testPasskeyKeypair().publicKey;
  const { account } = await client.passkey.createAccount({
    credential: {
      credentialId: opts.credentialId ?? new Uint8Array([1]),
      publicKeyBytes: pub,
      rpId: "t",
    },
    authorities: ["session"],
  });
  return account;
}

let originalFetch: typeof globalThis.fetch;
beforeEach(async () => {
  originalFetch = globalThis.fetch;
  getCreateSessionArgs = [];
  SESSION_SIGNATURE = TEST_SIGNATURE;
  stubSwig = {
    findRolesByAuthorityAddress: () => [
      { id: 0, isSessionBased: () => true },
    ],
    findRoleBySessionKey: () => null,
    findRolesByEd25519SignerPk: () => [],
  };
  const sponsorKp = await generateKeyPairSigner();
  TEST_FEE_PAYER = sponsorKp.address;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("account.createSession", () => {
  it("generates a fresh ed25519 session keypair per call", async () => {
    setupHappyPath({ currentSlot: 100 });
    const account = await makeAccount();
    const a = await account.createSession({ durationSlots: 1_000n });
    const b = await account.createSession({ durationSlots: 1_000n });
    expect(a.session.signer.address).not.toBe(b.session.signer.address);
  });

  it("sets expiresAtSlot = currentSlot + durationSlots", async () => {
    setupHappyPath({ currentSlot: 100 });
    const account = await makeAccount();
    const result = await account.createSession({ durationSlots: 1_000n });
    expect(result.session.expiresAtSlot).toBe(1_100n);
  });

  it("calls getCreateSessionInstructions with parent role id, session pubkey, duration, sponsor as payer", async () => {
    setupHappyPath({ currentSlot: 100 });
    stubSwig = {
      findRolesByAuthorityAddress: () => [
        { id: 4, isSessionBased: () => true },
      ],
      findRoleBySessionKey: () => null,
      findRolesByEd25519SignerPk: () => [],
    };
    const account = await makeAccount();
    const result = await account.createSession({ durationSlots: 1_500n });

    const [, parentRoleId, sessionKey, duration, options] =
      getCreateSessionArgs as [
        unknown,
        number,
        Address,
        bigint,
        Record<string, unknown>,
      ];
    expect(parentRoleId).toBe(4);
    expect(sessionKey).toBe(result.session.signer.address);
    expect(duration).toBe(1_500n);
    expect(options.payer).toBe(TEST_FEE_PAYER);
    expect(typeof options.signingFn).toBe("function");
    expect(options.currentSlot).toBe(100n);
  });

  it("uses the session-backed passkey role when direct and session roles both match", async () => {
    setupHappyPath({ currentSlot: 100 });
    stubSwig = {
      findRolesByAuthorityAddress: () => [
        { id: 4, isSessionBased: () => false },
        { id: 5, isSessionBased: () => true },
      ],
      findRoleBySessionKey: () => null,
      findRolesByEd25519SignerPk: () => [],
    };
    const account = await makeAccount();
    await account.createSession({ durationSlots: 1_500n });

    const [, parentRoleId] = getCreateSessionArgs as [unknown, number];
    expect(parentRoleId).toBe(5);
  });

  it("returns the sponsor's signature", async () => {
    setupHappyPath({
      currentSlot: 100,
      sessionSignature: "abcd".repeat(16),
    });
    const account = await makeAccount();
    const result = await account.createSession({ durationSlots: 1_000n });
    expect(result.signature).toBe("abcd".repeat(16));
  });

  it("rejects durationSlots beyond MAX_SESSION_SLOTS", async () => {
    setupHappyPath({ currentSlot: 100 });
    const account = await makeAccount();
    await expect(
      account.createSession({ durationSlots: 999_999_999n }),
    ).rejects.toThrow(/max session/i);
  });

  it("throws when no role matches the passkey pubkey", async () => {
    setupHappyPath({ currentSlot: 100 });
    const account = await makeAccount();
    // Drop all matching roles BEFORE the session call. createAccount cached
    // the signer already; the session-side fetchSwig will see empty roles.
    stubSwig = {
      findRolesByAuthorityAddress: () => [],
      findRoleBySessionKey: () => null,
      findRolesByEd25519SignerPk: () => [],
    };
    await expect(
      account.createSession({ durationSlots: 1_000n }),
    ).rejects.toThrow(/no session passkey role/i);
  });
});
