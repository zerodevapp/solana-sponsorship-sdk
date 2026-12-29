import { expect, test } from "bun:test";
import {
  address,
  compileTransactionMessage,
  createNoopSigner,
  getAddressEncoder,
  type Address,
  type Rpc,
  type SolanaRpcApi,
} from "@solana/kit";
import {
  getCreateAssociatedTokenIdempotentInstruction,
  getTransferCheckedInstruction,
} from "@solana-program/token";
import { ROUTE_LOOKUP_TABLE, USDC_MINT } from "../../funding/jupiter.js";
import {
  InsufficientNativeFunding,
  loadQualifiedPoolAccounts,
  qualifyNativeSwap,
  UnsupportedNativeFundingRoute,
  type NativeSwapRequest,
} from "../../funding/native-swap.js";
import { buildSponsoredTransactionMessage } from "../../transaction-message.js";
import shared from "./fixtures/shared-native.json";

const wallet = address(shared.swapInstruction.accounts[1].pubkey);
const source = address(shared.swapInstruction.accounts[2].pubkey);
const walletWsolAta = address(shared.setupInstructions[0].accounts[1].pubkey);
const feePayer = address("6rvRe2ed2WUvxMAr9B7PbVMAoUcYD8CRduqrWpyaiCc6");
const recipient = address("79BV9xKLM7MqgypKu8koXwwXnxsFsQmTPjr6QJKnJogQ");
const recipientAta = address("GbQinhoQXLjcdDNFCtRmW8s739CYu3JSekarQVYfEtGt");
const signer = createNoopSigner(wallet);
const lookupAddresses = Object.values(
  shared.addressesByLookupTableAddress,
)[0].map((key) => address(key));
const view = { walletWsolAta, lookupAddresses };

const request: NativeSwapRequest = {
  wallet,
  source,
  rawAmount: 180_000n,
  feePayer,
  mint: USDC_MINT,
  businessSource: source,
  businessAmount: 1_000_000n,
  sourceBalance: 1_180_000n,
  minimumOutput: 3_016_434n,
  retainedInstructions: [
    getCreateAssociatedTokenIdempotentInstruction({
      payer: signer,
      owner: recipient,
      ata: recipientAta,
      mint: USDC_MINT,
    }),
    getTransferCheckedInstruction({
      source,
      mint: USDC_MINT,
      destination: recipientAta,
      authority: signer,
      amount: 1_000_000n,
      decimals: 6,
    }),
  ],
};

test("qualifies the encoded ExactIn minimum with downward rounding and exact token reservation", () => {
  const swap = qualifyNativeSwap(shared, request, view);
  expect(swap.rawAmount).toBe(180_000n);
  expect(swap.expectedOutput).toBe(3_031_592n);
  expect(swap.minimumOutput).toBe(3_016_434n);
  expect(swap.addressLookupTables).toEqual({ [ROUTE_LOOKUP_TABLE]: lookupAddresses });
  expect(() =>
    qualifyNativeSwap(shared, { ...request, minimumOutput: 3_016_435n }, view),
  ).toThrow(InsufficientNativeFunding);
  expect(() =>
    qualifyNativeSwap(shared, { ...request, sourceBalance: 1_179_999n }, view),
  ).toThrow(InsufficientNativeFunding);
  expect(() =>
    qualifyNativeSwap(
      shared,
      { ...request, businessSource: recipientAta },
      view,
    ),
  ).toThrow(UnsupportedNativeFundingRoute);
});

test("compiles only the allowed route lookup roles with the business transfer", () => {
  const swap = qualifyNativeSwap(shared, request, view);
  const message = buildSponsoredTransactionMessage({
    instructions: [swap.instruction, ...request.retainedInstructions],
    addressLookupTables: swap.addressLookupTables,
    feePayer,
    latestBlockhash: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 100n },
  });
  const compiled = compileTransactionMessage(message);
  expect(compiled.staticAccounts[0]).toBe(feePayer);
  expect(compiled.header.numSignerAccounts).toBe(2);
  expect(compiled.staticAccounts).not.toContain(walletWsolAta);
  expect(compiled.addressTableLookups).toEqual([
    {
      lookupTableAddress: ROUTE_LOOKUP_TABLE,
      writableIndices: [239, 240, 233],
      readableIndices: [115, 237, 2, 241],
    },
  ]);
});

