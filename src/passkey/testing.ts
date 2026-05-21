import { p256 } from "@noble/curves/p256";
import { sha256 } from "@noble/hashes/sha2";

import { derToRawLowS } from "./signer.js";
import type { PasskeySigner, WebAuthnAssertion } from "./types.js";

export type CreateSoftwarePasskeySignerParams = {
  privateKey: Uint8Array;       // 32 bytes, raw P-256 scalar
  credentialId: Uint8Array;     // opaque, any length
  rpId: string;                 // e.g. 'localhost'
  origin: string;               // e.g. 'http://localhost:5173'
  counter?: number;             // default 0
  userVerified?: boolean;       // default true (UV flag bit set)
};

const FLAG_UP = 0x01;
const FLAG_UV = 0x04;

/**
 * Internal helper exported for tests. Not part of the public stable surface.
 *
 * Constructs the WebAuthn `clientDataJSON` byte sequence for an assertion (`webauthn.get`)
 * using the deterministic field order `{ type, challenge, origin }`.
 */
export function buildClientDataJSON(params: {
  challenge: Uint8Array;
  origin: string;
}): Uint8Array {
  const challengeB64u = base64UrlEncode(params.challenge);
  const json = JSON.stringify({
    type: "webauthn.get",
    challenge: challengeB64u,
    origin: params.origin,
  });
  return new TextEncoder().encode(json);
}

/**
 * Internal helper exported for tests. Not part of the public stable surface.
 *
 * Constructs `authenticatorData` = sha256(rpId) || flags || counter_be32 (37 bytes).
 * UP is always set. UV is set iff `userVerified !== false` (default true).
 */
export function buildAuthenticatorData(params: {
  rpId: string;
  counter?: number;
  userVerified?: boolean;
}): Uint8Array {
  const rpIdHash = sha256(new TextEncoder().encode(params.rpId));
  const counter = params.counter ?? 0;
  const uv = params.userVerified !== false;
  const flags = FLAG_UP | (uv ? FLAG_UV : 0);

  const out = new Uint8Array(37);
  out.set(rpIdHash, 0);
  out[32] = flags;
  out[33] = (counter >>> 24) & 0xff;
  out[34] = (counter >>> 16) & 0xff;
  out[35] = (counter >>> 8) & 0xff;
  out[36] = counter & 0xff;
  return out;
}

function base64UrlEncode(bytes: Uint8Array): string {
  // btoa is available in Bun/Node 18+ and browsers; use it for portability.
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  const b64 = btoa(bin);
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function createSoftwarePasskeySigner(
  params: CreateSoftwarePasskeySignerParams,
): PasskeySigner {
  if (params.privateKey.length !== 32) {
    throw new Error("createSoftwarePasskeySigner: privateKey must be 32 bytes");
  }
  const publicKeyBytes = p256.getPublicKey(params.privateKey, true);
  const credentialId = params.credentialId;
  const rpId = params.rpId;
  const origin = params.origin;
  const counter = params.counter ?? 0;
  const userVerified = params.userVerified !== false;
  const privateKey = params.privateKey;

  return {
    publicKeyBytes,
    credentialId,
    rpId,
    sign: async (challenge: Uint8Array): Promise<WebAuthnAssertion> => {
      const clientDataJSON = buildClientDataJSON({ challenge, origin });
      const authenticatorData = buildAuthenticatorData({ rpId, counter, userVerified });
      const clientDataHash = sha256(clientDataJSON);

      const message = new Uint8Array(authenticatorData.length + clientDataHash.length);
      message.set(authenticatorData, 0);
      message.set(clientDataHash, authenticatorData.length);

      const digest = sha256(message);
      const der = p256.sign(digest, privateKey).toDERRawBytes();
      const signature = derToRawLowS(der);

      return { signature, authenticatorData, clientDataJSON };
    },
  };
}
