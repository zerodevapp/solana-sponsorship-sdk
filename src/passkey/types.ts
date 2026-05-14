import type {
  Address,
  compileTransaction,
  IInstruction,
  KeyPairSigner,
  Rpc,
  SolanaRpcApi,
} from "@solana/kit";
import type { KitInstruction, SigningResult } from "@swig-wallet/lib";

import type { SponsorshipRpc } from "../sponsorship";
import type { SessionBootstrapError } from "./errors";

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

export type BuildCreatePasskeyWalletTxParams = {
  sponsorshipRpc: SponsorshipRpc;
  solanaRpc: Rpc<SolanaRpcApi>;
  passkeyPublicKeyBytes: Uint8Array;
  walletId?: Uint8Array;
};

export type BuildCreatePasskeyWalletTxResult = {
  message: Parameters<typeof compileTransaction>[0];
  walletAddress: Address;
  walletId: Uint8Array;
};

export type CreatePasskeyWalletParams = {
  sponsorshipRpc: SponsorshipRpc;
  solanaRpc: Rpc<SolanaRpcApi>;
  credentialId: Uint8Array;
  publicKeyBytes: Uint8Array;
  walletId?: Uint8Array;
};

export type BuildPasskeySignedTransactionParams = {
  wallet: Address;
  signer: PasskeySigner;
  sponsorshipRpc: SponsorshipRpc;
  solanaRpc: Rpc<SolanaRpcApi>;
  innerInstructions: IInstruction[];
};

export type CreateSessionKeyParams = {
  wallet: Address;
  passkeySigner: PasskeySigner;
  durationSlots: bigint;
  sponsorshipRpc: SponsorshipRpc;
  solanaRpc: Rpc<SolanaRpcApi>;
};

export type BuildSessionSignedTransactionParams = {
  wallet: Address;
  session: SessionKey;
  innerInstructions: IInstruction[];
  sponsorshipRpc: SponsorshipRpc;
  solanaRpc: Rpc<SolanaRpcApi>;
};

export type CreatePasskeyWalletWithSessionParams = CreatePasskeyWalletParams & {
  passkeySigner: PasskeySigner;
  sessionDurationSlots: bigint;
  walletConfirmation?: WalletConfirmationOptions;
};

export type WalletConfirmationOptions = {
  commitment?: "processed" | "confirmed" | "finalized";
  maxAttempts?: number;
  intervalMs?: number;
  searchTransactionHistory?: boolean;
};

export type WalletConfirmationSettings = {
  commitment: "processed" | "confirmed" | "finalized";
  maxAttempts: number;
  intervalMs: number;
  searchTransactionHistory: boolean;
};

export type WalletConfirmationResult =
  | { kind: "confirmed" }
  | { kind: "failed"; message: string }
  | { kind: "timeout"; message: string };

export type CreatePasskeyWalletWithSessionResult =
  | {
      wallet: PasskeyWallet;
      walletSignature: string;
      session: SessionKey;
      sessionSignature: string;
    }
  | {
      wallet: PasskeyWallet;
      walletSignature: string;
      sessionError: SessionBootstrapError;
    };

export type CompileWithSponsorParams = {
  feePayer: Address;
  instructions: KitInstruction[];
  latestBlockhash: { blockhash: string; lastValidBlockHeight: bigint };
  extraSigner: KeyPairSigner | null;
};

export type UpstreamSigningFn = (message: Uint8Array) => Promise<SigningResult>;
