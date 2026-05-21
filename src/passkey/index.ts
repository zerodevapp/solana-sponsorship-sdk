export type {
  BuildCreatePasskeyWalletTxParams,
  BuildCreatePasskeyWalletTxResult,
  BuildPasskeySignedTransactionParams,
  BuildSessionSignedTransactionParams,
  CreatePasskeyWalletParams,
  CreatePasskeyWalletWithSessionParams,
  CreatePasskeyWalletWithSessionResult,
  CreateSessionKeyParams,
  PasskeySigner,
  PasskeyWallet,
  SessionKey,
  UpstreamSigningFn,
  SignatureConfirmationOptions,
  WebAuthnAssertion,
} from "./types";
export { createBrowserPasskeySigner } from "./signer";
export { computePasskeyChallenge } from "./challenge";
export { MAX_SESSION_SLOTS } from "./constants";
export {
  buildCreateDirectPasskeyWalletTx,
  buildCreatePasskeyWalletTx,
  createDirectPasskeyWallet,
  createPasskeyWallet,
} from "./wallet";
export {
  passkeySignerToSigningFn,
} from "./signing-fn";
export {
  buildPasskeySignedTransaction,
} from "./sign";
export {
  buildSessionSignedTransaction,
  createPasskeyWalletWithSession,
  createSessionKey,
} from "./session";
export { SessionBootstrapError, SessionExpiredError } from "./errors";
export { coseToCompressedP256 } from "./cose";
export { spkiToCompressedP256 } from "./spki";
export { extractCompressedP256, type PublicKeyCredentialLike } from "./extract";
