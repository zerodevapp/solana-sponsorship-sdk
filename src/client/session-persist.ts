import {
  type Address,
  createKeyPairSignerFromPrivateKeyBytes,
  type Rpc,
  type SolanaRpcApi,
} from "@solana/kit";

import {
  MalformedSessionBlobError,
  SessionExpiredError,
  WrongAccountError,
} from "../passkey/errors.js";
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
  const parsed = parseSessionBlob(serialized);
  if (parsed.walletAddress !== options.walletAddress) {
    throw new WrongAccountError(parsed.walletAddress, options.walletAddress);
  }

  let expiresAtSlot: bigint;
  try {
    expiresAtSlot = BigInt(parsed.expiresAtSlot);
  } catch (e) {
    // `BigInt('')`, `BigInt('abc')`, `BigInt('1.5')` etc. throw raw
    // `SyntaxError`. Wrap so the caller sees the documented error type.
    throw new MalformedSessionBlobError(
      `expiresAtSlot is not a valid bigint literal (got ${JSON.stringify(parsed.expiresAtSlot)})`,
      e,
    );
  }
  const currentSlot = BigInt(await options.solanaRpc.getSlot().send());
  if (currentSlot >= expiresAtSlot) {
    throw new SessionExpiredError(currentSlot, expiresAtSlot);
  }

  let seed: Uint8Array;
  try {
    seed = base64UrlToBytes(parsed.secret);
  } catch (e) {
    // `atob` throws `DOMException: InvalidCharacterError` on non-base64
    // input. Wrap so the caller sees the documented error type.
    throw new MalformedSessionBlobError(
      "secret is not a valid base64url string",
      e,
    );
  }
  if (seed.length !== 32) {
    throw new MalformedSessionBlobError(
      `secret must decode to 32 bytes (got ${seed.length})`,
    );
  }
  const signer = await createKeyPairSignerFromPrivateKeyBytes(seed, true);

  return { signer, expiresAtSlot };
}

function parseSessionBlob(serialized: string): ExportedSession {
  let raw: unknown;
  try {
    raw = JSON.parse(serialized);
  } catch (e) {
    throw new MalformedSessionBlobError("not valid JSON", e);
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new MalformedSessionBlobError(
      "payload must be a JSON object",
    );
  }
  const candidate = raw as Record<string, unknown>;
  if (candidate.v !== VERSION) {
    throw new MalformedSessionBlobError(
      `unsupported session format version ${String(candidate.v)} (expected ${VERSION})`,
    );
  }
  if (typeof candidate.secret !== "string") {
    throw new MalformedSessionBlobError("`secret` must be a string");
  }
  if (typeof candidate.expiresAtSlot !== "string") {
    throw new MalformedSessionBlobError(
      "`expiresAtSlot` must be a decimal string",
    );
  }
  if (typeof candidate.walletAddress !== "string") {
    throw new MalformedSessionBlobError("`walletAddress` must be a string");
  }
  return candidate as unknown as ExportedSession;
}

function base64UrlToBytes(s: string): Uint8Array {
  const pad = "=".repeat((4 - (s.length % 4)) % 4);
  const b64 = (s + pad).replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
