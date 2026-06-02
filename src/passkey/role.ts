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
  return selectSingleRole(roles, "session passkey role", wallet).id;
}

export function requireDirectPasskeyRoleId(
  swig: Swig,
  signer: PasskeySigner,
  wallet: Address,
): number {
  const roles = swig
    .findRolesByAuthorityAddress(signer.publicKeyBytes)
    .filter(isDirectRole);
  return selectSingleRole(roles, "direct passkey role", wallet).id;
}

function selectSingleRole<TRole extends { id: number }>(
  roles: TRole[],
  description: string,
  wallet: Address,
): TRole {
  if (roles.length === 0) {
    throw new Error(`no ${description} found on swig ${wallet}`);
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
