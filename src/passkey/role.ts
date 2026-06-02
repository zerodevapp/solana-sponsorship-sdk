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
  return selectSingleRole(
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
  return selectSingleRole(
    roles,
    "direct passkey role",
    wallet,
    "Was the account created with authorities including 'direct'? Session-only accounts can sign via account.send({signWith: session}).",
  ).id;
}

function selectSingleRole<TRole extends { id: number }>(
  roles: TRole[],
  description: string,
  wallet: Address,
  hint?: string,
): TRole {
  if (roles.length === 0) {
    const suffix = hint ? ` ${hint}` : "";
    throw new Error(`no ${description} found on swig ${wallet}.${suffix}`);
  }
  if (roles.length > 1) {
    throw new Error(
      `expected exactly one ${description} on swig ${wallet}, got ${roles.length}`,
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
