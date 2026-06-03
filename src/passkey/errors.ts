import type { Address } from "@solana/kit";

export class SessionExpiredError extends Error {
  readonly name = "SessionExpiredError";

  constructor(
    readonly currentSlot: bigint,
    readonly expiresAtSlot: bigint,
  ) {
    super(
      `session expired: currentSlot=${currentSlot} >= expiresAtSlot=${expiresAtSlot}`,
    );
  }
}

export class SessionBootstrapError extends Error {
  readonly name = "SessionBootstrapError";
  readonly cause: unknown;

  constructor(message: string, cause: unknown) {
    super(message);
    this.cause = cause;
  }
}

export class WrongAccountError extends Error {
  readonly name = "WrongAccountError";

  constructor(
    readonly serializedWallet: string,
    readonly importingWallet: string,
  ) {
    super(
      `importSession: serialized walletAddress (${serializedWallet}) does not match account (${importingWallet})`,
    );
  }
}

export class AttachAccountMismatchError extends Error {
  readonly name = "AttachAccountMismatchError";

  constructor(
    readonly walletAddress: string,
    readonly reason: string,
  ) {
    super(
      `attachAccount: swig at ${walletAddress} does not match supplied credential: ${reason}`,
    );
  }
}

/**
 * Thrown by `client.passkey.createAccount` when the wallet was successfully
 * broadcast but its confirmation either timed out or surfaced an on-chain
 * failure. Carries the wallet `signature` and intended `walletAddress` so
 * callers can recover (look up the on-chain wallet, retry confirmation, or
 * surface a clear error to the user).
 */
export class WalletConfirmationError extends Error {
  readonly name = "WalletConfirmationError";

  constructor(
    readonly walletAddress: Address,
    readonly signature: string,
    readonly kind: "failed" | "timeout",
    message: string,
  ) {
    super(message);
  }
}

/**
 * Thrown by `account.createSession` (and the `session_failed` branch of
 * `client.passkey.createAccountWithSession`, wrapped in
 * `SessionBootstrapError`) when the session-creation transaction was
 * successfully broadcast but its confirmation either timed out or surfaced
 * an on-chain failure. Carries the session `signature` so callers can
 * recover (look up the on-chain session, retry confirmation, etc.).
 *
 * Distinct from `SessionExpiredError`, which signals the session's slot
 * window has already passed.
 */
export class SessionConfirmationError extends Error {
  readonly name = "SessionConfirmationError";

  constructor(
    readonly walletAddress: Address,
    readonly signature: string,
    readonly kind: "failed" | "timeout",
    message: string,
  ) {
    super(message);
  }
}

/**
 * Thrown by `account.importSession` when the supplied blob is not a valid
 * exported session payload (malformed JSON, wrong shape, wrong version).
 * Distinct from `WrongAccountError`, which signals a structurally valid
 * blob bound to a different account.
 */
export class MalformedSessionBlobError extends Error {
  readonly name = "MalformedSessionBlobError";

  constructor(
    readonly reason: string,
    readonly cause?: unknown,
  ) {
    super(`importSession: malformed session blob: ${reason}`);
  }
}

/**
 * Thrown by `account.importSession` when the supplied blob was structurally
 * valid and bound to this account's address, but was minted on a different
 * network (chainId mismatch). Distinct from `WrongAccountError` (different
 * wallet) and `MalformedSessionBlobError` (corrupt input): the blob itself
 * is healthy, but the on-chain session role lives on a chain the importing
 * client doesn't talk to. Consumers should discard the blob and re-mint.
 */
export class WrongNetworkError extends Error {
  readonly name = "WrongNetworkError";

  constructor(
    readonly serializedChainId: number,
    readonly importingChainId: number,
  ) {
    super(
      `importSession: serialized chainId (${serializedChainId}) does not match importing client chainId (${importingChainId})`,
    );
  }
}

/**
 * Thrown by `account.exportSession` when the session signer can't be
 * serialized — either the underlying `CryptoKey` was created without
 * `extractable: true`, or the JWK export from the host's Web Crypto
 * implementation didn't produce the expected `d` field (some older
 * browser/runtime combinations don't expose Ed25519 JWK export). Distinct
 * from `MalformedSessionBlobError` because there is no blob yet — the
 * problem is producer-side.
 */
export class UnexportableSessionError extends Error {
  readonly name = "UnexportableSessionError";

  constructor(
    readonly reason: string,
    readonly cause?: unknown,
  ) {
    super(`exportSession: cannot serialize session signer: ${reason}`);
  }
}

/**
 * Thrown by `client.passkey` cache layer when a re-used `credentialId`
 * arrives with a different `rpId` or `publicKeyBytes` than the cached
 * entry. Signals a programming bug or session-state corruption — should
 * not be silently swallowed.
 */
export class CredentialMismatchError extends Error {
  readonly name = "CredentialMismatchError";

  constructor(
    readonly credentialIdHex: string,
    readonly field: "rpId" | "publicKeyBytes",
  ) {
    super(
      `credential cache: existing entry for credentialId ${credentialIdHex} has a different ${field}. The cache is keyed by credentialId and refuses to overwrite — pass a distinct credentialId or clear the client before re-attaching.`,
    );
  }
}
