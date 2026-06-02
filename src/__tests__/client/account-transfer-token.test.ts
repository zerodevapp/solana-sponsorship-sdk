import { describe, it, expect, beforeEach, afterEach, mock } from "bun:test";
import {
  AccountRole,
  address,
  type Address,
  generateKeyPairSigner,
  type IInstruction,
} from "@solana/kit";
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  findAssociatedTokenPda,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token";

// =========================================================================
// Module-level stubs for @swig-wallet/kit. Mirrors the boilerplate in
// account-send.test.ts so the swig sign-CPI wrapping is exercised end-to-end
// without standing up a real swig program.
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
let returnedSignInstructions: IInstruction[];
// Mirror of the inner instructions passed to swig.getSignInstructions; the
// swig-CPI wrapper is opaque to the wire-format assertions but the inner
// ixs are exactly what `transferToken` builds, so they're what we inspect.
let lastForwardedInnerIxs: IInstruction[] = [];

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
      innerIxs: IInstruction[],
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
      lastForwardedInnerIxs = innerIxs;
      return returnedSignInstructions;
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
const MINT = address("So11111111111111111111111111111111111111112");
const RECIPIENT = address("SysvarS1otHashes111111111111111111111111111");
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

function swigInstruction(accounts: IInstruction["accounts"] = []): IInstruction {
  return {
    programAddress: SWIG_PROGRAM,
    accounts,
    data: new Uint8Array([0xab]),
  };
}

