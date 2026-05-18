/**
 * Converts a DER-encoded SubjectPublicKeyInfo (ecPublicKey / prime256v1) into a
 * 33-byte compressed P-256 pubkey.
 *
 * Accepts the standard 91-byte RFC 5480 encoding produced by
 * `AuthenticatorAttestationResponse.getPublicKey()` for ES256 credentials.
 *
 * Throws:
 *   - 'unsupported_curve' if the named curve OID is not prime256v1
 *   - 'malformed_spki' on any structural problem
 */
export function spkiToCompressedP256(spki: Uint8Array): Uint8Array {
  let off = 0;

  // Outer SEQUENCE
  off = expectTag(spki, off, 0x30, "outer SEQUENCE");
  const outer = readLength(spki, off);
  off = outer.next;
  if (off + outer.value !== spki.length) {
    throw new Error("malformed_spki: outer SEQUENCE length mismatch");
  }

  // Inner SEQUENCE (algorithm)
  off = expectTag(spki, off, 0x30, "algorithm SEQUENCE");
  const alg = readLength(spki, off);
  off = alg.next;
  const algEnd = off + alg.value;

  // First OID — ecPublicKey (1.2.840.10045.2.1)
  off = expectTag(spki, off, 0x06, "first OID");
  const oid1 = readLength(spki, off);
  off = oid1.next;
  if (!bytesEqual(spki.subarray(off, off + oid1.value), EC_PUBLIC_KEY_OID)) {
    throw new Error("malformed_spki: first OID is not ecPublicKey");
  }
  off += oid1.value;

  // Second OID — must be prime256v1
  off = expectTag(spki, off, 0x06, "curve OID");
  const oid2 = readLength(spki, off);
  off = oid2.next;
  if (!bytesEqual(spki.subarray(off, off + oid2.value), PRIME256V1_OID)) {
    throw new Error("unsupported_curve: only P-256 (prime256v1) is supported");
  }
  off += oid2.value;
  if (off !== algEnd) {
    throw new Error("malformed_spki: extra data inside algorithm SEQUENCE");
  }

  // BIT STRING: 1 byte unused-bits + 1 byte 0x04 uncompressed marker + 32 X + 32 Y = 66 bytes
  off = expectTag(spki, off, 0x03, "BIT STRING");
  const bits = readLength(spki, off);
  off = bits.next;
  if (bits.value !== 66) {
    throw new Error("malformed_spki: expected 66-byte BIT STRING for uncompressed P-256");
  }
  if (off >= spki.length || spki[off] !== 0x00) {
    throw new Error("malformed_spki: expected 0 unused bits in BIT STRING");
  }
  if (off + 1 >= spki.length || spki[off + 1] !== 0x04) {
    throw new Error("malformed_spki: expected uncompressed point marker 0x04");
  }
  if (off + 2 + 64 !== spki.length) {
    throw new Error("malformed_spki: trailing data after BIT STRING");
  }

  const x = spki.subarray(off + 2, off + 2 + 32);
  const y = spki.subarray(off + 2 + 32, off + 2 + 64);
  const yOdd = (y[31] & 1) === 1;
  const out = new Uint8Array(33);
  out[0] = yOdd ? 0x03 : 0x02;
  out.set(x, 1);
  return out;
}

// 1.2.840.10045.2.1 — id-ecPublicKey
const EC_PUBLIC_KEY_OID = new Uint8Array([0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01]);
// 1.2.840.10045.3.1.7 — prime256v1 / secp256r1
const PRIME256V1_OID = new Uint8Array([0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07]);

function expectTag(bytes: Uint8Array, off: number, tag: number, label: string): number {
  if (off >= bytes.length) throw new Error("malformed_spki: truncated before " + label);
  if (bytes[off] !== tag) throw new Error("malformed_spki: expected " + label);
  return off + 1;
}

function readLength(bytes: Uint8Array, off: number): { value: number; next: number } {
  if (off >= bytes.length) throw new Error("malformed_spki: truncated length");
  const b = bytes[off];
  if (b < 0x80) return { value: b, next: off + 1 };
  const lengthBytes = b & 0x7f;
  if (lengthBytes === 0 || lengthBytes > 4) {
    throw new Error("malformed_spki: unsupported length form");
  }
  if (off + 1 + lengthBytes > bytes.length) {
    throw new Error("malformed_spki: truncated length bytes");
  }
  let value = 0;
  for (let i = 0; i < lengthBytes; i++) {
    value = (value << 8) | bytes[off + 1 + i];
  }
  return { value, next: off + 1 + lengthBytes };
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
