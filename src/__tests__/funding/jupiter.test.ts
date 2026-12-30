import { describe, expect, test } from "bun:test";
import { AccountRole, address } from "@solana/kit";
import {
  qualifyJupiterNativeSwap,
  ROUTE_LOOKUP_TABLE,
  UnsupportedNativeFundingRoute,
} from "../../funding/jupiter.js";
import shared from "./fixtures/shared-native.json";
import defaultRoute from "./fixtures/default-wsol.json";

const wallet = address(shared.swapInstruction.accounts[1].pubkey);
const source = address(shared.swapInstruction.accounts[2].pubkey);
const feePayer = address("SysvarC1ock11111111111111111111111111111111");
const walletWsolAta = address(shared.setupInstructions[0].accounts[1].pubkey);
const lookupAddresses = Object.values(
  shared.addressesByLookupTableAddress,
)[0].map((key) => address(key));
const view = { walletWsolAta, lookupAddresses };
const request = {
  wallet,
  source,
  feePayer: source,
  rawAmount: 180_000n,
  retainedInstructions: [],
};
const validRequest = {
  ...request,
  feePayer: address("6rvRe2ed2WUvxMAr9B7PbVMAoUcYD8CRduqrWpyaiCc6"),
};

describe("Jupiter native output qualification", () => {
  test("retains the captured swap bytes and exact account ordering", () => {
    const { instruction } = qualifyJupiterNativeSwap(
      shared,
      validRequest,
      view,
    );
    expect(Buffer.from(instruction.data!).toString("base64")).toBe(
      shared.swapInstruction.data,
    );
    expect(
      instruction.accounts?.map(({ address, role }) => ({
        pubkey: String(address),
        isSigner: (role & AccountRole.READONLY_SIGNER) !== 0,
        isWritable: (role & AccountRole.WRITABLE) !== 0,
      })),
    ).toEqual(shared.swapInstruction.accounts);
    expect(
      instruction.accounts?.some((meta) => meta.address === walletWsolAta),
    ).toBe(false);
    expect(instruction.accounts?.[15]).toMatchObject({
      addressIndex: 239,
      lookupTableAddress: ROUTE_LOOKUP_TABLE,
      role: AccountRole.WRITABLE,
    });
  });

  test("accepts the qualified swap with setup and cleanup omitted", () => {
    const {
      setupInstructions: _,
      cleanupInstruction: _cleanup,
      ...route
    } = shared;
    expect(qualifyJupiterNativeSwap(route, validRequest, view).rawAmount).toBe(
      180_000n,
    );
  });

  test("refuses the paired nonshared response", () => {
    expect(() =>
      qualifyJupiterNativeSwap(defaultRoute, validRequest, view),
    ).toThrow(UnsupportedNativeFundingRoute);
  });

  test.each([
    ["discriminator", 0],
    ["shared authority id", 8],
    ["input debit", 9],
    ["router fee", 27],
    ["split plan", 31],
    ["swap variant", 35],
    ["direction", 36],
    ["basis points", 37],
    ["account index", 40],
  ] as const)("refuses a changed %s", (_, offset) => {
    const data = Buffer.from(shared.swapInstruction.data, "base64");
    data[offset] ^= 1;
    const route = {
      ...shared,
      swapInstruction: {
        ...shared.swapInstruction,
        data: data.toString("base64"),
      },
    };
    expect(() => qualifyJupiterNativeSwap(route, validRequest, view)).toThrow(
      UnsupportedNativeFundingRoute,
    );
  });

  test.each([
    [2, "source"],
    [5, "native destination"],
    [15, "pool"],
    [24, "payer"],
  ] as const)(
    "refuses a substituted account at slot %i (%s)",
    (slot, _role) => {
      const route = structuredClone(shared);
      route.swapInstruction.accounts[slot].pubkey = feePayer;
      expect(() => qualifyJupiterNativeSwap(route, validRequest, view)).toThrow(
        UnsupportedNativeFundingRoute,
      );
    },
  );

  test("refuses unexpected setup, cleanup and transaction extras", () => {
    const wrongSetup = structuredClone(shared.setupInstructions);
    wrongSetup[0].accounts[1].pubkey = feePayer;
    for (const changes of [
      { setupInstructions: wrongSetup },
      { cleanupInstruction: { ...shared.cleanupInstruction, data: "Cg==" } },
      { cleanupInstruction: null },
      { tipInstruction: shared.cleanupInstruction },
      { otherInstructions: [shared.cleanupInstruction] },
      { computeBudgetInstructions: [shared.cleanupInstruction] },
      { tokenLedgerInstruction: shared.cleanupInstruction },
      { dynamicSwap: true },
    ]) {
      expect(() =>
        qualifyJupiterNativeSwap({ ...shared, ...changes }, validRequest, view),
      ).toThrow(UnsupportedNativeFundingRoute);
    }
  });

  test("refuses altered ALT entries even when the router reports them", () => {
    const replaced = [...lookupAddresses];
    replaced[239] = feePayer;
    const route = {
      ...shared,
      addressesByLookupTableAddress: { [ROUTE_LOOKUP_TABLE]: replaced },
    };
    expect(() => qualifyJupiterNativeSwap(route, validRequest, view)).toThrow(
      UnsupportedNativeFundingRoute,
    );
    expect(() =>
      qualifyJupiterNativeSwap(route, validRequest, {
        walletWsolAta,
        lookupAddresses: replaced,
      }),
    ).toThrow(UnsupportedNativeFundingRoute);
  });

  test("refuses a sponsor address present in ALT or aliased with the source", () => {
    expect(() =>
      qualifyJupiterNativeSwap(shared, { ...request, feePayer }, view),
    ).toThrow(UnsupportedNativeFundingRoute);
    expect(() => qualifyJupiterNativeSwap(shared, request, view)).toThrow(
      UnsupportedNativeFundingRoute,
    );
  });

  test.each([false, true])(
    "refuses a retained WSOL ATA reference when used as a program: %p",
    (asProgram) => {
      const retainedInstructions = [
        {
          programAddress: asProgram ? walletWsolAta : feePayer,
          accounts: asProgram
            ? []
            : [{ address: walletWsolAta, role: AccountRole.READONLY }],
        },
      ];
      expect(() =>
        qualifyJupiterNativeSwap(
          shared,
          { ...validRequest, retainedInstructions },
          view,
        ),
      ).toThrow(UnsupportedNativeFundingRoute);
    },
  );
});
