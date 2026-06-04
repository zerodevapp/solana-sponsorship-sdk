import { describe, it, expect, afterAll, beforeEach, mock } from "bun:test";
import { createBrowserPasskeySigner, derToRawLowS } from "../../passkey/signer";

// setCredentialGetter replaces globalThis.navigator; bun runs every test file
// in one process, so restore the original or the mock leaks into other files
// (e.g. tests of the no-WebAuthn guard, which need navigator.credentials absent).
const savedNavigatorDescriptor = Object.getOwnPropertyDescriptor(
  globalThis,
  "navigator",
);
afterAll(() => {
  if (savedNavigatorDescriptor) {
    Object.defineProperty(globalThis, "navigator", savedNavigatorDescriptor);
  } else {
    delete (globalThis as { navigator?: unknown }).navigator;
  }
});

describe("createBrowserPasskeySigner", () => {
  let credentialsGet: ReturnType<typeof mock>;

  beforeEach(() => {
    credentialsGet = mock(async (opts: CredentialRequestOptions) => ({
      response: {
        signature: derEncode64ByteSig(new Uint8Array(64).fill(7)),
        authenticatorData: new Uint8Array(37).fill(1),
        clientDataJSON: new TextEncoder().encode(
          JSON.stringify({ type: "webauthn.get", challenge: opts.publicKey?.challenge, origin: "https://app.test" }),
        ),
      },
    }));
    setCredentialGetter(credentialsGet);
  });

  it("calls navigator.credentials.get with rpId and credentialId", async () => {
    const credentialId = new Uint8Array([1, 2, 3]);
    const signer = createBrowserPasskeySigner({
      credentialId,
      publicKeyBytes: new Uint8Array(33),
      rpId: "app.test",
    });

    await signer.sign(new Uint8Array(32).fill(9));

    const call = credentialsGet.mock.calls[0][0];
    expect(call.publicKey.rpId).toBe("app.test");
    expect(call.publicKey.allowCredentials[0].id).toEqual(credentialId);
  });

  it("returns raw 64-byte low-S r||s signature", async () => {
    const signer = createBrowserPasskeySigner({
      credentialId: new Uint8Array([1]),
      publicKeyBytes: new Uint8Array(33),
      rpId: "app.test",
    });

    const result = await signer.sign(new Uint8Array(32));

    expect(result.signature.length).toBe(64);
  });

  it("throws a clear error when no credential is returned", async () => {
    credentialsGet = mock(async () => null);
    setCredentialGetter(credentialsGet);
    const signer = createBrowserPasskeySigner({
      credentialId: new Uint8Array([1]),
      publicKeyBytes: new Uint8Array(33),
      rpId: "app.test",
    });

    await expect(signer.sign(new Uint8Array(32))).rejects.toThrow("passkey signing failed: no credential returned");
  });

  it("wraps browser credential errors with passkey signing context", async () => {
    credentialsGet = mock(async () => { throw new Error("not allowed"); });
    setCredentialGetter(credentialsGet);
    const signer = createBrowserPasskeySigner({
      credentialId: new Uint8Array([1]),
      publicKeyBytes: new Uint8Array(33),
      rpId: "app.test",
    });

    await expect(signer.sign(new Uint8Array(32))).rejects.toThrow("passkey signing failed: not allowed");
  });
});

function setCredentialGetter(get: ReturnType<typeof mock>): void {
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { credentials: { get } },
  });
}

