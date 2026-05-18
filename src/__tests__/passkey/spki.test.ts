import { describe, it, expect } from "bun:test";
import { p256 } from "@noble/curves/p256";

import { spkiToCompressedP256 } from "../../passkey/spki";
import { testPasskeyKeypair } from "./helpers";

function bytesToHex(b: Uint8Array): string {
  let s = "";
  for (const x of b) s += x.toString(16).padStart(2, "0");
  return s;
}

// The fixed DER SPKI prefix for ecPublicKey / prime256v1 with a 66-byte BIT STRING
// containing one byte of "0 unused bits" + the 0x04 uncompressed-point marker.
const SPKI_P256_PREFIX = new Uint8Array([
  0x30, 0x59,
  0x30, 0x13,
  0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01,
  0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07,
  0x03, 0x42, 0x00, 0x04,
]);

function buildSpki(uncompressed: Uint8Array): Uint8Array {
  if (uncompressed.length !== 65 || uncompressed[0] !== 0x04) {
    throw new Error("want 65-byte uncompressed P-256 point");
  }
  const out = new Uint8Array(91);
  out.set(SPKI_P256_PREFIX, 0);
  out.set(uncompressed.subarray(1), 27); // X || Y
  return out;
}

describe("spkiToCompressedP256", () => {
  it("converts a well-formed SPKI to the same 33-byte compressed pubkey as p256.getPublicKey(_, true)", () => {
    const { privateKey } = testPasskeyKeypair(7);
    const uncompressed = p256.getPublicKey(privateKey, false);
    const spki = buildSpki(uncompressed);

    const out = spkiToCompressedP256(spki);
    const expected = p256.getPublicKey(privateKey, true);
    expect(bytesToHex(out)).toBe(bytesToHex(expected));
    expect(out.length).toBe(33);
  });

  it("emits 0x02 prefix for even-y points", () => {
    let priv: Uint8Array | null = null;
    for (let seed = 1; seed < 50; seed++) {
      const { privateKey } = testPasskeyKeypair(seed);
      const u = p256.getPublicKey(privateKey, false);
      if ((u[64] & 1) === 0) { priv = privateKey; break; }
    }
    if (!priv) throw new Error("no even-y seed found");
    const spki = buildSpki(p256.getPublicKey(priv, false));
    const out = spkiToCompressedP256(spki);
    expect(out[0]).toBe(0x02);
  });

  it("emits 0x03 prefix for odd-y points", () => {
    let priv: Uint8Array | null = null;
    for (let seed = 1; seed < 50; seed++) {
      const { privateKey } = testPasskeyKeypair(seed);
      const u = p256.getPublicKey(privateKey, false);
      if ((u[64] & 1) === 1) { priv = privateKey; break; }
    }
    if (!priv) throw new Error("no odd-y seed found");
    const spki = buildSpki(p256.getPublicKey(priv, false));
    const out = spkiToCompressedP256(spki);
    expect(out[0]).toBe(0x03);
  });

  it("throws unsupported_curve for a non-P-256 curve OID", () => {
    const { privateKey } = testPasskeyKeypair(7);
    const spki = buildSpki(p256.getPublicKey(privateKey, false));
    // Mutate the prime256v1 OID's last byte (07 → 22, which is the P-384 OID's distinguishing byte
    // — but any non-matching value triggers unsupported_curve).
    const corrupted = new Uint8Array(spki);
    corrupted[22] = 0x22;
    expect(() => spkiToCompressedP256(corrupted)).toThrow(/unsupported_curve/);
  });

  it("throws malformed_spki when the outer SEQUENCE tag is wrong", () => {
    const { privateKey } = testPasskeyKeypair(7);
    const spki = buildSpki(p256.getPublicKey(privateKey, false));
    const corrupted = new Uint8Array(spki);
    corrupted[0] = 0x31; // SET instead of SEQUENCE
    expect(() => spkiToCompressedP256(corrupted)).toThrow(/malformed_spki/);
  });

  it("throws malformed_spki when the BIT STRING marker is missing", () => {
    const { privateKey } = testPasskeyKeypair(7);
    const spki = buildSpki(p256.getPublicKey(privateKey, false));
    const corrupted = new Uint8Array(spki);
    corrupted[26] = 0x05; // Should be 0x04 (uncompressed point marker)
    expect(() => spkiToCompressedP256(corrupted)).toThrow(/malformed_spki/);
  });

  it("throws malformed_spki on a truncated SPKI", () => {
    const { privateKey } = testPasskeyKeypair(7);
    const spki = buildSpki(p256.getPublicKey(privateKey, false));
    expect(() => spkiToCompressedP256(spki.subarray(0, 50))).toThrow(/malformed_spki/);
  });

  it("throws malformed_spki on trailing bytes after the BIT STRING", () => {
    const { privateKey } = testPasskeyKeypair(7);
    const spki = buildSpki(p256.getPublicKey(privateKey, false));
    const padded = new Uint8Array(spki.length + 1);
    padded.set(spki, 0);
    padded[spki.length] = 0x00;
    expect(() => spkiToCompressedP256(padded)).toThrow(/malformed_spki/);
  });
});