function signerInstruction(signer: Address): IInstruction {
  return swigInstruction([
    { address: signer, role: AccountRole.READONLY_SIGNER },
  ]);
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
  stubSwig = {
    findRoleBySessionKey: () => ({ id: 7, isSessionBased: () => true }),
    findRolesByAuthorityAddress: () => [],
    findRolesByEd25519SignerPk: () => [],
  };
  getSignInstructionsArgs = [];
  returnedSignInstructions = [swigInstruction()];
  lastForwardedInnerIxs = [];
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("account.transferToken", () => {
  it("is exposed on PasskeyAccount", async () => {
    setupHappyPath();
    const client = makeClient();
    const account = await attachAccount({
      wallet: makeWallet(),
      client,
    });

    expect(typeof account.transferToken).toBe("function");
  });

  it("builds [createAssociatedTokenIdempotent, transferChecked] inner ixs and broadcasts through the sponsor", async () => {
    const { calls } = setupHappyPath();
    const client = makeClient();
    const session = await makeSession();
    returnedSignInstructions = [signerInstruction(session.signer.address)];
    const account = await attachAccount({
      wallet: makeWallet(),
      client,
    });

    const result = await account.transferToken({
      mint: MINT,
      to: RECIPIENT,
      amount: 1_000_000n,
      decimals: 6,
      signWith: session,
      confirm: false,
    });

    // Two inner ixs: ATA-create-idempotent prelude, then transferChecked.
    expect(lastForwardedInnerIxs).toHaveLength(2);

    const [createIx, transferIx] = lastForwardedInnerIxs;
    expect(createIx.programAddress).toBe(ASSOCIATED_TOKEN_PROGRAM_ADDRESS);
    expect(transferIx.programAddress).toBe(TOKEN_PROGRAM_ADDRESS);

    // Sponsor broadcast actually happened.
    const sponsorCall = calls.find(
      (c) => c.method === "zd_sponsorSolanaTransaction",
    );
    expect(sponsorCall).toBeDefined();
    expect(result.signature).toBe(TEST_SIGNATURE);
  });

  it("derives the source token account from (mint, depositAddress) — NOT depositAddress itself", async () => {
    setupHappyPath();
    const client = makeClient();
    const session = await makeSession();
    returnedSignInstructions = [signerInstruction(session.signer.address)];
    const account = await attachAccount({
      wallet: makeWallet(),
      client,
    });

    await account.transferToken({
      mint: MINT,
      to: RECIPIENT,
      amount: 1n,
      decimals: 6,
      signWith: session,
      confirm: false,
    });

    const [expectedSourceAta] = await findAssociatedTokenPda({
      mint: MINT,
      owner: account.depositAddress!,
      tokenProgram: TOKEN_PROGRAM_ADDRESS,
    });
    const [expectedDestAta] = await findAssociatedTokenPda({
      mint: MINT,
      owner: RECIPIENT,
      tokenProgram: TOKEN_PROGRAM_ADDRESS,
    });

    const [, transferIx] = lastForwardedInnerIxs;
    // TransferChecked account layout: [source, mint, destination, authority]
    expect(transferIx.accounts?.[0]?.address).toBe(expectedSourceAta);
    expect(transferIx.accounts?.[0]?.address).not.toBe(account.depositAddress);
    expect(transferIx.accounts?.[1]?.address).toBe(MINT);
    expect(transferIx.accounts?.[2]?.address).toBe(expectedDestAta);
    // Authority is the deposit address — swig signV1 CPI satisfies the
    // signer requirement at runtime.
    expect(transferIx.accounts?.[3]?.address).toBe(account.depositAddress);
    expect(transferIx.accounts?.[3]?.role).toBe(AccountRole.READONLY_SIGNER);
  });

  it("encodes decimals + amount on the TransferChecked instruction data", async () => {
    setupHappyPath();
    const client = makeClient();
    const session = await makeSession();
    returnedSignInstructions = [signerInstruction(session.signer.address)];
    const account = await attachAccount({
      wallet: makeWallet(),
      client,
    });

    await account.transferToken({
      mint: MINT,
      to: RECIPIENT,
      amount: 1_000_000n,
      decimals: 6,
      signWith: session,
      confirm: false,
    });

    const [, transferIx] = lastForwardedInnerIxs;
    // TransferChecked: discriminator (1 byte = 12), amount (u64 LE = 8 bytes),
    // decimals (u8 = 1 byte) = 10 bytes total.
    expect(transferIx.data?.length).toBe(10);
    expect(transferIx.data?.[0]).toBe(12); // TRANSFER_CHECKED_DISCRIMINATOR
    expect(transferIx.data?.[9]).toBe(6); // decimals
  });

  it("targets the destination ATA in the createAssociatedTokenIdempotent ix", async () => {
    setupHappyPath();
    const client = makeClient();
    const session = await makeSession();
    returnedSignInstructions = [signerInstruction(session.signer.address)];
    const account = await attachAccount({
      wallet: makeWallet(),
      client,
    });

    await account.transferToken({
      mint: MINT,
      to: RECIPIENT,
      amount: 1n,
      decimals: 6,
      signWith: session,
      confirm: false,
    });

    const [expectedDestAta] = await findAssociatedTokenPda({
      mint: MINT,
      owner: RECIPIENT,
      tokenProgram: TOKEN_PROGRAM_ADDRESS,
    });

    const [createIx] = lastForwardedInnerIxs;
    // CreateAssociatedTokenIdempotent layout:
    //   [payer, ata, owner, mint, systemProgram, tokenProgram]
    expect(createIx.accounts?.[0]?.address).toBe(TEST_FEE_PAYER);
    expect(createIx.accounts?.[0]?.role).toBe(AccountRole.WRITABLE_SIGNER);
    expect(createIx.accounts?.[1]?.address).toBe(expectedDestAta);
    expect(createIx.accounts?.[2]?.address).toBe(RECIPIENT);
    expect(createIx.accounts?.[3]?.address).toBe(MINT);
    expect(createIx.accounts?.[5]?.address).toBe(TOKEN_PROGRAM_ADDRESS);
  });

  it("honors tokenProgram override (Token-2022) for ATA derivation and TransferChecked program", async () => {
    setupHappyPath();
    const client = makeClient();
    const session = await makeSession();
    returnedSignInstructions = [signerInstruction(session.signer.address)];
    const account = await attachAccount({
      wallet: makeWallet(),
      client,
    });

    const tokenProgram2022 = address(
      "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
    );

    await account.transferToken({
      mint: MINT,
      to: RECIPIENT,
      amount: 1n,
      decimals: 6,
      signWith: session,
      confirm: false,
      tokenProgram: tokenProgram2022,
    });

    const [, transferIx] = lastForwardedInnerIxs;
    expect(transferIx.programAddress).toBe(tokenProgram2022);

    // ATA derivation uses the supplied tokenProgram in the seeds.
    const [expectedSourceAta] = await findAssociatedTokenPda({
      mint: MINT,
      owner: account.depositAddress!,
      tokenProgram: tokenProgram2022,
    });
    expect(transferIx.accounts?.[0]?.address).toBe(expectedSourceAta);
  });

  it("routes signWith.kind='passkey' through the same path as transferSol", async () => {
    setupHappyPath();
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
    });

    const result = await account.transferToken({
      mint: MINT,
      to: RECIPIENT,
      amount: 1n,
      decimals: 6,
      signWith: { kind: "passkey", signer: makePasskeySigner() },
      confirm: false,
    });

    const [, roleId] = getSignInstructionsArgs as [
      unknown,
      number,
      unknown[],
      boolean,
      unknown,
    ];
    expect(roleId).toBe(8); // direct passkey role
    expect(result.signature).toBe(TEST_SIGNATURE);
  });

  it("routes signWith.kind='ed25519' through the matching normal role", async () => {
    setupHappyPath();
    const client = makeClient();
    const ed25519Signer = await generateKeyPairSigner();
    returnedSignInstructions = [signerInstruction(ed25519Signer.address)];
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

    const result = await account.transferToken({
      mint: MINT,
      to: RECIPIENT,
      amount: 1n,
      decimals: 6,
      signWith: { kind: "ed25519", signer: ed25519Signer },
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
});
