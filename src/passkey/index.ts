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
  buildCreatePasskeyWalletTx,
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
