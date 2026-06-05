import { describe, it, expect, mock } from "bun:test";
import { sha256 } from "@noble/hashes/sha2";

import { passkeySignerToSigningFn } from "../../passkey/signing-fn";
import type { PasskeySigner } from "../../passkey/types";

function fakeSigner(
  sign: PasskeySigner["sign"],
): PasskeySigner {
  return {
    publicKeyBytes: new Uint8Array(33),
    credentialId: new Uint8Array([1]),
    rpId: "x",
    sign,
  };
}

const SAMPLE_CDJ = new TextEncoder().encode(
  '{"type":"webauthn.get","challenge":"AAAA","origin":"https://app.test","crossOrigin":false}',
);
const SAMPLE_AUTH_DATA = new Uint8Array(37);
for (let i = 0; i < 37; i++) SAMPLE_AUTH_DATA[i] = i;

describe("passkeySignerToSigningFn", () => {
  it("calls signer.sign with the upstream-provided challenge bytes", async () => {
    const sign = mock(async () => ({
      signature: new Uint8Array(64),
      authenticatorData: SAMPLE_AUTH_DATA,
      clientDataJSON: SAMPLE_CDJ,
    }));
    const fn = passkeySignerToSigningFn(fakeSigner(sign));

    const challenge = new Uint8Array(32).fill(0xab);
    await fn(challenge);

    expect(sign).toHaveBeenCalledTimes(1);
    expect(sign.mock.calls[0][0]).toEqual(challenge);
  });

  it("returns message = authData || SHA256(clientDataJSON)", async () => {
    const sign = mock(async () => ({
      signature: new Uint8Array(64).fill(7),
      authenticatorData: SAMPLE_AUTH_DATA,
      clientDataJSON: SAMPLE_CDJ,
    }));
    const fn = passkeySignerToSigningFn(fakeSigner(sign));
    const result = await fn(new Uint8Array(32));

    const expected = new Uint8Array(SAMPLE_AUTH_DATA.length + 32);
    expected.set(SAMPLE_AUTH_DATA, 0);
    expected.set(sha256(SAMPLE_CDJ), SAMPLE_AUTH_DATA.length);

    expect(result.message).toEqual(expected);
  });

  it("forwards the 64-byte raw signature unchanged", async () => {
    const sig = new Uint8Array(64);
    for (let i = 0; i < 64; i++) sig[i] = i + 1;
    const sign = mock(async () => ({
      signature: sig,
      authenticatorData: SAMPLE_AUTH_DATA,
      clientDataJSON: SAMPLE_CDJ,
    }));
    const fn = passkeySignerToSigningFn(fakeSigner(sign));
    const result = await fn(new Uint8Array(32));

    expect(result.signature).toEqual(sig);
  });

  it("builds the WebAuthnRawClientDataJson prefix (auth_type=2, embeds verbatim clientDataJSON)", async () => {
    // We intentionally do NOT use swig-ts's getWebAuthnPrefix (the WebAuthn=1
    // template-reconstruct path): it rebuilds clientDataJSON from a fixed
    // {type,challenge,origin,crossOrigin} template and cannot reproduce extra
    // fields some authenticators emit (e.g. Chromium's intermittent
    // "other_keys_can_be_added_here"), causing swig error 3026. The raw path
    // (kind 2) embeds the verbatim clientDataJSON so the program extracts the
    // challenge by field name and tolerates extra fields.
    const sign = mock(async () => ({
      signature: new Uint8Array(64),
      authenticatorData: SAMPLE_AUTH_DATA,
      clientDataJSON: SAMPLE_CDJ,
    }));
    const fn = passkeySignerToSigningFn(fakeSigner(sign));
    const result = await fn(new Uint8Array(32));

    const expected = new Uint8Array(
      2 + 2 + SAMPLE_AUTH_DATA.length + 2 + SAMPLE_CDJ.length,
    );
    const view = new DataView(expected.buffer);
    let o = 0;
    view.setUint16(o, 2, true); // R1AuthenticationKind.WebAuthnRawClientDataJson
    o += 2;
    view.setUint16(o, SAMPLE_AUTH_DATA.length, true);
    o += 2;
    expected.set(SAMPLE_AUTH_DATA, o);
    o += SAMPLE_AUTH_DATA.length;
    view.setUint16(o, SAMPLE_CDJ.length, true);
    o += 2;
    expected.set(SAMPLE_CDJ, o);

    expect(result.prefix).toEqual(expected);
  });
});
