import type { Address } from "@solana/kit";
import type { Swig } from "@swig-wallet/lib";

import type { PasskeySigner } from "./types.js";

type SessionAwareRole = {
  id: number;
  isSessionBased: () => boolean;
};

export function requireSessionPasskeyRoleId(
  swig: Swig,
  signer: PasskeySigner,
  wallet: Address,
): number {
  const roles = swig
    .findRolesByAuthorityAddress(signer.publicKeyBytes)
    .filter(isSessionRole);
  return selectExactlyOneRole(
    roles,
    "session passkey role",
    wallet,
    "Was the account created with authorities including 'session'? If you only need direct passkey signing, use account.send({signWith: {kind: 'passkey'}}).",
  ).id;
}

export function requireDirectPasskeyRoleId(
  swig: Swig,
  signer: PasskeySigner,
  wallet: Address,
): number {
  const roles = swig
    .findRolesByAuthorityAddress(signer.publicKeyBytes)
    .filter(isDirectRole);
  return selectExactlyOneRole(
    roles,
    "direct passkey role",
    wallet,
    "Was the account created with authorities including 'direct'? Session-only accounts can sign via account.send({signWith: session}).",
  ).id;
}

/**
 * Shared "exactly one role expected" helper. Used both by the passkey role
 * resolvers in this module and by `account-signing.selectSingleNonSessionRole`
 * (which filters first, then delegates). Centralising it here keeps the
 * "no X found" / "expected exactly one X, got N" error wording in lockstep
 * across the two call sites — callers can no longer drift apart.
 *
 * `wallet` and `hint` are optional and only included in the error message
 * when supplied; the passkey role resolvers attach both for actionable
 * messages, the ed25519 selector in account-signing leaves them off.
 */
export function selectExactlyOneRole<TRole extends { id: number }>(
  roles: TRole[],
  description: string,
  wallet?: Address,
  hint?: string,
): TRole {
  if (roles.length === 0) {
    const where = wallet ? ` on swig ${wallet}` : "";
    const suffix = hint ? ` ${hint}` : "";
    throw new Error(`no ${description} found${where}.${suffix}`);
  }
  if (roles.length > 1) {
    const where = wallet ? ` on swig ${wallet}` : "";
    throw new Error(
      `expected exactly one ${description}${where}, got ${roles.length}`,
    );
  }
  return roles[0];
}

function isDirectRole(role: SessionAwareRole): boolean {
  return !role.isSessionBased();
}

function isSessionRole(role: SessionAwareRole): boolean {
  return role.isSessionBased();
}
