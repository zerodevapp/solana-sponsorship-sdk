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

  constructor(
    message: string,
    readonly cause: unknown,
  ) {
    super(message);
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

export abstract class ConfirmationError extends Error {
  constructor(
    readonly walletAddress: Address,
    readonly signature: string,
    readonly kind: "failed" | "timeout",
    message: string,
  ) {
    super(message);
  }
}

export class WalletConfirmationError extends ConfirmationError {
  readonly name = "WalletConfirmationError";
}

export class SessionConfirmationError extends ConfirmationError {
  readonly name = "SessionConfirmationError";
}

export class MalformedSessionBlobError extends Error {
  readonly name = "MalformedSessionBlobError";

  constructor(
    readonly reason: string,
    readonly cause?: unknown,
  ) {
    super(`importSession: malformed session blob: ${reason}`);
  }
}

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

export class UnexportableSessionError extends Error {
  readonly name = "UnexportableSessionError";

  constructor(
    readonly reason: string,
    readonly cause?: unknown,
  ) {
    super(`exportSession: cannot serialize session signer: ${reason}`);
  }
}

export class CredentialMismatchError extends Error {
  readonly name = "CredentialMismatchError";

  constructor(
    readonly credentialIdHex: string,
    readonly field: "rpId" | "publicKeyBytes" | "credentialId",
  ) {
    super(
      `credential cache: existing entry for credentialId ${credentialIdHex} has a different ${field}. The cache is keyed by credentialId and refuses to overwrite — pass a distinct credentialId or clear the client before re-attaching.`,
    );
  }
}
