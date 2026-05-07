import type { Address } from "@solana/kit";

export type PasskeyWallet = {
  address: Address;
  credentialId: Uint8Array;
  publicKeyBytes: Uint8Array; // 33-byte compressed P-256
};

export type WebAuthnAssertion = {
  signature: Uint8Array;          // 64 bytes raw r||s, low-S normalized
  authenticatorData: Uint8Array;
  clientDataJSON: Uint8Array;
};

export type PasskeySigner = {
  publicKeyBytes: Uint8Array;
  credentialId: Uint8Array;
  rpId: string;
  sign: (challenge: Uint8Array) => Promise<WebAuthnAssertion>;
};

export type SessionKey = {
  signer: import("@solana/kit").KeyPairSigner;
  expiresAtSlot: bigint;
};
