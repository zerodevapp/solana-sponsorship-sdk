export class InsufficientNativeFunding extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InsufficientNativeFunding";
  }
}

export class UnsupportedNativeFundingRoute extends Error {
  constructor(message = "Jupiter did not return a qualified native SOL route") {
    super(message);
    this.name = "UnsupportedNativeFundingRoute";
  }
}
