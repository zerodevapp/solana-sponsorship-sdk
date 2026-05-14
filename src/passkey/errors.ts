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
