import { describe, expect, it } from "bun:test";

import packageJson from "../../../package.json";

describe("passkey package dependencies", () => {
  it("declares @swig-wallet/lib because public passkey modules import it directly", () => {
    expect(packageJson.dependencies["@swig-wallet/lib"]).toBe("1.9.1");
  });
});
