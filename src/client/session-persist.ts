import {
  type Address,
  createKeyPairSignerFromPrivateKeyBytes,
  type Rpc,
  type SolanaRpcApi,
} from "@solana/kit";

import { SessionExpiredError } from "../passkey/errors.js";
import type { SessionKey } from "../passkey/types.js";

const VERSION = 1 as const;

export type ExportedSession = {
  v: typeof VERSION;
  /** base64url-encoded 32-byte Ed25519 seed. */
  secret: string;
  /** expiresAtSlot serialized as a decimal string (JSON has no BigInt). */
  expiresAtSlot: string;
  walletAddress: string;
};

export async function exportSession(
  session: SessionKey,
  walletAddress: Address,
): Promise<string> {
  const privateKey = session.signer.keyPair.privateKey;
  if (privateKey.extractable === false) {
    throw new Error(
      "exportSession: session signer is non-extractable. Pass `extractable: true` when creating the session keypair.",
    );
  }
  const jwk = await crypto.subtle.exportKey("jwk", privateKey);
  if (!jwk.d) {
    throw new Error("exportSession: exported JWK has no `d` field");
  }
  const payload: ExportedSession = {
    v: VERSION,
    secret: jwk.d,
    expiresAtSlot: session.expiresAtSlot.toString(),
    walletAddress,
  };
  return JSON.stringify(payload);
}

export type ImportSessionOptions = {
  walletAddress: Address;
  solanaRpc: Rpc<SolanaRpcApi>;
};

export async function importSession(
  serialized: string,
  options: ImportSessionOptions,
): Promise<SessionKey> {
  const parsed = JSON.parse(serialized) as ExportedSession;
  if (parsed.v !== VERSION) {
    throw new Error(
      `importSession: unsupported session format version ${parsed.v} (expected ${VERSION})`,
    );
  }
  if (parsed.walletAddress !== options.walletAddress) {
    throw new Error(
      `importSession: serialized walletAddress (${parsed.walletAddress}) does not match importing wallet (${options.walletAddress})`,
    );
  }

  const expiresAtSlot = BigInt(parsed.expiresAtSlot);
  const currentSlot = BigInt(await options.solanaRpc.getSlot().send());
  if (currentSlot >= expiresAtSlot) {
    throw new SessionExpiredError(currentSlot, expiresAtSlot);
  }

  const seed = base64UrlToBytes(parsed.secret);
  if (seed.length !== 32) {
    throw new Error(
      `importSession: secret must decode to 32 bytes (got ${seed.length})`,
    );
  }
  const signer = await createKeyPairSignerFromPrivateKeyBytes(seed, true);

  return { signer, expiresAtSlot };
}

function base64UrlToBytes(s: string): Uint8Array {
  const pad = "=".repeat((4 - (s.length % 4)) % 4);
  const b64 = (s + pad).replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
