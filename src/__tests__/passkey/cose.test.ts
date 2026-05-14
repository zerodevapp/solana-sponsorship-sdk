import { describe, it, expect } from "bun:test";
import { p256 } from "@noble/curves/p256";

import { coseToCompressedP256 } from "../../passkey/cose";
import { testPasskeyKeypair } from "./helpers";

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
function bytesToHex(b: Uint8Array): string {
  let s = "";
  for (const x of b) s += x.toString(16).padStart(2, "0");
  return s;
}

// COSE_Key for ES256/P-256 vendored verbatim from zerodevapp/passkey-server/test.ts.
// Decoded: kty=EC2, alg=-7, crv=P-256, x=..., y=... (y is odd → prefix 0x03)
const LIVE_FIXTURE_COSE_B64 =
  "pQECAyYgASFYIPNXhseRO+WdxEpIFqCHFf1DOSmnP6YuK0W0NjeAWuRBIlggioKnJkagBV1WBPN8k/qLSj+VsRQK5xNk5EJODJ7dwqE=";
const LIVE_FIXTURE_COMPRESSED_HEX =
  "03f35786c7913be59dc44a4816a08715fd433929a73fa62e2b45b43637805ae441";

function liveFixtureCose(): Uint8Array {
  const bin = atob(LIVE_FIXTURE_COSE_B64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// Build a COSE_Key (ES256/P-256) from raw 32-byte x/y for synthetic test fixtures.
// CBOR encoding: a5 [01 02] [03 26] [20 01] [21 58 20 x...] [22 58 20 y...]
function buildCose(x: Uint8Array, y: Uint8Array, opts?: { kty?: number; alg?: number; crv?: number }): Uint8Array {
  if (x.length !== 32 || y.length !== 32) throw new Error("x/y must be 32 bytes");
  const kty = opts?.kty ?? 2;
  const alg = opts?.alg ?? -7;
  const crv = opts?.crv ?? 1;
  const algBytes = encodeSmallInt(alg);
  const ktyBytes = encodeSmallInt(kty);
  const crvBytes = encodeSmallInt(crv);
  // 1 (map header) + 3*(1 key) + ktyBytes + algBytes + crvBytes + 2*(1 key + 2 bstr-header + 32 coord)
  const out = new Uint8Array(1 + 3 + ktyBytes.length + algBytes.length + crvBytes.length + 2 * (1 + 2 + 32));
  let i = 0;
  out[i++] = 0xa5; // map of 5
  out[i++] = 0x01; // kty key
  out.set(ktyBytes, i); i += ktyBytes.length;
  out[i++] = 0x03; // alg key
  out.set(algBytes, i); i += algBytes.length;
  out[i++] = 0x20; // crv key (-1)
  out.set(crvBytes, i); i += crvBytes.length;
  out[i++] = 0x21; // x key (-2)
  out[i++] = 0x58; out[i++] = 0x20; out.set(x, i); i += 32;
  out[i++] = 0x22; // y key (-3)
  out[i++] = 0x58; out[i++] = 0x20; out.set(y, i); i += 32;
  return out.subarray(0, i);
}

function encodeSmallInt(n: number): Uint8Array {
  // Supports 0..23 (positive) and -1..-24 (negative), plus -257 via 0x39 0x01 0x00.
  if (n >= 0 && n <= 23) return new Uint8Array([n]);
  if (n >= -24 && n <= -1) return new Uint8Array([0x20 + (-n - 1)]);
  if (n === -257) return new Uint8Array([0x39, 0x01, 0x00]);
  throw new Error("unsupported int in test helper: " + n);
}

// Extract uncompressed P-256 pubkey from a 32-byte private key as 65 bytes: 0x04 || x || y.
function uncompressedXY(priv: Uint8Array): { x: Uint8Array; y: Uint8Array } {
  const uncompressed = p256.getPublicKey(priv, false);
  return { x: uncompressed.subarray(1, 33), y: uncompressed.subarray(33, 65) };
}

describe("coseToCompressedP256", () => {
  it("matches the passkey-server live fixture (odd-y → prefix 0x03)", () => {
    const compressed = coseToCompressedP256(liveFixtureCose());
    expect(bytesToHex(compressed)).toBe(LIVE_FIXTURE_COMPRESSED_HEX);
    expect(compressed.length).toBe(33);
    expect(compressed[0]).toBe(0x03);
  });

  it("emits prefix 0x02 for even-y", () => {
    // Seed loop: find a seed whose pubkey has even y. (testPasskeyKeypair returns compressed by default;
    // we need x/y so derive uncompressed here.)
    let priv: Uint8Array | null = null;
    for (let seed = 1; seed < 50; seed++) {
      const { privateKey } = testPasskeyKeypair(seed);
      const { y } = uncompressedXY(privateKey);
      if ((y[31] & 1) === 0) { priv = privateKey; break; }
    }
    if (!priv) throw new Error("no even-y seed found in 1..50");
    const { x, y } = uncompressedXY(priv);
    const cose = buildCose(x, y);

    const out = coseToCompressedP256(cose);
    expect(out.length).toBe(33);
    expect(out[0]).toBe(0x02);
    // Should match the compressed form from @noble/curves directly.
    const expected = p256.getPublicKey(priv, true);
    expect(bytesToHex(out)).toBe(bytesToHex(expected));
  });

  it("throws algorithm_not_supported for non-ES256 alg", () => {
    const { x, y } = uncompressedXY(testPasskeyKeypair(7).privateKey);
    const cose = buildCose(x, y, { alg: -257 }); // RS256
    expect(() => coseToCompressedP256(cose)).toThrow(/algorithm_not_supported/);
  });

  it("throws malformed_cose when the x coord is missing (4-entry map)", () => {
    // Build a 4-entry map omitting -2 (x).
    const { y } = uncompressedXY(testPasskeyKeypair(7).privateKey);
    // 1 (map) + 2 (kty) + 2 (alg) + 2 (crv) + 1 + 2 + 32 (y) = 42 bytes
    const out = new Uint8Array(42);
    let i = 0;
    out[i++] = 0xa4; // map of 4 (one fewer entry)
    out[i++] = 0x01; out[i++] = 0x02; // kty=2
    out[i++] = 0x03; out[i++] = 0x26; // alg=-7
    out[i++] = 0x20; out[i++] = 0x01; // crv=1
    out[i++] = 0x22; out[i++] = 0x58; out[i++] = 0x20; out.set(y, i);
    expect(() => coseToCompressedP256(out)).toThrow(/malformed_cose/);
  });

  it("throws malformed_cose when kty is not EC2", () => {
    const { x, y } = uncompressedXY(testPasskeyKeypair(7).privateKey);
    const cose = buildCose(x, y, { kty: 3 }); // OKP
    expect(() => coseToCompressedP256(cose)).toThrow(/malformed_cose/);
  });

  it("throws unsupported_curve when crv is not P-256", () => {
    const { x, y } = uncompressedXY(testPasskeyKeypair(7).privateKey);
    const cose = buildCose(x, y, { crv: 2 }); // P-384
    expect(() => coseToCompressedP256(cose)).toThrow(/unsupported_curve/);
  });

  it("throws malformed_cose on a truncated buffer", () => {
    const cose = liveFixtureCose().subarray(0, 30);
    expect(() => coseToCompressedP256(cose)).toThrow(/malformed_cose/);
  });

  // Helper sanity check — verifies the test's own COSE-encoder is consistent with the live fixture.
  it("(meta) buildCose helper round-trips through the live fixture x/y", () => {
    const live = liveFixtureCose();
    const x = live.subarray(10, 42);
    const y = live.subarray(45, 77);
    const rebuilt = buildCose(x, y);
    expect(bytesToHex(rebuilt)).toBe(bytesToHex(live));
  });
});

// dummy reference to silence unused-import in noUnusedLocals if necessary
void hexToBytes;
