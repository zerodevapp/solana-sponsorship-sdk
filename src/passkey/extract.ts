import { spkiToCompressedP256 } from "./spki.js";

export type PublicKeyCredentialLike = {
  response: PublicKeyCredentialResponseLike;
};

type PublicKeyCredentialResponseLike = {
  getPublicKey(): ArrayBuffer | Uint8Array | null;
  getPublicKeyAlgorithm(): number;
};

/**
 * Extracts a 33-byte compressed P-256 pubkey from a browser `PublicKeyCredential`
 * registration response.
 *
 * Also accepts a structural shape (just `response.getPublicKey()` +
 * `response.getPublicKeyAlgorithm()`) so the helper can be unit-tested in Node
 * without DOM lib types.
 *
 * Throws:
 *   - 'algorithm_not_supported' if the credential's algorithm is not ES256 (-7)
 *   - 'malformed_spki' if `getPublicKey()` returns null or a non-conforming SPKI
 *   - 'unsupported_curve' if the SPKI's curve OID is not prime256v1
 */
export function extractCompressedP256(cred: PublicKeyCredential): Uint8Array;
export function extractCompressedP256(cred: PublicKeyCredentialLike): Uint8Array;
export function extractCompressedP256(cred: PublicKeyCredential | PublicKeyCredentialLike): Uint8Array {
  const response = cred.response;
  if (!hasPublicKeyMethods(response)) {
    throw new Error("malformed_spki: credential response does not expose public key methods");
  }

  const alg = response.getPublicKeyAlgorithm();
  if (alg !== -7) {
    throw new Error("algorithm_not_supported: expected ES256 (-7), got " + alg);
  }
  const raw = response.getPublicKey();
  if (raw === null || raw === undefined) {
    throw new Error("malformed_spki: getPublicKey() returned null");
  }
  const spki = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  return spkiToCompressedP256(spki);
}

function hasPublicKeyMethods(response: AuthenticatorResponse | PublicKeyCredentialResponseLike): response is PublicKeyCredentialResponseLike {
  const candidate = response as Partial<PublicKeyCredentialResponseLike>;
  return typeof candidate.getPublicKey === "function" && typeof candidate.getPublicKeyAlgorithm === "function";
}

/**
 * Internal — cache key for PasskeySigner lookup by credentialId. Lowercase hex,
 * no `0x` prefix.
 */
export function hexCredentialId(credentialId: Uint8Array): string {
  let out = "";
  for (const b of credentialId) out += b.toString(16).padStart(2, "0");
  return out;
}

/**
 * Internal — constant-shape byte-array equality. Used by passkey-namespace
 * (signer cache mismatch checks) and account-signing (passkey signer ↔
 * wallet match assertion).
 */
export function bytesEqual(
  a: import("@solana/kit").ReadonlyUint8Array,
  b: import("@solana/kit").ReadonlyUint8Array,
): boolean {
  if (a.length !== b.length) return false;
  return a.every((byte, index) => byte === b[index]);
}
