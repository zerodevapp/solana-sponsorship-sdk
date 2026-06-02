import { describe, it, expect, mock } from "bun:test";
import { address, getAddressDecoder, type Address } from "@solana/kit";
import {
  createSecp256r1AuthorityInfo,
  createSecp256r1SessionAuthorityInfo,
} from "@swig-wallet/lib";

// Bun's `mock.module` is process-global and leaks across test files
// (see comment in `passkey/wallet-with-session.test.ts`). The minimum
// surface other test files import from `@swig-wallet/kit` is mirrored
// below so this spike's mock is a no-op for siblings that don't touch
// the multi-authority builder. The actual spike assertion only relies
// on `getCreateSwigWithMultipleAuthoritiesInstructionContextBuilder`.
mock.module("@swig-wallet/kit", () => ({
  // ── The shape under test ─────────────────────────────────────────────
  // Document what we EXPECT the upstream API to look like. If this mock
  // shape diverges from the real export when the implementation tasks
  // start, we update both at once.
  getCreateSwigWithMultipleAuthoritiesInstructionContextBuilder:
    async (args: {
      payer: unknown;
      id: Uint8Array;
      authorityInfosWithActions: Array<{
        authorityInfo: unknown;
        actions: unknown;
      }>;
    }) => {
      return {
        instruction: {
          programAddress: address("swigypWHEksbC64pWKwah1WTeh9JXwx8H1rJHLdbQMB"),
          accounts: [],
          data: new Uint8Array([0x11, args.authorityInfosWithActions.length]),
        },
        swigAccountAddress: address(
          "BGqu3eRPFsBoo7iWb91PiTaTUuCKAFwLpapxYG7TTzhT",
        ),
      };
    },

  // ── Inert stubs for the rest of the surface (leak-safety only) ──────
  get SWIG_PROGRAM_ADDRESS() {
    return address("swigypWHEksbC64pWKwah1WTeh9JXwx8H1rJHLdbQMB");
  },
  fetchSwig: async () => ({
    findRolesByAuthorityAddress: () => [],
    findRoleBySessionKey: () => null,
  }),
  findSwigPda: async (walletId: Uint8Array) => {
    const bytes = new Uint8Array(32);
    bytes.set(walletId.subarray(0, 32));
    return getAddressDecoder().decode(bytes);
  },
  getSwigWalletAddress: async (_swig: unknown) =>
    address("SysvarRent111111111111111111111111111111111") as Address,
  getCreateSwigInstruction: async () => ({
    programAddress: address("swigypWHEksbC64pWKwah1WTeh9JXwx8H1rJHLdbQMB"),
    accounts: [],
    data: new Uint8Array([0xee]),
  }),
  getSignInstructions: async () => [],
  getCreateSessionInstructions: async () => [
    {
      programAddress: address("swigypWHEksbC64pWKwah1WTeh9JXwx8H1rJHLdbQMB"),
      accounts: [],
      data: new Uint8Array([0xcd]),
    },
  ],
  // Inert stub added so this mock (which bun installs process-globally)
  // doesn't break sibling tests that destructure
  // `AddMultipleAuthoritiesInstructionBuilder` at module load time.
  AddMultipleAuthoritiesInstructionBuilder: {
    withCreateSwigInstruction: () => ({
      addAuthority() {
        return this;
      },
      getInstructions: async () => [],
    }),
  },
}));

import { MAX_SESSION_SLOTS } from "../passkey/constants.js";
import { testPasskeyKeypair } from "./passkey/helpers";

describe("U1 spike: multi-authority swig", () => {
  it("builder accepts two secp256r1 authority infos for the same pubkey", async () => {
    // Real compressed-P256 pubkey (33 bytes, 0x02/0x03 prefix). The
    // upstream `createSecp256r1AuthorityInfo` validates the prefix at
    // runtime, so we cannot use an arbitrary `Uint8Array(33).fill(...)`.
    const pubkey = testPasskeyKeypair().publicKey;
    const direct = createSecp256r1AuthorityInfo(pubkey);
    const session = createSecp256r1SessionAuthorityInfo(
      pubkey,
      MAX_SESSION_SLOTS,
    );

    expect(direct).toBeDefined();
    expect(session).toBeDefined();

    // Building both into one context must not throw.
    const { getCreateSwigWithMultipleAuthoritiesInstructionContextBuilder } =
      await import("@swig-wallet/kit");
    const result =
      await (getCreateSwigWithMultipleAuthoritiesInstructionContextBuilder as unknown as (
        args: {
          payer: unknown;
          id: Uint8Array;
          authorityInfosWithActions: Array<{
            authorityInfo: unknown;
            actions: unknown;
          }>;
        },
      ) => Promise<{
        instruction: { data: Uint8Array };
        swigAccountAddress: unknown;
      }>)({
        payer: address("FeePayer11111111111111111111111111111111111"),
        id: new Uint8Array(32).fill(1),
        authorityInfosWithActions: [
          { authorityInfo: direct, actions: { all: true } },
          { authorityInfo: session, actions: { all: true } },
        ],
      });
    expect(result.instruction.data[1]).toBe(2); // both authorities included
  });
});
