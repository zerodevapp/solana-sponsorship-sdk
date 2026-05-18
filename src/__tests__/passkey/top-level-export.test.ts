import { describe, it, expect } from "bun:test";

import {
  coseToCompressedP256,
  extractCompressedP256,
  spkiToCompressedP256,
} from "../../index";
import * as passkey from "../../passkey";

describe("top-level SDK exports for pubkey helpers", () => {
  it("exports coseToCompressedP256, spkiToCompressedP256, extractCompressedP256 from the SDK root", () => {
    expect(typeof coseToCompressedP256).toBe("function");
    expect(typeof spkiToCompressedP256).toBe("function");
    expect(typeof extractCompressedP256).toBe("function");
  });

  it("also re-exports them on the passkey namespace", () => {
    expect(typeof passkey.coseToCompressedP256).toBe("function");
    expect(typeof passkey.spkiToCompressedP256).toBe("function");
    expect(typeof passkey.extractCompressedP256).toBe("function");
  });
});
