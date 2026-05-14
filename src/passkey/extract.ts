import { spkiToCompressedP256 } from "./spki";

export type PublicKeyCredentialLike = {
  response: {
    getPublicKey(): ArrayBuffer | Uint8Array | null;
    getPublicKeyAlgorithm(): number;
  };
};

/**
 * Extracts a 33-byte compressed P-256 pubkey from a browser `PublicKeyCredential`
 * registration response.
 *
 * Accepts a structural shape (just `response.getPublicKey()` + `response.getPublicKeyAlgorithm()`)
 * so the helper can be unit-tested in Node without DOM lib types.
 *
 * Throws:
 *   - 'algorithm_not_supported' if the credential's algorithm is not ES256 (-7)
 *   - 'malformed_spki' if `getPublicKey()` returns null or a non-conforming SPKI
 *   - 'unsupported_curve' if the SPKI's curve OID is not prime256v1
 */
export function extractCompressedP256(cred: PublicKeyCredentialLike): Uint8Array {
  const alg = cred.response.getPublicKeyAlgorithm();
  if (alg !== -7) {
    throw new Error("algorithm_not_supported: expected ES256 (-7), got " + alg);
  }
  const raw = cred.response.getPublicKey();
  if (raw === null || raw === undefined) {
    throw new Error("malformed_spki: getPublicKey() returned null");
  }
  const spki = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  return spkiToCompressedP256(spki);
}
