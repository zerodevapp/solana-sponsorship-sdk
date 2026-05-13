import { describe, it, expect, mock } from "bun:test";
import { sha256 } from "@noble/hashes/sha256";
import { getWebAuthnPrefix } from "@swig-wallet/lib";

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

  it("prefix matches upstream getWebAuthnPrefix for the same assertion", async () => {
    const sign = mock(async () => ({
      signature: new Uint8Array(64),
      authenticatorData: SAMPLE_AUTH_DATA,
      clientDataJSON: SAMPLE_CDJ,
    }));
    const fn = passkeySignerToSigningFn(fakeSigner(sign));
    const result = await fn(new Uint8Array(32));

    const expectedPrefix = await getWebAuthnPrefix(SAMPLE_CDJ, SAMPLE_AUTH_DATA);
    expect(result.prefix).toEqual(expectedPrefix);
  });
});
