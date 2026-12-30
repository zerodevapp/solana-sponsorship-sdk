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
import {
  DEFAULT_WALLET_SIGNATURE,
  HARNESS_DEPOSIT_ADDRESS,
  HARNESS_SWIG_PROGRAM,
  installFetchHarness,
  type HarnessHandle,
} from "./helpers";

const DEPOSIT_ADDR = HARNESS_DEPOSIT_ADDRESS;
const SWIG_PROGRAM = HARNESS_SWIG_PROGRAM;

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

import { attachAccount, type PasskeyAccount } from "../../client/account";
import { createZeroDevSponsorClient } from "../../client";
import type {
  PasskeySigner,
  PasskeyWallet,
  SessionKey,
} from "../../passkey/types";

const TEST_SIGNATURE = DEFAULT_WALLET_SIGNATURE;
const WALLET_ADDR = address("So11111111111111111111111111111111111111112");
const MINT = address("So11111111111111111111111111111111111111112");
const RECIPIENT = address("SysvarS1otHashes111111111111111111111111111");
let TEST_FEE_PAYER: Address;
let harness: HarnessHandle | undefined;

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

function swigInstruction(
  accounts: IInstruction["accounts"] = [],
): IInstruction {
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

function setupHappyPath(opts: { currentSlot?: number } = {}) {
  harness = installFetchHarness({
    feePayer: TEST_FEE_PAYER,
    currentSlot: opts.currentSlot ?? 100,
  });
  return harness;
}

function makeClient() {
  return createZeroDevSponsorClient({
    projectId: "abc",
    network: "devnet",
    sponsorshipMode: "legacy-broadcast",
  });
}

async function setupTransferTokenTest() {
  const h = setupHappyPath();
  const session = await makeSession();
  returnedSignInstructions = [signerInstruction(session.signer.address)];
  const account = await attachAccount({
    wallet: makeWallet(),
    client: makeClient(),
  });
  return { account, session, harness: h };
}

async function transferWithSession(
  account: PasskeyAccount,
  session: SessionKey,
  opts: {
    amount?: bigint;
    decimals?: number;
    tokenProgram?: Address;
  } = {},
) {
  return account.transferToken({
    mint: MINT,
    to: RECIPIENT,
    amount: opts.amount ?? 1n,
    decimals: opts.decimals ?? 6,
    signWith: session,
    confirm: false,
    ...(opts.tokenProgram ? { tokenProgram: opts.tokenProgram } : {}),
  });
}

function forwardedInnerIxs(): [IInstruction, IInstruction] {
  expect(lastForwardedInnerIxs).toHaveLength(2);
  return lastForwardedInnerIxs as [IInstruction, IInstruction];
}

function lastRoleId(): number {
  const [, roleId] = getSignInstructionsArgs as [
    unknown,
    number,
    unknown[],
    boolean,
    unknown,
  ];
  return roleId;
}

beforeEach(async () => {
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
  harness?.restore();
  harness = undefined;
});

describe("account.transferToken", () => {
  it("builds [createAssociatedTokenIdempotent, transferChecked] inner ixs and broadcasts through the sponsor", async () => {
    const { account, session, harness: h } = await setupTransferTokenTest();

    const result = await transferWithSession(account, session, {
      amount: 1_000_000n,
    });

    const [createIx, transferIx] = forwardedInnerIxs();
    expect(createIx.programAddress).toBe(ASSOCIATED_TOKEN_PROGRAM_ADDRESS);
    expect(transferIx.programAddress).toBe(TOKEN_PROGRAM_ADDRESS);
    expect(h.countCalls("zd_sponsorSolanaTransaction")).toBe(1);
    expect(result.signature).toBe(TEST_SIGNATURE);
  });

  it("derives the source token account from (mint, depositAddress) — NOT depositAddress itself", async () => {
    const { account, session } = await setupTransferTokenTest();

    await transferWithSession(account, session);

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

    const [, transferIx] = forwardedInnerIxs();
    expect(transferIx.accounts?.[0]?.address).toBe(expectedSourceAta);
    expect(transferIx.accounts?.[0]?.address).not.toBe(account.depositAddress);
    expect(transferIx.accounts?.[1]?.address).toBe(MINT);
    expect(transferIx.accounts?.[2]?.address).toBe(expectedDestAta);
    expect(transferIx.accounts?.[3]?.address).toBe(account.depositAddress);
    expect(transferIx.accounts?.[3]?.role).toBe(AccountRole.READONLY_SIGNER);
  });

  it("encodes decimals + amount on the TransferChecked instruction data", async () => {
    const { account, session } = await setupTransferTokenTest();

    await transferWithSession(account, session, { amount: 1_000_000n });

    const [, transferIx] = forwardedInnerIxs();
    expect(transferIx.data?.length).toBe(10);
    expect(transferIx.data?.[0]).toBe(12);
    expect(transferIx.data?.[9]).toBe(6);
  });

  it("targets the destination ATA in the createAssociatedTokenIdempotent ix", async () => {
    const { account, session } = await setupTransferTokenTest();

    await transferWithSession(account, session);

    const [expectedDestAta] = await findAssociatedTokenPda({
      mint: MINT,
      owner: RECIPIENT,
      tokenProgram: TOKEN_PROGRAM_ADDRESS,
    });

    const [createIx] = forwardedInnerIxs();
    expect(createIx.accounts?.[0]?.address).toBe(TEST_FEE_PAYER);
    expect(createIx.accounts?.[0]?.role).toBe(AccountRole.WRITABLE_SIGNER);
    expect(createIx.accounts?.[1]?.address).toBe(expectedDestAta);
    expect(createIx.accounts?.[2]?.address).toBe(RECIPIENT);
    expect(createIx.accounts?.[3]?.address).toBe(MINT);
    expect(createIx.accounts?.[5]?.address).toBe(TOKEN_PROGRAM_ADDRESS);
  });

  it("honors tokenProgram override (Token-2022) for ATA derivation and TransferChecked program", async () => {
    const { account, session } = await setupTransferTokenTest();

    const tokenProgram2022 = address(
      "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
    );

    await transferWithSession(account, session, {
      tokenProgram: tokenProgram2022,
    });

    const [, transferIx] = forwardedInnerIxs();
    expect(transferIx.programAddress).toBe(tokenProgram2022);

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

    expect(lastRoleId()).toBe(8);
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

    expect(lastRoleId()).toBe(11);
    expect(result.signature).toBe(TEST_SIGNATURE);
  });
});
