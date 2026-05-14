import { describe, it, expect } from "bun:test";
import { getWebAuthnPrefix } from "@swig-wallet/lib";

import { passkeySignerToSigningFn } from "../../passkey/signing-fn";
import { createSoftwarePasskeySigner } from "../../passkey/testing";
import { testPasskeyKeypair } from "./helpers";

describe("software signer ↔ passkeySignerToSigningFn round-trip (A4)", () => {
  it("returns a SigningResult with the swig-required shape", async () => {
    const { privateKey } = testPasskeyKeypair(7);
    const signer = createSoftwarePasskeySigner({
      privateKey,
      credentialId: new Uint8Array([1, 2, 3]),
      rpId: "localhost",
      origin: "http://localhost:5173",
    });

    const challenge = new Uint8Array(32).fill(0x42);
    const signingFn = passkeySignerToSigningFn(signer);
    const result = await signingFn(challenge);

    expect(result.signature.length).toBe(64);
    expect(result.message.length).toBe(69); // 37 (authData) + 32 (sha256(clientDataJSON))
  });

  it("prefix matches getWebAuthnPrefix(clientDataJSON, authenticatorData) for the same assertion", async () => {
    const { privateKey } = testPasskeyKeypair(7);
    const signer = createSoftwarePasskeySigner({
      privateKey,
      credentialId: new Uint8Array([1, 2, 3]),
      rpId: "localhost",
      origin: "http://localhost:5173",
    });

    // Get the assertion bytes directly so we can recompute the expected prefix.
    const challenge = new Uint8Array(32).fill(0x42);
    const direct = await signer.sign(challenge);
    const expectedPrefix = await getWebAuthnPrefix(
      direct.clientDataJSON,
      direct.authenticatorData,
    );

    const signingFn = passkeySignerToSigningFn(signer);
    const result = await signingFn(challenge);

    expect(Array.from(result.prefix)).toEqual(Array.from(expectedPrefix));
  });
});
