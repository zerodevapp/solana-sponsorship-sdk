import {
  type Address,
  createKeyPairSignerFromPrivateKeyBytes,
  type Rpc,
  type SolanaRpcApi,
} from "@solana/kit";

import { MAX_SESSION_SLOTS } from "../passkey/constants.js";
import {
  MalformedSessionBlobError,
  SessionExpiredError,
  UnexportableSessionError,
  WrongAccountError,
  WrongNetworkError,
} from "../passkey/errors.js";
import type { SessionKey } from "../passkey/types.js";

import type { ChainId } from "./chain.js";

const VERSION = 2 as const;

export type ExportedSession = {
  v: typeof VERSION;
  /** base64url-encoded 32-byte Ed25519 seed. */
  secret: string;
  /** expiresAtSlot serialized as a decimal string (JSON has no BigInt). */
  expiresAtSlot: string;
  walletAddress: string;
  /**
   * Numeric ChainId of the network the session was minted on. Pinned in
   * the blob so a session exported on devnet can't silently import on
   * mainnet (or vice versa) — even when the deterministic swig PDA
   * collides, the on-chain session role doesn't exist on the wrong chain.
   * Mismatch surfaces as `WrongNetworkError` at import time instead of an
   * opaque on-chain failure at first `account.send`.
   */
  chainId: number;
};

export async function exportSession(
  session: SessionKey,
  walletAddress: Address,
  chainId: ChainId,
): Promise<string> {
  const privateKey = session.signer.keyPair.privateKey;
  if (privateKey.extractable === false) {
    throw new UnexportableSessionError(
      "session signer is non-extractable. Pass `extractable: true` when creating the session keypair.",
    );
  }
  let jwk: JsonWebKey;
  try {
    jwk = await crypto.subtle.exportKey("jwk", privateKey);
  } catch (e) {
    throw new UnexportableSessionError(
      "Web Crypto subtle.exportKey('jwk') threw — runtime may not support extractable Ed25519",
      e,
    );
  }
  if (!jwk.d) {
    throw new UnexportableSessionError(
      "exported JWK has no `d` field — runtime did not emit the private-seed material",
    );
  }
  const payload: ExportedSession = {
    v: VERSION,
    secret: jwk.d,
    expiresAtSlot: session.expiresAtSlot.toString(),
    walletAddress,
    chainId,
  };
  return JSON.stringify(payload);
}

export type ImportSessionOptions = {
  walletAddress: Address;
  solanaRpc: Rpc<SolanaRpcApi>;
  chainId: ChainId;
};

export async function importSession(
  serialized: string,
  options: ImportSessionOptions,
): Promise<SessionKey> {
  const parsed = parseSessionBlob(serialized);
  if (parsed.walletAddress !== options.walletAddress) {
    throw new WrongAccountError(parsed.walletAddress, options.walletAddress);
  }
  if (parsed.chainId !== options.chainId) {
    throw new WrongNetworkError(parsed.chainId, options.chainId);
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
  // Defense in depth: a real session minted by the SDK can never sit more
  // than `MAX_SESSION_SLOTS` in the future of `currentSlot` (the swig
  // program enforces this on createSession). A blob claiming a longer
  // window was either forged or corrupted — fail fast at import instead of
  // surfacing an opaque on-chain rejection at first `account.send`.
  if (expiresAtSlot - currentSlot > MAX_SESSION_SLOTS) {
    throw new MalformedSessionBlobError(
      `expiresAtSlot (${expiresAtSlot}) is more than MAX_SESSION_SLOTS (${MAX_SESSION_SLOTS}) past currentSlot (${currentSlot}) — blob is forged or corrupted`,
    );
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
  if (
    typeof candidate.chainId !== "number" ||
    !Number.isFinite(candidate.chainId)
  ) {
    throw new MalformedSessionBlobError(
      "`chainId` must be a finite number",
    );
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
