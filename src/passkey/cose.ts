/**
 * Converts a COSE_Key blob (ES256 / P-256) into a 33-byte compressed P-256 pubkey.
 *
 * Accepts the minimal subset of CBOR needed for an ES256 EC2 key:
 *   {1: 2 (kty=EC2), 3: -7 (alg=ES256), -1: 1 (crv=P-256), -2: bstr(32) x, -3: bstr(32) y}
 *
 * Throws:
 *   - 'algorithm_not_supported' if alg !== -7
 *   - 'unsupported_curve' if crv !== 1
 *   - 'malformed_cose' on any structural problem (wrong kty, missing coord, truncation, etc.)
 */
export function coseToCompressedP256(cose: Uint8Array): Uint8Array {
  const map = readItem(cose, 0);
  if (map.kind !== "map") throw new Error("malformed_cose: expected map");

  const fields = new Map<number, ReadResult>();
  let off = map.next;
  for (let i = 0; i < map.value; i++) {
    if (off >= cose.length) throw new Error("malformed_cose: truncated map");
    const key = readItem(cose, off);
    if (key.kind !== "int") throw new Error("malformed_cose: non-int key");
    off = key.next;
    if (off >= cose.length) throw new Error("malformed_cose: truncated value");
    const value = readItem(cose, off);
    off = value.next;
    fields.set(key.value, value);
  }

  const kty = fields.get(1);
  if (!kty || kty.kind !== "int" || kty.value !== 2) {
    throw new Error("malformed_cose: kty must be 2 (EC2)");
  }
  const alg = fields.get(3);
  if (!alg || alg.kind !== "int" || alg.value !== -7) {
    throw new Error("algorithm_not_supported: only ES256 (-7) is supported");
  }
  const crv = fields.get(-1);
  if (!crv || crv.kind !== "int" || crv.value !== 1) {
    throw new Error("unsupported_curve: only P-256 (crv=1) is supported");
  }
  const x = fields.get(-2);
  const y = fields.get(-3);
  if (!x || x.kind !== "bstr" || x.bytes.length !== 32) {
    throw new Error("malformed_cose: x coord missing or not 32 bytes");
  }
  if (!y || y.kind !== "bstr" || y.bytes.length !== 32) {
    throw new Error("malformed_cose: y coord missing or not 32 bytes");
  }

  const yOdd = (y.bytes[31] & 1) === 1;
  const out = new Uint8Array(33);
  out[0] = yOdd ? 0x03 : 0x02;
  out.set(x.bytes, 1);
  return out;
}

type ReadResult =
  | { kind: "int"; value: number; next: number }
  | { kind: "bstr"; bytes: Uint8Array; next: number }
  | { kind: "map"; value: number; next: number };

function readItem(bytes: Uint8Array, offset: number): ReadResult {
  if (offset >= bytes.length) throw new Error("malformed_cose: unexpected end of input");
  const initial = bytes[offset];
  const majorType = initial >> 5;
  const additionalInfo = initial & 0x1f;
  let next = offset + 1;
  let value: number;

  if (additionalInfo < 24) {
    value = additionalInfo;
  } else if (additionalInfo === 24) {
    if (next + 1 > bytes.length) throw new Error("malformed_cose: truncated 1-byte length");
    value = bytes[next];
    next += 1;
  } else if (additionalInfo === 25) {
    if (next + 2 > bytes.length) throw new Error("malformed_cose: truncated 2-byte length");
    value = (bytes[next] << 8) | bytes[next + 1];
    next += 2;
  } else if (additionalInfo === 26) {
    if (next + 4 > bytes.length) throw new Error("malformed_cose: truncated 4-byte length");
    value =
      bytes[next] * 0x1000000 +
      (bytes[next + 1] << 16) +
      (bytes[next + 2] << 8) +
      bytes[next + 3];
    next += 4;
  } else {
    throw new Error("malformed_cose: unsupported additional info");
  }

  switch (majorType) {
    case 0:
      return { kind: "int", value, next };
    case 1:
      return { kind: "int", value: -(value + 1), next };
    case 2: {
      if (next + value > bytes.length) throw new Error("malformed_cose: truncated byte string");
      return { kind: "bstr", bytes: bytes.subarray(next, next + value), next: next + value };
    }
    case 5:
      return { kind: "map", value, next };
    default:
      throw new Error("malformed_cose: unsupported major type " + majorType);
  }
}
