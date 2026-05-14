import { describe, it, expect } from "bun:test";
import { p256 } from "@noble/curves/p256";
import { sha256 } from "@noble/hashes/sha2";

import { createSoftwarePasskeySigner } from "../../passkey/testing";
import { testPasskeyKeypair } from "./helpers";

const td = new TextDecoder();
const N = BigInt("0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551");
const HALF_N = N >> 1n;

function bytesToBig(b: Uint8Array): bigint {
  let n = 0n;
  for (const byte of b) n = (n << 8n) | BigInt(byte);
  return n;
}

describe("createSoftwarePasskeySigner — end-to-end signature shape (A3)", () => {
  const { publicKey, privateKey } = testPasskeyKeypair(7);
  const credentialId = new Uint8Array([1, 2, 3]);
  const rpId = "localhost";
  const origin = "http://localhost:5173";
  const challenge = new Uint8Array(32); // all zeros

  it("returns a PasskeySigner shaped object with the input metadata", () => {
    const signer = createSoftwarePasskeySigner({ privateKey, credentialId, rpId, origin });
    expect(signer.rpId).toBe(rpId);
    expect(Array.from(signer.credentialId)).toEqual(Array.from(credentialId));
    expect(Array.from(signer.publicKeyBytes)).toEqual(Array.from(publicKey));
    expect(typeof signer.sign).toBe("function");
  });

  it("sign() returns 64-byte low-S signature, 37-byte authenticatorData, and webauthn.get clientDataJSON", async () => {
    const signer = createSoftwarePasskeySigner({ privateKey, credentialId, rpId, origin });
    const result = await signer.sign(challenge);

    expect(result.signature.length).toBe(64);
    expect(result.authenticatorData.length).toBe(37);

    const cdj = JSON.parse(td.decode(result.clientDataJSON));
    expect(cdj.type).toBe("webauthn.get");
    // base64url of 32 zero bytes is 43 chars of 'A' followed by no padding.
    expect(cdj.challenge).toBe("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
    expect(cdj.origin).toBe(origin);

    const sBig = bytesToBig(result.signature.subarray(32));
    expect(sBig <= HALF_N).toBe(true);
    expect(sBig).toBeGreaterThan(0n);
  });

  it("sign() produces a signature that verifies against the public key + (authData || sha256(clientDataJSON))", async () => {
    const signer = createSoftwarePasskeySigner({ privateKey, credentialId, rpId, origin });
    const result = await signer.sign(challenge);

    const message = new Uint8Array(result.authenticatorData.length + 32);
    message.set(result.authenticatorData, 0);
    message.set(sha256(result.clientDataJSON), result.authenticatorData.length);

    // p256.verify takes the digest path: sig over sha256(message), pubkey, digest.
    const ok = p256.verify(result.signature, sha256(message), publicKey, { lowS: true });
    expect(ok).toBe(true);
  });

  it("is fully deterministic — two calls with the same inputs yield byte-identical output (snapshot)", async () => {
    const signer = createSoftwarePasskeySigner({ privateKey, credentialId, rpId, origin });
    const a = await signer.sign(challenge);
    const b = await signer.sign(challenge);
    expect(Array.from(a.signature)).toEqual(Array.from(b.signature));
    expect(Array.from(a.authenticatorData)).toEqual(Array.from(b.authenticatorData));
    expect(Array.from(a.clientDataJSON)).toEqual(Array.from(b.clientDataJSON));
  });

  it("matches the committed fixture vector (regression snapshot)", async () => {
    const signer = createSoftwarePasskeySigner({ privateKey, credentialId, rpId, origin });
    const result = await signer.sign(challenge);

    // Fixture: bytes captured the first time A3 went green with the params above.
    // Stable because @noble/curves p256.sign is RFC 6979 (deterministic).
    expect(toHex(result.signature)).toBe(FIXTURE_SIGNATURE_HEX);
    expect(toHex(result.authenticatorData)).toBe(FIXTURE_AUTH_DATA_HEX);
    expect(td.decode(result.clientDataJSON)).toBe(FIXTURE_CLIENT_DATA_JSON);
  });
});

function toHex(b: Uint8Array): string {
  let s = "";
  for (const x of b) s += x.toString(16).padStart(2, "0");
  return s;
}

// --- Fixture vectors (filled in after first green run; see A3 step in plan) ---
// Inputs: testPasskeyKeypair(7), credentialId [1,2,3], rpId='localhost',
//         origin='http://localhost:5173', challenge=Uint8Array(32) zeros.
const FIXTURE_CLIENT_DATA_JSON =
  '{"type":"webauthn.get","challenge":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","origin":"http://localhost:5173"}';
const FIXTURE_AUTH_DATA_HEX =
  "49960de5880e8c687434170f6476605b8fe4aeb9a28632c7995cf3ba831d97630500000000";
const FIXTURE_SIGNATURE_HEX =
  "3238bb8fb08f29b9bcb4f47ae5ab2b8c35d6acebe0a6cb9eb01272e9e50b43f87269b01dfbb1545a7c2503f778b6224b5bfc546511d31f6f5cee9ab7510729d4";
