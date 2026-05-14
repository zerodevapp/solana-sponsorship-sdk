import { describe, it, expect } from "bun:test";
import { sha256 } from "@noble/hashes/sha2";

import {
  buildAuthenticatorData,
  buildClientDataJSON,
} from "../../passkey/testing";

const td = new TextDecoder();

describe("buildClientDataJSON (Contract 1)", () => {
  it("emits a stable JSON byte sequence for a fixed challenge and origin", () => {
    // 32-byte challenge filled with 0xAB so the base64url encoding is deterministic.
    const challenge = new Uint8Array(32).fill(0xab);
    const origin = "http://localhost:5173";

    const out = buildClientDataJSON({ challenge, origin });

    // base64url of 32 bytes of 0xAB:
    //   raw bytes -> base64 -> base64url (replace + with -, / with _, strip =)
    // 0xAB repeated 32 times -> "q6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq6s"
    const expectedJson =
      '{"type":"webauthn.get","challenge":"q6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq6s","origin":"http://localhost:5173"}';
    expect(td.decode(out)).toBe(expectedJson);

    // Stable across calls.
    const out2 = buildClientDataJSON({ challenge, origin });
    expect(Array.from(out2)).toEqual(Array.from(out));
  });

  it("includes the exact origin verbatim and uses the webauthn.get type", () => {
    const out = buildClientDataJSON({
      challenge: new Uint8Array([0, 1, 2, 3]),
      origin: "https://example.test:8443",
    });
    const json = JSON.parse(td.decode(out));
    expect(json.type).toBe("webauthn.get");
    expect(json.origin).toBe("https://example.test:8443");
    // base64url of [0,1,2,3] => "AAECAw"
    expect(json.challenge).toBe("AAECAw");
  });
});

describe("buildAuthenticatorData (Contract 1)", () => {
  it("returns sha256(rpId) || 0x05 || 0x00*4 with defaults (UV=true, counter=0)", () => {
    const out = buildAuthenticatorData({ rpId: "localhost" });

    // Fixed fixture: sha256('localhost') = 1fe9f1e30e498a0e7e6f1bb37e7c34f87f6e4cefef9e3fefb31c41fb1c2c2e3c (not yet)
    // Compute the expected bytes from sha256 directly — the contract is that the
    // first 32 bytes ARE sha256(rpId), so the test asserts that mathematical relation.
    const expected = new Uint8Array(37);
    expected.set(sha256(new TextEncoder().encode("localhost")), 0);
    expected[32] = 0x05; // UV (0x04) | UP (0x01)
    expected[33] = 0x00;
    expected[34] = 0x00;
    expected[35] = 0x00;
    expected[36] = 0x00;

    expect(out.length).toBe(37);
    expect(Array.from(out)).toEqual(Array.from(expected));
  });

  it("clears the UV bit when userVerified=false but keeps UP set", () => {
    const out = buildAuthenticatorData({ rpId: "localhost", userVerified: false });
    expect(out[32]).toBe(0x01);
  });

  it("encodes counter as big-endian uint32", () => {
    const out = buildAuthenticatorData({ rpId: "localhost", counter: 0x01020304 });
    expect(out[33]).toBe(0x01);
    expect(out[34]).toBe(0x02);
    expect(out[35]).toBe(0x03);
    expect(out[36]).toBe(0x04);
  });

  it("hashes the rpId argument so different rpIds yield different first 32 bytes", () => {
    const a = buildAuthenticatorData({ rpId: "localhost" });
    const b = buildAuthenticatorData({ rpId: "example.test" });
    expect(a.subarray(0, 32)).not.toEqual(b.subarray(0, 32));
  });
});
