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
} from "./types.js";
export { createBrowserPasskeySigner } from "./signer.js";
export { computePasskeyChallenge } from "./challenge.js";
export { MAX_SESSION_SLOTS } from "./constants.js";
export {
  buildCreateDirectPasskeyWalletTx,
  buildCreatePasskeyWalletTx,
  createDirectPasskeyWallet,
  createPasskeyWallet,
} from "./wallet.js";
export {
  passkeySignerToSigningFn,
} from "./signing-fn.js";
export {
  buildPasskeySignedTransaction,
} from "./sign.js";
export {
  buildSessionSignedTransaction,
  createPasskeyWalletWithSession,
  createSessionKey,
} from "./session.js";
export { SessionBootstrapError, SessionExpiredError } from "./errors.js";
export { coseToCompressedP256 } from "./cose.js";
export { spkiToCompressedP256 } from "./spki.js";
export { extractCompressedP256, type PublicKeyCredentialLike } from "./extract.js";
