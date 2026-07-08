export type {
  PasskeySigner,
  SessionKey,
  SignatureConfirmationOptions,
  WebAuthnAssertion,
} from "./types.js";
export { createBrowserPasskeySigner } from "./signer.js";
export { computePasskeyChallenge } from "./challenge.js";
export { MAX_SESSION_SLOTS } from "./constants.js";
export {
  SessionBootstrapError,
  SessionExpiredError,
  SessionConfirmationError,
  WrongAccountError,
  WrongNetworkError,
  AttachAccountMismatchError,
  WalletConfirmationError,
  MalformedSessionBlobError,
  UnexportableSessionError,
  CredentialMismatchError,
} from "./errors.js";
export type { DelegatePermissions } from "./permissions.js";
export { coseToCompressedP256 } from "./cose.js";
export { spkiToCompressedP256 } from "./spki.js";
export { extractCompressedP256, type PublicKeyCredentialLike } from "./extract.js";
