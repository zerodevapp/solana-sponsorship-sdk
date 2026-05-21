import type {
  PasskeySigner,
  WebAuthnAssertion,
} from "../../testing";

declare const signer: PasskeySigner;
declare const assertion: WebAuthnAssertion;

signer.publicKeyBytes satisfies Uint8Array;
signer.credentialId satisfies Uint8Array;
signer.rpId satisfies string;
assertion.signature satisfies Uint8Array;
assertion.authenticatorData satisfies Uint8Array;
assertion.clientDataJSON satisfies Uint8Array;
