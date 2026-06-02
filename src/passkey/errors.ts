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