const programHeaders = [
  ["AgAAADAPUGBbvrcwh4nmwPvj5KNgIENvbqDK2oAmDbRv9mCE", 36n],
  ["AwAAAPUp3RwAAAAAAbEe+teWj6Z0MSjxc2hlsqQaHI6/h5QpWLZN6DqDii95", 2_189_837n],
  ["AgAAALCj2NteOsPf+tyRpPc+hRFSbDKg2sRwo9znup2STWeS", 36n],
  ["AwAAACiXPxsAAAAAAezGza8ikrL73BJf2nvfj0M3epeaxgn4Is0mUqub30T8", 10_485_760n],
  ["AgAAACfxkLHTr5i4znFMROjK3/n4/EXLjl+sQgLv+BENl903", 36n],
  ["AwAAAICiABkAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", 108_645n],
] as const;

function mockRpc({
  changedDeployment = false,
  deactivatedTable = false,
} = {}): Rpc<SolanaRpcApi> {
  const encoder = getAddressEncoder();
  const lookupMetadata = Buffer.alloc(56);
  lookupMetadata.writeUInt32LE(1, 0);
  lookupMetadata.writeBigUInt64LE(deactivatedTable ? 0n : (1n << 64n) - 1n, 4);
  const table = Buffer.concat([
    lookupMetadata,
    ...lookupAddresses.map((key) => Buffer.from(encoder.encode(key))),
  ]);
  const programAccounts = programHeaders.map(([header, space], index) => {
    const bytes = Buffer.from(header, "base64");
    if (index === 1 && changedDeployment)
      bytes.writeBigUInt64LE(487_374_180n, 4);
    return {
      data: [bytes.toString("base64"), "base64"],
      space,
      executable: index % 2 === 0,
      owner: "BPFLoaderUpgradeab1e11111111111111111111111",
    };
  });
  return {
    getMultipleAccounts: (
      keys: Address[],
      config: {
        commitment: string;
        dataSlice?: { offset: number; length: number };
      },
    ) => ({
      send: async () => {
        expect(config.commitment).toBe("finalized");
        if (keys.length === 1) {
          expect(keys).toEqual([ROUTE_LOOKUP_TABLE]);
          return {
            context: { slot: 487_374_180n },
            value: [
              {
                executable: false,
                owner: "AddressLookupTab1e1111111111111111111111111",
                data: [table.toString("base64"), "base64"],
              },
            ],
          };
        }
        if (keys.length === 3) {
          expect(config.dataSlice).toBeUndefined();
          return { context: { slot: 487_374_180n }, value: programAccounts.filter((_, index) => index % 2 === 1) };
        }
        expect(keys).toHaveLength(6);
        expect(config.dataSlice).toEqual({ offset: 0, length: 45 });
        return { context: { slot: 487_374_180n }, value: programAccounts };
      },
    }),
  } as unknown as Rpc<SolanaRpcApi>;
}

test("rejects truncated fingerprints even when finalized deployment headers and ALT match", async () => {
  await expect(loadQualifiedPoolAccounts(mockRpc(), request)).rejects.toThrow("program fingerprint has invalid data");
  await expect(
    loadQualifiedPoolAccounts(mockRpc({ changedDeployment: true }), request),
  ).rejects.toThrow(UnsupportedNativeFundingRoute);
  await expect(
    loadQualifiedPoolAccounts(mockRpc({ deactivatedTable: true }), request),
  ).rejects.toThrow(UnsupportedNativeFundingRoute);
});
