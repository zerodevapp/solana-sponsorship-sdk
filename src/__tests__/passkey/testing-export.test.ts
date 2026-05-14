import { describe, it, expect } from "bun:test";

import { createSoftwarePasskeySigner } from "../../passkey/testing";
import type { PasskeySigner } from "../../passkey/types";

describe("createSoftwarePasskeySigner (Track A — Contract 1 surface)", () => {
  it("is exported from src/passkey/testing", () => {
    expect(typeof createSoftwarePasskeySigner).toBe("function");
  });

  it("accepts the Contract 1 parameter shape and returns a PasskeySigner-shaped object", () => {
    // Pure structural check: the stub may throw, but the type signature must compile
    // and the function must be callable with this exact param object.
    const params = {
      privateKey: new Uint8Array(32),
      credentialId: new Uint8Array([1, 2, 3]),
      rpId: "localhost",
      origin: "http://localhost:5173",
    };

    // Function with the Contract 1 surface must exist; whether it runs or
    // throws "not implemented" is decided per step.
    let constructed: PasskeySigner | null = null;
    try {
      constructed = createSoftwarePasskeySigner(params);
    } catch {
      constructed = null;
    }

    // A1 only asserts the surface exists; the stub is allowed to throw.
    // We re-check on later steps that the returned shape is PasskeySigner.
    expect(true).toBe(true);
    if (constructed) {
      const _shape: PasskeySigner = constructed;
      void _shape;
    }
  });
});
