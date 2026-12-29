import type {
  Address,
  Commitment,
  KeyPairSigner,
} from "@solana/kit";
import type { KitInstruction, SigningResult } from "@swig-wallet/lib";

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
  signer: KeyPairSigner;
  expiresAtSlot: bigint;
};

export type SignatureConfirmationOptions = {
  commitment?: Commitment;
  maxAttempts?: number;
  intervalMs?: number;
  searchTransactionHistory?: boolean;
};

export type SignatureConfirmationSettings = {
  commitment: Commitment;
  maxAttempts: number;
  intervalMs: number;
  searchTransactionHistory: boolean;
};

export type SignatureConfirmationResult =
  | { kind: "confirmed" }
  | { kind: "failed"; message: string }
  | { kind: "unknown"; message: string; blockhashExpired?: true }
  | { kind: "timeout"; message: string };

export type CompileWithSponsorParams = {
  feePayer: Address;
  instructions: KitInstruction[];
  latestBlockhash: { blockhash: string; lastValidBlockHeight: bigint };
  extraSigner: KeyPairSigner | null;
};

export type UpstreamSigningFn = (message: Uint8Array) => Promise<SigningResult>;
