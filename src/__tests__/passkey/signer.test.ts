import { describe, it, expect, beforeEach, mock } from "bun:test";
import { createBrowserPasskeySigner } from "../../passkey/signer";

describe("createBrowserPasskeySigner", () => {
  let credentialsGet: ReturnType<typeof mock>;

  beforeEach(() => {
    credentialsGet = mock(async (opts: any) => ({
      response: {
        signature: derEncode64ByteSig(new Uint8Array(64).fill(7)),
        authenticatorData: new Uint8Array(37).fill(1),
        clientDataJSON: new TextEncoder().encode(
          JSON.stringify({ type: "webauthn.get", challenge: opts.publicKey.challenge, origin: "https://app.test" }),
        ),
      },
    }));
    (globalThis as any).navigator = { credentials: { get: credentialsGet } };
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
