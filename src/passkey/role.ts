import type { Address } from "@solana/kit";
import type { Swig } from "@swig-wallet/lib";

import type { PasskeySigner } from "./types.js";

export function requirePasskeyRoleId(
  swig: Swig,
  signer: PasskeySigner,
  wallet: Address,
): number {
  const roles = swig.findRolesByAuthorityAddress(signer.publicKeyBytes);
  if (roles.length === 0) {
    throw new Error(`no role found for passkey on swig ${wallet}`);
  }
  if (roles.length > 1) {
    throw new Error(
      `expected exactly one passkey role on swig ${wallet}, got ${roles.length}`,
    );
  }
  return roles[0].id;
}
