import { address, type Address } from "@solana/kit";
import { p256 } from "@noble/curves/p256";

export const SECP256R1_PRECOMPILE_ID = address(
  "Secp256r1SigVerify1111111111111111111111111",
);
export const SWIG_PROGRAM_ID = address(
  "swigypWHEksbC64pWKwah1WTeh9JXwx8H1rJHLdbQMB",
);
export const SYSTEM_PROGRAM_ID = address("11111111111111111111111111111111");

export function testPasskeyKeypair(seed = 7): {
  publicKey: Uint8Array;
  privateKey: Uint8Array;
} {
  const privateKey = new Uint8Array(32);
  privateKey.fill(seed);
  privateKey[0] = 1;
  return {
    publicKey: p256.getPublicKey(privateKey, true),
    privateKey,
  };
}

export function mockSponsorshipRpc(opts: { feePayer: string }) {
  return {
    getFeePayer: () => ({ send: async () => address(opts.feePayer) }),
    requestSponsorship: () => ({
      send: async () => ({
        signature: "1".repeat(64),
        feePayer: opts.feePayer,
        fee: 5000,
        message: "" as never,
      }),
    }),
  };
}

export function mockSolanaRpc(opts: { slot?: bigint; blockhash?: string } = {}) {
  const slot = opts.slot ?? 100n;
  const blockhash = opts.blockhash ?? "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi";
  return {
    getLatestBlockhash: () => ({
      send: async () => ({
        value: { blockhash, lastValidBlockHeight: 100n },
      }),
    }),
    getSlot: () => ({ send: async () => slot }),
  };
}

export function programIdOf(ix: { programAddress: Address }): string {
  return ix.programAddress;
}
