import { describe, it, expect } from "bun:test";

import { passkeySignerToSigningFn } from "../../passkey/signing-fn";
import { createSoftwarePasskeySigner } from "../../passkey/testing";
import { testPasskeyKeypair } from "./helpers";

describe("software signer ↔ passkeySignerToSigningFn round-trip", () => {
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

  it("builds the WebAuthnRawClientDataJson prefix (kind 2) embedding the verbatim clientDataJSON", async () => {
    const { privateKey } = testPasskeyKeypair(7);
    const signer = createSoftwarePasskeySigner({
      privateKey,
      credentialId: new Uint8Array([1, 2, 3]),
      rpId: "localhost",
      origin: "http://localhost:5173",
    });

    // Get the assertion bytes directly so we can recompute the expected prefix.
    // The raw path (kind 2) embeds the verbatim clientDataJSON — unlike the
    // getWebAuthnPrefix template-reconstruct path (kind 1) which mis-handles
    // clientDataJSON with extra fields and trips swig error 3026. See
    // passkey/signing-fn.ts.
    const challenge = new Uint8Array(32).fill(0x42);
    const direct = await signer.sign(challenge);
    const ad = direct.authenticatorData;
    const cdj = direct.clientDataJSON;
    const expectedPrefix = new Uint8Array(2 + 2 + ad.length + 2 + cdj.length);
    const view = new DataView(expectedPrefix.buffer);
    let o = 0;
    view.setUint16(o, 2, true); // R1AuthenticationKind.WebAuthnRawClientDataJson
    o += 2;
    view.setUint16(o, ad.length, true);
    o += 2;
    expectedPrefix.set(ad, o);
    o += ad.length;
    view.setUint16(o, cdj.length, true);
    o += 2;
    expectedPrefix.set(cdj, o);

    const signingFn = passkeySignerToSigningFn(signer);
    const result = await signingFn(challenge);

    expect(Array.from(result.prefix)).toEqual(Array.from(expectedPrefix));
  });
});
