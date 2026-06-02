import * as sdk from "../../index";

void sdk.createSponsorshipRpc;
void sdk.sponsorTransaction;

// =========================================================================
// Type-only pin for the production `client.passkey.*` API shape. Run via
// `bun run test:types` (tsc --noEmit). These are compile-time assertions
// only — they do not execute at runtime.
//
// `CreateAccountWithSessionResult` must be the exhaustive 3-way union
// `'ok' | 'session_failed' | 'wallet_failed'`. The discriminated-union
// exhaustiveness check (`assertNever`) fails the type-check if a variant
// is added/removed without updating the narrowed callsites.
// =========================================================================

import type { CreateAccountWithSessionResult } from "../../client/passkey-namespace";
import type { PasskeyAccount } from "../../client/account";
import type { SessionKey } from "../../passkey/types";
import type { WalletConfirmationError } from "../../passkey/errors";

declare const result: CreateAccountWithSessionResult;

function assertNever(_x: never): never {
  throw new Error("unreachable");
}

if (result.kind === "ok") {
  // `ok` carries `account` AND `session`.
  const _acc: PasskeyAccount = result.account;
  const _sess: SessionKey = result.session;
  void _acc;
  void _sess;
} else if (result.kind === "session_failed") {
  // `session_failed` carries `account` (the wallet exists) but no session.
  const _acc: PasskeyAccount = result.account;
  void _acc;
  // @ts-expect-error — `session` is NOT present on the session_failed variant
  void result.session;
} else if (result.kind === "wallet_failed") {
  // `wallet_failed` does NOT carry `account` (the PDA does not exist).
  // @ts-expect-error — `account` is NOT present on the wallet_failed variant
  void result.account;
  // @ts-expect-error — `session` is NOT present on the wallet_failed variant
  void result.session;
  // `walletError` IS present and is a `WalletConfirmationError`.
  const _err: WalletConfirmationError = result.walletError;
  void _err;
} else {
  // Forces all variants to be enumerated above. If a new `kind` is added
  // without a matching branch here, this assertNever call fails the
  // type-check.
  assertNever(result);
}
