export type { PasskeyWallet, PasskeySigner, SessionKey, WebAuthnAssertion } from "./types";
export { createBrowserPasskeySigner } from "./signer";
export { computePasskeyChallenge } from "./challenge";
export { MAX_SESSION_SLOTS } from "./constants";
export {
  buildCreatePasskeyWalletTx,
  createPasskeyWallet,
  type BuildCreatePasskeyWalletTxParams,
  type BuildCreatePasskeyWalletTxResult,
  type CreatePasskeyWalletParams,
} from "./wallet";
export {
  passkeySignerToSigningFn,
  type UpstreamSigningFn,
} from "./signing-fn";
export {
  buildPasskeySignedTransaction,
  type BuildPasskeySignedTransactionParams,
} from "./sign";
export {
  buildSessionSignedTransaction,
  createPasskeyWalletWithSession,
  createSessionKey,
} from "./session";
export { SessionBootstrapError, SessionExpiredError } from "./errors";
export type {
  BuildSessionSignedTransactionParams,
  CreatePasskeyWalletWithSessionParams,
  CreatePasskeyWalletWithSessionResult,
  CreateSessionKeyParams,
  WalletConfirmationOptions,
} from "./session";
