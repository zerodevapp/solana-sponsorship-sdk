import { describe, it, expect } from "bun:test";
import { p256 } from "@noble/curves/p256";

import { coseToCompressedP256 } from "../../passkey/cose";
import { extractCompressedP256 } from "../../passkey/extract";
import { spkiToCompressedP256 } from "../../passkey/spki";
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

function buildCose(x: Uint8Array, y: Uint8Array): Uint8Array {
  const out = new Uint8Array(77);
  let i = 0;
  out[i++] = 0xa5;
  out[i++] = 0x01; out[i++] = 0x02;
  out[i++] = 0x03; out[i++] = 0x26;
  out[i++] = 0x20; out[i++] = 0x01;
  out[i++] = 0x21; out[i++] = 0x58; out[i++] = 0x20; out.set(x, i); i += 32;
  out[i++] = 0x22; out[i++] = 0x58; out[i++] = 0x20; out.set(y, i); i += 32;
  return out;
}

describe("pubkey helper consistency", () => {
  const seeds = [1, 7, 13, 21, 42];

  for (const seed of seeds) {
    it(`seed=${seed}: noble/curves, COSE, SPKI, and extract all yield the same 33-byte compressed pubkey`, () => {
      const { privateKey } = testPasskeyKeypair(seed);
      const uncompressed = p256.getPublicKey(privateKey, false);
      const x = uncompressed.subarray(1, 33);
      const y = uncompressed.subarray(33, 65);

      const fromNoble = p256.getPublicKey(privateKey, true);
      const fromCose = coseToCompressedP256(buildCose(x, y));
      const fromSpki = spkiToCompressedP256(buildSpki(uncompressed));
      const fromExtract = extractCompressedP256({
        response: {
          getPublicKey: () => buildSpki(uncompressed),
          getPublicKeyAlgorithm: () => -7,
        },
      });

      const hex = bytesToHex(fromNoble);
      expect(bytesToHex(fromCose)).toBe(hex);
      expect(bytesToHex(fromSpki)).toBe(hex);
      expect(bytesToHex(fromExtract)).toBe(hex);
    });
  }
});
