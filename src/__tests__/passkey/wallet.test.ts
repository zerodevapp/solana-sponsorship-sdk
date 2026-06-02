import { describe, it, expect, beforeEach, afterEach, mock } from "bun:test";
import {
  address,
  getAddressDecoder,
  type Address,
  generateKeyPairSigner,
} from "@solana/kit";

import { testPasskeyKeypair } from "./helpers";

// =========================================================================
// Module-level stubs for @swig-wallet/kit. Mirrors the boilerplate in
// passkey-namespace.test.ts so the same client.passkey.* surface drives the
// behaviours that buildCreatePasskeyWalletTx / buildCreateDirectPasskeyWalletTx
// used to assert directly. bun's mock.module is global, but this stub is
// input-sensitive (findSwigPda echoes the walletId), so the fresh-walletId
// assertion still holds across sibling files.
// =========================================================================
const SWIG_PROGRAM = address("swigypWHEksbC64pWKwah1WTeh9JXwx8H1rJHLdbQMB");

let builderCalls = 0;
let addAuthorityCalls = 0;
let lastWithCreateArgs: any = null;
const authorityKindsAdded: string[] = [];

mock.module("@swig-wallet/kit", () => {
  const stubBuilder = {
    addAuthority(authorityInfo: any) {
      addAuthorityCalls++;
      authorityKindsAdded.push(describeAuthorityInfo(authorityInfo));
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
      withCreateSwigInstruction(args: any) {
        builderCalls++;
        lastWithCreateArgs = args;
        authorityKindsAdded.length = 0;
        authorityKindsAdded.push(describeAuthorityInfo(args.authorityInfo));
        return stubBuilder;
      },
    },
    findSwigPda: async (id: Uint8Array) => {
      const bytes = new Uint8Array(32);
      bytes.set(id.subarray(0, 32));
      return getAddressDecoder().decode(bytes);
    },
    fetchSwig: async () => ({
      findRolesByAuthorityAddress: () => [
        { id: 0, isSessionBased: () => true },
      ],
      findRoleBySessionKey: () => null,
      findRolesByEd25519SignerPk: () => [],
    }),
    getSwigWalletAddress: async () =>
      address("SysvarRent111111111111111111111111111111111"),
    getCreateSessionInstructions: async () => [],
    getSignInstructions: async () => [],
  };
});

// CreateAuthorityInfo carries a numeric `type` from @swig-wallet/coder:
//   Secp256r1        = 5
//   Secp256r1Session = 6
// That's all we need to tell the two passkey root authority variants apart.
function describeAuthorityInfo(info: any): "session" | "direct" {
  if (info && info.type === 6) return "session";
  if (info && info.type === 5) return "direct";
  return "direct";
}

import { createZeroDevSponsorClient } from "../../client";

const TEST_BLOCKHASH = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi";
const TEST_SIGNATURE = "1".repeat(64);
let TEST_FEE_PAYER: Address;
let ROTATED_FEE_PAYER: Address;

type SponsoredCall = { method: string; params: unknown[] };

