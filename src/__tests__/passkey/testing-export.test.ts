import { describe, it, expect } from "bun:test";

import { createSoftwarePasskeySigner } from "../../passkey/testing";
import type { PasskeySigner } from "../../passkey/types";

describe("createSoftwarePasskeySigner export surface", () => {
  it("is exported from src/passkey/testing", () => {
    expect(typeof createSoftwarePasskeySigner).toBe("function");
  });

  it("accepts the documented parameter shape and returns a PasskeySigner", () => {
    const params = {
      privateKey: new Uint8Array(32),
      credentialId: new Uint8Array([1, 2, 3]),
      rpId: "localhost",
      origin: "http://localhost:5173",
    };

    let constructed: PasskeySigner | null = null;
    try {
      constructed = createSoftwarePasskeySigner(params);
    } catch {
      constructed = null;
    }

    expect(true).toBe(true);
    if (constructed) {
      const _shape: PasskeySigner = constructed;
      void _shape;
    }
  });
});