describe("derToRawLowS (unit)", () => {
  const N = BigInt("0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551");

  it("strips leading 0x00 padding from r when high bit is set", () => {
    // r[0] = 0x80 triggers DER's mandatory 0x00 prefix for non-negative integers.
    // After parsing, trimOrPadTo32 must strip the prefix and preserve the raw byte.
    const r = new Uint8Array(32).fill(7);
    r[0] = 0x80;
    const s = new Uint8Array(32).fill(3);
    const der = derEncodeIntegers(r, s);
    const sig = derToRawLowS(der);
    expect(sig.length).toBe(64);
    expect(sig[0]).toBe(0x80); // leading byte preserved, 0x00 prefix stripped
  });

  it("normalises high-S to low-S (N - s)", () => {
    // s = N - 1 is in the upper half; low-S normalisation must produce 1.
    const sVal = N - 1n;
    const r = new Uint8Array(32).fill(5);
    // Serialise sVal to 32 BE bytes
    const sBuf = new Uint8Array(32);
    let tmp = sVal;
    for (let i = 31; i >= 0; i--) { sBuf[i] = Number(tmp & 0xffn); tmp >>= 8n; }
    // sBuf[0] will have its high bit set (N starts with 0xFF…) — encoder adds 0x00 prefix.
    const der = derEncodeIntegers(r, sBuf);
    const sig = derToRawLowS(der);
    expect(sig.length).toBe(64);
    // N - (N - 1) = 1, so last 32 bytes of sig should be [0,0,...,0,1]
    const expectedS = new Uint8Array(32);
    expectedS[31] = 0x01;
    expect(sig.subarray(32)).toEqual(expectedS);
  });

  it("throws on DER long-form length encoding", () => {
    // Construct a SEQUENCE with long-form length byte (0x81 means 1 length byte follows).
    const longForm = new Uint8Array([0x30, 0x81, 0x44, 0x02, 0x20, ...new Uint8Array(32).fill(1),
                                     0x02, 0x20, ...new Uint8Array(32).fill(2)]);
    expect(() => derToRawLowS(longForm)).toThrow("unsupported DER long-form length");
  });

  it("throws when DER contains trailing bytes outside the sequence", () => {
    const valid = derEncode64ByteSig(new Uint8Array(64).fill(7));
    const trailing = new Uint8Array(valid.length + 1);
    trailing.set(valid);
    trailing[valid.length] = 0x00;

    expect(() => derToRawLowS(trailing)).toThrow("bad DER signature length");
  });

  it("throws when high-bit integers omit DER positive padding", () => {
    const raw = new Uint8Array(64).fill(7);
    raw[0] = 0x80;

    expect(() => derToRawLowS(derEncode64ByteSig(raw))).toThrow("bad DER r");
  });
});

function derEncode64ByteSig(raw: Uint8Array): Uint8Array {
  // Helper: wrap a 64-byte r||s in a minimal DER envelope so signer.ts has work to do.
  const r = raw.subarray(0, 32);
  const s = raw.subarray(32, 64);
  const der = new Uint8Array(2 + 2 + 32 + 2 + 32);
  der[0] = 0x30; der[1] = 2 + 32 + 2 + 32;
  der[2] = 0x02; der[3] = 32; der.set(r, 4);
  der[4 + 32] = 0x02; der[5 + 32] = 32; der.set(s, 6 + 32);
  return der;
}

/**
 * DER-encodes r and s integers, adding a 0x00 padding byte before any value
 * whose high bit is set (i.e. first byte >= 0x80), as required by DER for
 * non-negative integers.
 */
function derEncodeIntegers(r: Uint8Array, s: Uint8Array): Uint8Array {
  const rPad = r[0] >= 0x80 ? 1 : 0;
  const sPad = s[0] >= 0x80 ? 1 : 0;
  const rLen = 32 + rPad;
  const sLen = 32 + sPad;
  // SEQUENCE payload: 0x02 + rLen-byte + rPad + r  +  0x02 + sLen-byte + sPad + s
  const seqLen = 2 + rLen + 2 + sLen;
  const der = new Uint8Array(2 + seqLen);
  let i = 0;
  der[i++] = 0x30; der[i++] = seqLen;
  der[i++] = 0x02; der[i++] = rLen;
  if (rPad) der[i++] = 0x00;
  der.set(r, i); i += 32;
  der[i++] = 0x02; der[i++] = sLen;
  if (sPad) der[i++] = 0x00;
  der.set(s, i);
  return der;
}