function setupHappyPath(opts: {
  currentSlot?: number;
  rotateFeePayerAfterFirstCall?: boolean;
} = {}) {
  const calls: SponsoredCall[] = [];
  const currentSlot = opts.currentSlot ?? 100;
  let feePayerCalls = 0;

  const fetchMock = mock(
    async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse((init?.body as string) || "{}");
      calls.push({ method: body.method, params: body.params });

      if (body.method === "zd_getFeePayer") {
        feePayerCalls++;
        const value =
          opts.rotateFeePayerAfterFirstCall && feePayerCalls > 1
            ? ROTATED_FEE_PAYER
            : TEST_FEE_PAYER;
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: { feePayer: value },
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
        // createAccount now confirms the broadcast before attachAccount
        // (defends real RPC against the "PDA not yet visible" race). Tests
        // here don't care about the confirmation gate — default to confirmed.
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
  return { calls, feePayerCallCount: () => feePayerCalls };
}

function makeClient() {
  return createZeroDevSponsorClient({
    projectId: "abc",
    network: "devnet",
  });
}

function resetCounters() {
  builderCalls = 0;
  addAuthorityCalls = 0;
  lastWithCreateArgs = null;
  authorityKindsAdded.length = 0;
}

let originalFetch: typeof globalThis.fetch;
beforeEach(async () => {
  originalFetch = globalThis.fetch;
  resetCounters();
  const sponsorKp = await generateKeyPairSigner();
  TEST_FEE_PAYER = sponsorKp.address;
  const rotatedKp = await generateKeyPairSigner();
  ROTATED_FEE_PAYER = rotatedKp.address;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

// =========================================================================
// Session-only authority (replaces buildCreatePasskeyWalletTx behaviour).
// =========================================================================
describe("client.passkey.createAccount({authorities:['session']})", () => {
  it("invokes the multi-authority builder exactly once with no extra authorities", async () => {
    setupHappyPath();
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;
    await client.passkey.createAccount({
      credential: { credentialId: new Uint8Array([1]), publicKeyBytes: pub, rpId: "t" },
      authorities: ["session"],
    });
    expect(builderCalls).toBe(1);
    expect(addAuthorityCalls).toBe(0);
  });

  it("derives walletAddress from findSwigPda(walletId) when walletId is provided", async () => {
    setupHappyPath();
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;
    const walletId = new Uint8Array(32).fill(7);
    const { account } = await client.passkey.createAccount({
      credential: { credentialId: new Uint8Array([1]), publicKeyBytes: pub, rpId: "t" },
      authorities: ["session"],
      walletId,
    });
    // findSwigPda is stubbed to echo the walletId as a base58 address; the
    // first 32 bytes of `account.address` decode back to the wallet id.
    const expected = getAddressDecoder().decode(
      (() => {
        const b = new Uint8Array(32);
        b.set(walletId.subarray(0, 32));
        return b;
      })(),
    );
    expect(account.address).toBe(expected);
  });

  it("uses a fresh random walletId per call when none provided", async () => {
    setupHappyPath();
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;
    const credential = {
      credentialId: new Uint8Array([1]),
      publicKeyBytes: pub,
      rpId: "t",
    };
    const a = await client.passkey.createAccount({ credential, authorities: ["session"] });
    const b = await client.passkey.createAccount({ credential, authorities: ["session"] });
    expect(a.account.address).not.toBe(b.account.address);
  });

  it("wires up a session-capable Secp256r1 root authority", async () => {
    setupHappyPath();
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;
    await client.passkey.createAccount({
      credential: { credentialId: new Uint8Array([1]), publicKeyBytes: pub, rpId: "t" },
      authorities: ["session"],
    });
    expect(authorityKindsAdded).toEqual(["session"]);
  });

  it("pins one sponsor fee payer for the whole flow (fee payer fetched once)", async () => {
    const { feePayerCallCount } = setupHappyPath({
      rotateFeePayerAfterFirstCall: true,
    });
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;
    const { account, signature } = await client.passkey.createAccount({
      credential: { credentialId: new Uint8Array([1]), publicKeyBytes: pub, rpId: "t" },
      authorities: ["session"],
    });
    // Fee-payer cache + parallel fetch — a single account.create call should
    // resolve exactly one sponsor address (no rotation observed downstream).
    expect(feePayerCallCount()).toBe(1);
    expect(lastWithCreateArgs.payer).toBe(TEST_FEE_PAYER);
    expect(account.address).toBeDefined();
    expect(signature).toBe(TEST_SIGNATURE);
  });
});

// =========================================================================
// Direct-only authority (replaces buildCreateDirectPasskeyWalletTx behaviour).
// =========================================================================
describe("client.passkey.createAccount({authorities:['direct']})", () => {
  it("wires up a non-session (direct) Secp256r1 root authority and uses the sponsor as ix payer", async () => {
    setupHappyPath();
    const client = makeClient();
    const pub = testPasskeyKeypair().publicKey;
    const walletId = new Uint8Array(32).fill(9);
    const { account } = await client.passkey.createAccount({
      credential: { credentialId: new Uint8Array([1]), publicKeyBytes: pub, rpId: "t" },
      authorities: ["direct"],
      walletId,
    });
    expect(authorityKindsAdded).toEqual(["direct"]);
    expect(lastWithCreateArgs.payer).toBe(TEST_FEE_PAYER);
    // Same swig-pda derivation invariant — the walletId echoes into the
    // wallet address through the findSwigPda stub.
    const expected = getAddressDecoder().decode(
      (() => {
        const b = new Uint8Array(32);
        b.set(walletId.subarray(0, 32));
        return b;
      })(),
    );
    expect(account.address).toBe(expected);
  });
});
