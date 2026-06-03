import * as sdk from "../../index";

void sdk.createSponsorshipRpc;
void sdk.sponsorTransaction;

// Compile-time pin for the public createAccountWithSession union shape.

import type { CreateAccountWithSessionResult } from "../../client/passkey-namespace";
import type { PasskeyAccount } from "../../client/account";
import type { SessionKey } from "../../passkey/types";
import type { WalletConfirmationError } from "../../passkey/errors";

declare const result: CreateAccountWithSessionResult;

function assertNever(_x: never): never {
  throw new Error("unreachable");
}

if (result.kind === "ok") {
  const _acc: PasskeyAccount = result.account;
  const _sess: SessionKey = result.session;
  void _acc;
  void _sess;
} else if (result.kind === "session_failed") {
  const _acc: PasskeyAccount = result.account;
  void _acc;
  // @ts-expect-error — `session` is NOT present on the session_failed variant
  void result.session;
} else if (result.kind === "wallet_failed") {
  // @ts-expect-error — `account` is NOT present on the wallet_failed variant
  void result.account;
  // @ts-expect-error — `session` is NOT present on the wallet_failed variant
  void result.session;
  const _err: WalletConfirmationError = result.walletError;
  void _err;
} else {
  assertNever(result);
}
