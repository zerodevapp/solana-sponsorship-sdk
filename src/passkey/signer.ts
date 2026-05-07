import type { PasskeySigner, WebAuthnAssertion } from "./types";

export function createBrowserPasskeySigner(params: {
  credentialId: Uint8Array;
  publicKeyBytes: Uint8Array;
  rpId: string;
}): PasskeySigner {
  return {
    credentialId: params.credentialId,
    publicKeyBytes: params.publicKeyBytes,
    rpId: params.rpId,
    sign: async (challenge: Uint8Array): Promise<WebAuthnAssertion> => {
      const cred = (await navigator.credentials.get({
        publicKey: {
          challenge,
          rpId: params.rpId,
          allowCredentials: [{ type: "public-key", id: params.credentialId }],
          userVerification: "required",
        },
      })) as PublicKeyCredential & { response: AuthenticatorAssertionResponse };

      const r = new Uint8Array(cred.response.signature);
      return {
        signature: derToRawLowS(r),
        authenticatorData: new Uint8Array(cred.response.authenticatorData),
        clientDataJSON: new Uint8Array(cred.response.clientDataJSON),
      };
    },
  };
}

export function derToRawLowS(der: Uint8Array): Uint8Array {
  if (der[0] !== 0x30) throw new Error("bad DER signature");
  if (der[1] & 0x80) throw new Error("unsupported DER long-form length");
  let i = 2;
  if (der[i++] !== 0x02) throw new Error("bad DER r");
  const rLen = der[i++];
  let r = der.slice(i, i + rLen); i += rLen;
  if (der[i++] !== 0x02) throw new Error("bad DER s");
  const sLen = der[i++];
  let s = der.slice(i, i + sLen);
  r = trimOrPadTo32(r);
  s = trimOrPadTo32(s);
  const N = BigInt("0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551");
  const HALF = N >> 1n;
  const sBig = bytesToBig(s);
  const sLow = sBig > HALF ? N - sBig : sBig;
  const out = new Uint8Array(64);
  out.set(r, 0);
  out.set(bigTo32Bytes(sLow), 32);
  return out;
}

function trimOrPadTo32(b: Uint8Array): Uint8Array {
  if (b.length === 32) return b;
  if (b.length === 33 && b[0] === 0x00) return b.subarray(1);
  if (b.length < 32) {
    const padded = new Uint8Array(32);
    padded.set(b, 32 - b.length);
    return padded;
  }
  throw new Error("integer too large");
}

function bytesToBig(b: Uint8Array): bigint {
  let n = 0n;
  for (const byte of b) n = (n << 8n) | BigInt(byte);
  return n;
}

function bigTo32Bytes(n: bigint): Uint8Array {
  const out = new Uint8Array(32);
  for (let i = 31; i >= 0; i--) { out[i] = Number(n & 0xffn); n >>= 8n; }
  return out;
}
