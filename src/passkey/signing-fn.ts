import { sha256 } from "@noble/hashes/sha2";
import { type SigningResult } from "@swig-wallet/lib";

import type { PasskeySigner, UpstreamSigningFn } from "./types.js";

// swig `R1AuthenticationKind` (state/src/authority/secp256r1.rs):
//   WebAuthn = 1                 → template-reconstruct path (fragile)
//   WebAuthnRawClientDataJson = 2 → raw path (extracts `challenge` by field name)
const R1_WEBAUTHN_RAW_CLIENT_DATA_JSON = 2;

/**
 * Build the secp256r1 authority `additional_payload` for swig's
 * `WebAuthnRawClientDataJson` path:
 *
 *   [2B auth_type=2][2B authDataLen][authData][2B clientDataJsonLen][clientDataJSON]
 *
 * This sends the verbatim `clientDataJSON` so the program extracts `challenge`
 * by field name (`extract_top_level_string_field`) and tolerates extra fields.
 *
 * We deliberately do NOT use swig-ts's `getWebAuthnPrefix`, which stamps the
 * `WebAuthn` (=1) template-reconstruct path: it rebuilds `clientDataJSON` from a
 * fixed `{type,challenge,origin,crossOrigin}` template and cannot reproduce
 * extra fields some authenticators emit (e.g. Chromium intermittently appends
 * `"other_keys_can_be_added_here":...`), producing a keccak mismatch ->
 * `Secp256r1InvalidMessageHash` (custom error 3026). The WebAuthn spec itself
 * warns against comparing `clientDataJSON` to a template, which is exactly what
 * the reconstruct path does.
 */
function buildRawClientDataJsonPrefix(
  clientDataJSON: Uint8Array,
  authData: Uint8Array,
): Uint8Array {
  const prefix = new Uint8Array(
    2 /* auth_type */ +
      2 /* authDataLen */ +
      authData.length +
      2 /* clientDataJsonLen */ +
      clientDataJSON.length,
  );
  const view = new DataView(prefix.buffer);
  let offset = 0;
  view.setUint16(offset, R1_WEBAUTHN_RAW_CLIENT_DATA_JSON, true);
  offset += 2;
  view.setUint16(offset, authData.length, true);
  offset += 2;
  prefix.set(authData, offset);
  offset += authData.length;
  view.setUint16(offset, clientDataJSON.length, true);
  offset += 2;
  prefix.set(clientDataJSON, offset);
  return prefix;
}

export function passkeySignerToSigningFn(
  signer: PasskeySigner,
): UpstreamSigningFn {
  return async (challenge: Uint8Array): Promise<SigningResult> => {
    const assertion = await signer.sign(challenge);
    const clientDataHash = sha256(assertion.clientDataJSON);

    const message = new Uint8Array(
      assertion.authenticatorData.length + clientDataHash.length,
    );
    message.set(assertion.authenticatorData, 0);
    message.set(clientDataHash, assertion.authenticatorData.length);

    const prefix = buildRawClientDataJsonPrefix(
      assertion.clientDataJSON,
      assertion.authenticatorData,
    );

    return {
      signature: assertion.signature,
      prefix,
      message,
    };
  };
}
