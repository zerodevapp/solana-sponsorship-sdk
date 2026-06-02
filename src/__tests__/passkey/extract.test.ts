import { describe, it, expect } from "bun:test";
import { p256 } from "@noble/curves/p256";

import { extractCompressedP256, hexCredentialId } from "../../passkey/extract";
import { testPasskeyKeypair } from "./helpers";

function bytesToHex(b: Uint8Array): string {
  let s = "";
  for (const x of b) s += x.toString(16).padStart(2, "0");
  return s;
}

const SPKI_P256_PREFIX = new Uint8Array([
  0x30, 0x59,
  0x30, 0x13,
  0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01,
  0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07,
  0x03, 0x42, 0x00, 0x04,
]);

function buildSpki(uncompressed: Uint8Array): Uint8Array {
  const out = new Uint8Array(91);
  out.set(SPKI_P256_PREFIX, 0);
  out.set(uncompressed.subarray(1), 27);
  return out;
}

function makeCred(opts: {
  spki?: Uint8Array | null;
  alg?: number;
  asArrayBuffer?: boolean;
}) {
  const spki = opts.spki ?? null;
  return {
    response: {
      getPublicKeyAlgorithm: () => opts.alg ?? -7,
      getPublicKey: () => {
        if (spki === null) return null;
        if (opts.asArrayBuffer) {
          const buf = new ArrayBuffer(spki.length);
          new Uint8Array(buf).set(spki);
          return buf;
        }
        return spki;
      },
    },
  };
}

describe("extractCompressedP256", () => {
  it("returns the 33-byte compressed pubkey when alg=-7 and SPKI is valid", () => {
    const { privateKey } = testPasskeyKeypair(7);
    const spki = buildSpki(p256.getPublicKey(privateKey, false));
    const cred = makeCred({ spki, alg: -7 });

    const out = extractCompressedP256(cred);
    const expected = p256.getPublicKey(privateKey, true);
    expect(bytesToHex(out)).toBe(bytesToHex(expected));
    expect(out.length).toBe(33);
  });

  it("accepts ArrayBuffer from getPublicKey() (the browser's native return type)", () => {
    const { privateKey } = testPasskeyKeypair(7);
    const spki = buildSpki(p256.getPublicKey(privateKey, false));
    const cred = makeCred({ spki, alg: -7, asArrayBuffer: true });

    const out = extractCompressedP256(cred);
    const expected = p256.getPublicKey(privateKey, true);
    expect(bytesToHex(out)).toBe(bytesToHex(expected));
  });

  it("throws algorithm_not_supported when alg is RS256 (-257)", () => {
    const { privateKey } = testPasskeyKeypair(7);
    const spki = buildSpki(p256.getPublicKey(privateKey, false));
    const cred = makeCred({ spki, alg: -257 });

    expect(() => extractCompressedP256(cred)).toThrow(/algorithm_not_supported/);
  });

  it("throws algorithm_not_supported when alg is Ed25519 (-8)", () => {
    const { privateKey } = testPasskeyKeypair(7);
    const spki = buildSpki(p256.getPublicKey(privateKey, false));
    const cred = makeCred({ spki, alg: -8 });

    expect(() => extractCompressedP256(cred)).toThrow(/algorithm_not_supported/);
  });

  it("throws when getPublicKey() returns null", () => {
    const cred = makeCred({ spki: null, alg: -7 });
    expect(() => extractCompressedP256(cred)).toThrow();
  });

  it("propagates malformed_spki when getPublicKey() returns a malformed blob", () => {
    const cred = makeCred({ spki: new Uint8Array(10), alg: -7 });
    expect(() => extractCompressedP256(cred)).toThrow(/malformed_spki/);
  });
});

describe("hexCredentialId", () => {
  it("produces lowercase hex with no prefix", () => {
    expect(hexCredentialId(new Uint8Array([0x00, 0x0a, 0xff]))).toBe("000aff");
  });
  it("is deterministic across copies of same bytes", () => {
    const a = new Uint8Array([1, 2, 3, 4]);
    const b = new Uint8Array([1, 2, 3, 4]);
    expect(hexCredentialId(a)).toBe(hexCredentialId(b));
  });
});
