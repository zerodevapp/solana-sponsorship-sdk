import { describe, it, expect, beforeEach, mock } from "bun:test";
import { AccountRole, address, type Address } from "@solana/kit";

// Stub @swig-wallet/kit so we can supply a synthetic depositAddress for the
// PDA without standing up a validator.
const DEPOSIT_ADDR = address("SysvarRent111111111111111111111111111111111");
const STUB_SWIG = { id: new Uint8Array(32) };

mock.module("@swig-wallet/kit", () => ({
  fetchSwig: async (_rpc: unknown, _wallet: Address) => STUB_SWIG,
  getSwigWalletAddress: async (_swig: unknown) => DEPOSIT_ADDR,
}));

import { attachAccount } from "../../client/account";
import type { PasskeyWallet } from "../../passkey/types";

const WALLET_ADDR = address("So11111111111111111111111111111111111111112");

function makeWallet(): PasskeyWallet {
  return {
    address: WALLET_ADDR,
    credentialId: new Uint8Array([1, 2, 3]),
    publicKeyBytes: new Uint8Array(33),
  };
}

describe("attachAccount", () => {
  let originalFetch: typeof globalThis.fetch;
  beforeEach(() => {
    originalFetch = globalThis.fetch;
    // attachAccount doesn't hit fetch directly (it goes through the stubbed
    // @swig-wallet/kit), but keep this in case future tests need it.
    void originalFetch;
  });

  it("returns an account whose address equals the wallet's PDA", async () => {
    const account = await attachAccount({
      wallet: makeWallet(),
      solanaRpc: {} as never,
      sponsorshipRpc: {} as never,
    });

    expect(account.address).toBe(WALLET_ADDR);
  });

  it("resolves depositAddress to the swig's inner wallet address (where SOL lives)", async () => {
    const account = await attachAccount({
      wallet: makeWallet(),
      solanaRpc: {} as never,
      sponsorshipRpc: {} as never,
    });

    expect(account.depositAddress).toBe(DEPOSIT_ADDR);
    expect(account.depositAddress).not.toBe(account.address);
  });

  it("transferSol returns an instruction sourced from depositAddress (WRITABLE_SIGNER)", async () => {
    const account = await attachAccount({
      wallet: makeWallet(),
      solanaRpc: {} as never,
      sponsorshipRpc: {} as never,
    });

    const to = address("SysvarS1otHashes111111111111111111111111111");
    const ix = account.transferSol({ to, lamports: 1_000n });

    expect(ix.accounts[0].address).toBe(account.depositAddress);
    expect(ix.accounts[0].role).toBe(AccountRole.WRITABLE_SIGNER);
    expect(ix.accounts[1].address).toBe(to);
  });

  it("exposes the original credential bytes on the account", async () => {
    const wallet = makeWallet();
    const account = await attachAccount({
      wallet,
      solanaRpc: {} as never,
      sponsorshipRpc: {} as never,
    });

    expect(account.credentialId).toBe(wallet.credentialId);
    expect(account.publicKeyBytes).toBe(wallet.publicKeyBytes);
  });
});
