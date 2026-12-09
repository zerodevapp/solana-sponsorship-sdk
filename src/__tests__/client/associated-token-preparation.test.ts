import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { AccountRole, address, generateKeyPairSigner, getAddressEncoder, getProgramDerivedAddress, getTransactionDecoder, type Address, type KeyPairSigner } from "@solana/kit";
import { findAssociatedTokenPda, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { buildAssociatedTokenAccountInstructions, createZeroDevSponsorClient } from "../../index.js";
import { installFetchHarness, type HarnessHandle } from "./helpers.js";

const TOKEN_2022 = address("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const MINT = address("SysvarC1ock11111111111111111111111111111111");
const NATIVE_2022 = address("9pan9bMn5HatX4EJdBwg9VgCa7Uz5HL8N1m5D3NdXejP");
let wallet: KeyPairSigner;
let recipient: KeyPairSigner;
let sponsor: Address;
let harness: HarnessHandle;

function makeClient(options: { existingProgram?: Address; feePayers?: Address[]; configuredSponsor?: () => Address } = {}) {
  const getConfiguredSponsor = options.configuredSponsor;
  harness = installFetchHarness({
    feePayer: sponsor,
    feePayers: options.feePayers,
    accountInfoOwner: options.existingProgram,
    onSponsorshipRequest: getConfiguredSponsor
      ? (_count, params, id) => {
          const wire = Uint8Array.from(atob((params as string[])[0]), (character) => character.charCodeAt(0));
          const transaction = getTransactionDecoder().decode(wire);
          const transactionFeePayer = Object.keys(transaction.signatures)[0];
          const configuredSponsor = getConfiguredSponsor();
          const ownerSigned = wire[0] >= 2 && wire.slice(65, 129).some((byte) => byte !== 0);
          return new Response(JSON.stringify({
            jsonrpc: "2.0",
            id,
            ...(transactionFeePayer === configuredSponsor && ownerSigned
              ? { result: { signature: "1".repeat(64), feePayer: configuredSponsor } }
              : { error: { code: -32602, message: transactionFeePayer !== configuredSponsor ? "Fee payer must be the configured sponsor" : "Owner signature is required" } }),
          }));
        }
      : undefined,
  });
  return createZeroDevSponsorClient({ projectId: "abc", network: "devnet" });
}

beforeEach(async () => {
  wallet = await generateKeyPairSigner();
  recipient = await generateKeyPairSigner();
  sponsor = (await generateKeyPairSigner()).address;
});
afterEach(() => harness?.restore());

describe("buildAssociatedTokenAccountInstructions", () => {
  it("creates a third-party legacy ATA with the payer wallet signature and fee-only sponsorship", async () => {
    const client = makeClient();
    const result = await buildAssociatedTokenAccountInstructions({ client, owner: recipient.address, wallet, mint: MINT });
    const [expectedAta] = await findAssociatedTokenPda({ owner: recipient.address, mint: MINT, tokenProgram: TOKEN_PROGRAM_ADDRESS });
    expect(result.kind).toBe("wallet-funded");
    if (result.kind !== "wallet-funded") return;
    expect(result.ataAddress).toBe(expectedAta);
    expect("signers" in result.sendParams).toBe(false);
    expect(result.sendParams.instructions).toHaveLength(1);
    expect(result.sendParams.instructions[0].data?.[0]).toBe(0);
    expect(result.sendParams.instructions[0].accounts?.[0]?.address).toBe(wallet.address);
    expect(result.sendParams.instructions[0].accounts?.[0]?.role).toBe(AccountRole.WRITABLE_SIGNER);
    expect(result.sendParams.instructions[0].accounts?.[2]?.address).toBe(recipient.address);
    expect("feePayer" in result.sendParams).toBe(false);
    expect(harness.countCalls("zd_getFeePayer")).toBe(0);
    await client.sponsorAndSend({ ...result.sendParams, confirm: false });
    const request = harness.calls.find((call) => call.method === "zd_sponsorSolanaTransaction");
    const wire = Uint8Array.from(atob((request?.params as string[])[0]), (character) => character.charCodeAt(0));
    expect(wire[0]).toBe(2);
    expect(wire.slice(1, 65).every((byte) => byte === 0)).toBe(true);
    expect(wire.slice(65, 129).some((byte) => byte !== 0)).toBe(true);
    expect(harness.countCalls("zd_getFeePayer")).toBe(1);
  });

  it("wallet-funds a third-party Token-2022 ATA when its owner cannot sign", async () => {
    const result = await buildAssociatedTokenAccountInstructions({ client: makeClient(), owner: recipient.address, wallet, mint: MINT, tokenProgram: TOKEN_2022 });
    expect(result.kind).toBe("wallet-funded");
    if (result.kind !== "wallet-funded") return;
    expect(result.sendParams.instructions).toHaveLength(1);
    expect(result.sendParams.instructions[0].data?.[0]).toBe(0);
    expect(result.sendParams.instructions[0].accounts?.[0]?.address).toBe(wallet.address);
    expect(result.sendParams.instructions[0].accounts?.[2]?.address).toBe(recipient.address);
    expect("signers" in result.sendParams).toBe(false);
  });

  it("sponsors Token-2022 Create only with adjacent owner-signed exact CloseAccount lock", async () => {
    const result = await buildAssociatedTokenAccountInstructions({ client: makeClient(), owner: recipient.address, ownerSigner: recipient, wallet, mint: MINT, tokenProgram: TOKEN_2022 });
    expect(result.kind).toBe("sponsored");
    if (result.kind !== "sponsored") return;
    const [create, lock] = result.sendParams.instructions;
    expect(result.sendParams.feePayer).toBe(sponsor);
    expect("signers" in result.sendParams).toBe(false);
    expect(create.data?.length).toBe(1);
    expect(create.data?.[0]).toBe(0);
    expect(create.accounts?.[0]).toEqual({ address: sponsor, role: AccountRole.WRITABLE_SIGNER });
    expect(create.accounts?.[1]?.address).toBe(result.ataAddress);
    expect(create.accounts?.[2]?.address).toBe(recipient.address);
    expect(create.accounts?.[5]?.address).toBe(TOKEN_2022);
    expect(lock.programAddress).toBe(TOKEN_2022);
    expect(lock.accounts?.[0]?.address).toBe(result.ataAddress);
    expect(lock.accounts?.[1]?.address).toBe(recipient.address);
    expect(lock.accounts?.[1]?.role).toBe(AccountRole.READONLY_SIGNER);
    expect(lock.accounts?.some((account) => account.address === sponsor)).toBe(false);
    expect(Array.from(lock.data ?? [])).toEqual([6, 3, 1, ...getAddressEncoder().encode(sponsor)]);
  });

  it("uses the payer wallet as lock signer when it owns the ATA", async () => {
    const result = await buildAssociatedTokenAccountInstructions({ client: makeClient(), owner: wallet.address, wallet, mint: MINT, tokenProgram: TOKEN_2022 });
    expect(result.kind).toBe("sponsored");
    if (result.kind !== "sponsored") return;
    expect("signers" in result.sendParams).toBe(false);
  });

  it("wallet-funds a PDA owner's ATA without manufacturing a PDA lock signature", async () => {
    const [owner] = await getProgramDerivedAddress({ programAddress: TOKEN_2022, seeds: [new Uint8Array([7])] });
    const result = await buildAssociatedTokenAccountInstructions({ client: makeClient(), owner, wallet, mint: MINT, tokenProgram: TOKEN_2022 });
    const [expectedAta] = await findAssociatedTokenPda({ owner, mint: MINT, tokenProgram: TOKEN_2022 });
    expect(result.kind).toBe("wallet-funded");
    if (result.kind !== "wallet-funded") return;
    expect(result.ataAddress).toBe(expectedAta);
    expect(result.sendParams.instructions[0].accounts?.[2]?.address).toBe(owner);
  });

  it("wallet-funds a native Token-2022 ATA even when its owner signs", async () => {
    const result = await buildAssociatedTokenAccountInstructions({ client: makeClient(), owner: recipient.address, ownerSigner: recipient, wallet, mint: NATIVE_2022, tokenProgram: TOKEN_2022 });
    expect(result.kind).toBe("wallet-funded");
    if (result.kind !== "wallet-funded") return;
    expect(result.sendParams.instructions).toHaveLength(1);
    expect("signers" in result.sendParams).toBe(false);
  });

  it("wallet-funds a legacy native mint under Token-2022 because the server excludes both native mints", async () => {
    const legacyNative = address("So11111111111111111111111111111111111111112");
    const result = await buildAssociatedTokenAccountInstructions({ client: makeClient(), owner: recipient.address, ownerSigner: recipient, wallet, mint: legacyNative, tokenProgram: TOKEN_2022 });
    expect(result.kind).toBe("wallet-funded");
    if (result.kind !== "wallet-funded") return;
    expect(result.sendParams.instructions).toHaveLength(1);
    expect("signers" in result.sendParams).toBe(false);
  });

  it("returns an existing third-party ATA without requesting a sponsor", async () => {
    const result = await buildAssociatedTokenAccountInstructions({ client: makeClient({ existingProgram: TOKEN_2022 }), owner: recipient.address, wallet, mint: MINT, tokenProgram: TOKEN_2022 });
    expect(result.kind).toBe("existing");
    expect(result.sendParams).toBeNull();
    expect(harness.countCalls("zd_getFeePayer")).toBe(0);
  });

  it("rejects a stale pair after rotation and succeeds after refreshing and rebuilding", async () => {
    const rotated = (await generateKeyPairSigner()).address;
    let configuredSponsor = sponsor;
    const client = makeClient({ feePayers: [sponsor, rotated], configuredSponsor: () => configuredSponsor });
    const first = await buildAssociatedTokenAccountInstructions({ client, owner: recipient.address, ownerSigner: recipient, wallet, mint: MINT, tokenProgram: TOKEN_2022 });
    expect(first.kind).toBe("sponsored");
    if (first.kind !== "sponsored") return;
    expect(first.sendParams.feePayer).toBe(sponsor);
    configuredSponsor = rotated;
    await expect(client.sponsorAndSend({ ...first.sendParams, confirm: false })).rejects.toThrow("Fee payer must be the configured sponsor");
    expect(harness.countCalls("zd_sponsorSolanaTransaction")).toBe(1);
    client.invalidateFeePayer();
    const rebuilt = await buildAssociatedTokenAccountInstructions({ client, owner: recipient.address, ownerSigner: recipient, wallet, mint: MINT, tokenProgram: TOKEN_2022 });
    expect(rebuilt.kind).toBe("sponsored");
    if (rebuilt.kind !== "sponsored") return;
    expect(rebuilt.sendParams.feePayer).toBe(rotated);
    expect(rebuilt.sendParams.instructions[0].accounts?.[0]?.address).toBe(rotated);
    expect(Array.from(rebuilt.sendParams.instructions[1].data ?? [])).toEqual([6, 3, 1, ...getAddressEncoder().encode(rotated)]);
    const sent = await client.sponsorAndSend({ ...rebuilt.sendParams, confirm: false });
    expect(sent.feePayer).toBe(rotated);
    expect(harness.countCalls("zd_sponsorSolanaTransaction")).toBe(2);
  });
});
