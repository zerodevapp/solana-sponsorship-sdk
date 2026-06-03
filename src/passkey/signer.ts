import type { PasskeySigner, WebAuthnAssertion } from "./types.js";

/**
 * Whether `createBrowserPasskeySigner` can produce a signature in this
 * environment — owned here, beside the only code that touches WebAuthn.
 */
export const browserPasskeySignerAvailable = (): boolean =>
  typeof navigator !== "undefined" &&
  typeof navigator.credentials !== "undefined";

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
      let cred: Credential | null;
      try {
        cred = await navigator.credentials.get({
          publicKey: {
            challenge,
            rpId: params.rpId,
            allowCredentials: [{ type: "public-key", id: params.credentialId }],
            userVerification: "required",
          },
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`passkey signing failed: ${message}`);
      }

      if (!cred) throw new Error("passkey signing failed: no credential returned");
      const response = (cred as PublicKeyCredential).response as AuthenticatorAssertionResponse | undefined;
      if (!response?.signature || !response.authenticatorData || !response.clientDataJSON) {
        throw new Error("passkey signing failed: invalid assertion response");
      }

      return {
        signature: derToRawLowS(new Uint8Array(response.signature)),
        authenticatorData: new Uint8Array(response.authenticatorData),
        clientDataJSON: new Uint8Array(response.clientDataJSON),
      };
    },
  };
}

export function derToRawLowS(der: Uint8Array): Uint8Array {
  if (der.length < 2 || der[0] !== 0x30) throw new Error("bad DER signature");
  if (der[1] & 0x80) throw new Error("unsupported DER long-form length");
  if (der[1] !== der.length - 2) throw new Error("bad DER signature length");
  let i = 2;
  const parsedR = readDerInteger(der, i, "r");
  i = parsedR.next;
  const parsedS = readDerInteger(der, i, "s");
  i = parsedS.next;
  if (i !== der.length) throw new Error("bad DER signature length");

  const r = trimOrPadTo32(parsedR.value);
  const s = trimOrPadTo32(parsedS.value);
  const N = BigInt("0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551");
  const HALF = N >> 1n;
  const sBig = bytesToBig(s);
  const sLow = sBig > HALF ? N - sBig : sBig;
  const out = new Uint8Array(64);
  out.set(r, 0);
  out.set(bigTo32Bytes(sLow), 32);
  return out;
}

function readDerInteger(der: Uint8Array, offset: number, label: "r" | "s"): { value: Uint8Array; next: number } {
  let i = offset;
  if (i >= der.length || der[i++] !== 0x02) throw new Error(`bad DER ${label}`);
  if (i >= der.length) throw new Error("bad DER signature length");
  const len = der[i++];
  if (len & 0x80) throw new Error("unsupported DER long-form length");
  if (len === 0) throw new Error(`bad DER ${label}`);
  if (i + len > der.length) throw new Error("bad DER signature length");

  const value = der.subarray(i, i + len);
  if (value[0] & 0x80) throw new Error(`bad DER ${label}`);
  if (value.length > 1 && value[0] === 0x00 && (value[1] & 0x80) === 0) throw new Error(`bad DER ${label}`);
  return { value, next: i + len };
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
