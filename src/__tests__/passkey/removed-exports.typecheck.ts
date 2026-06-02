// Type-only regression guard for the breaking-change. Each @ts-expect-error
// REQUIRES the named import below to be MISSING from the public surface.
// Run via: bun run test:types (which uses tsc --noEmit on this file).

// From top-level:
// @ts-expect-error — top-level attachAccount removed; use client.passkey.attachAccount
import { attachAccount } from "../../index";
// @ts-expect-error — top-level exportSession removed; use account.exportSession
import { exportSession } from "../../index";
// @ts-expect-error — top-level importSession removed; use account.importSession
import { importSession } from "../../index";

// From passkey namespace:
// @ts-expect-error — createPasskeyWallet removed; use client.passkey.createAccount({authorities:['session']})
import { createPasskeyWallet } from "../../passkey";
// @ts-expect-error — createDirectPasskeyWallet removed; use client.passkey.createAccount({authorities:['direct']})
import { createDirectPasskeyWallet } from "../../passkey";
// @ts-expect-error — createPasskeyWalletWithSession removed; use client.passkey.createAccountWithSession
import { createPasskeyWalletWithSession } from "../../passkey";
// @ts-expect-error — createSessionKey removed; use account.createSession
import { createSessionKey } from "../../passkey";
// @ts-expect-error — buildCreatePasskeyWalletTx removed (internal-only)
import { buildCreatePasskeyWalletTx } from "../../passkey";
// @ts-expect-error — buildCreateDirectPasskeyWalletTx removed (internal-only)
import { buildCreateDirectPasskeyWalletTx } from "../../passkey";
// @ts-expect-error — buildPasskeySignedTransaction removed; use account.send({signWith:{kind:'passkey'}})
import { buildPasskeySignedTransaction } from "../../passkey";
// @ts-expect-error — passkeySignerToSigningFn removed (internal-only)
import { passkeySignerToSigningFn } from "../../passkey";

// These ARE still exported — typecheck must NOT complain:
import {
  createBrowserPasskeySigner,
  extractCompressedP256,
  coseToCompressedP256,
  spkiToCompressedP256,
  computePasskeyChallenge,
  MAX_SESSION_SLOTS,
  SessionExpiredError,
  SessionBootstrapError,
  WrongAccountError,
  AttachAccountMismatchError,
} from "../../passkey";

// Silence unused-var noise for the still-exported imports above.
void createBrowserPasskeySigner; void extractCompressedP256; void coseToCompressedP256;
void spkiToCompressedP256; void computePasskeyChallenge; void MAX_SESSION_SLOTS;
void SessionExpiredError; void SessionBootstrapError; void WrongAccountError; void AttachAccountMismatchError;

// Silence unused-var for the @ts-expect-error guarded imports (they're undefined
// at runtime; void them so noUnusedLocals doesn't complain).
void attachAccount; void exportSession; void importSession;
void createPasskeyWallet; void createDirectPasskeyWallet;
void createPasskeyWalletWithSession; void createSessionKey;
void buildCreatePasskeyWalletTx; void buildCreateDirectPasskeyWalletTx;
void buildPasskeySignedTransaction; void passkeySignerToSigningFn;

export {};
