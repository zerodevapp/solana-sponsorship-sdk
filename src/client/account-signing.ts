import {
  AccountRole,
  type Address,
  type IInstruction,
  type KeyPairSigner,
} from "@solana/kit";
import type { SigningFn, Swig } from "@swig-wallet/lib";

import { SessionExpiredError } from "../passkey/errors.js";
import { passkeySignerToSigningFn } from "../passkey/signing-fn.js";
import type {
  PasskeySigner,
  PasskeyWallet,
  SessionKey,
} from "../passkey/types.js";

import type { SignWith } from "./account.js";

type PasskeySignWith = "passkey" | { kind: "passkey"; signer?: PasskeySigner };
type Ed25519SignWith = { kind: "ed25519"; signer: KeyPairSigner };

type AccountSignInstructionOptions = {
  payer: Address;
  currentSlot?: bigint;
  signingFn?: SigningFn;
};

type AccountSigningContext = {
  signWith: SignWith;
  defaultPasskeySigner?: PasskeySigner;
  currentSwig: Swig;
  currentSlot: bigint;
  feePayer: Address;
  wallet: PasskeyWallet;
};

type AccountSigningPlan = {
  roleId: number;
  signers: KeyPairSigner[];
  options: AccountSignInstructionOptions;
  requiresSponsorOnlySignatures: boolean;
};

export function resolveAccountSigningPlan(
  context: AccountSigningContext,
): AccountSigningPlan {
  const { signWith } = context;

  if (isPasskeySignWith(signWith)) {
    return resolvePasskeySigningPlan(context, signWith);
  }

  if (isEd25519SignWith(signWith)) {
    return resolveEd25519SigningPlan(context, signWith);
  }

  return resolveSessionSigningPlan(context, signWith);
}

export function assertPasskeyRequiresOnlySponsorSignature(
  instructions: IInstruction[],
  sponsor: Address,
): void {
  const extraSigners = new Set<Address>();
  for (const instruction of instructions) {
    for (const account of instruction.accounts ?? []) {
      if (!isSignerRole(account.role)) continue;
      if (account.address !== sponsor) {
        extraSigners.add(account.address);
      }
    }
  }
  if (extraSigners.size === 0) return;

  const signerList = [...extraSigners].join(", ");
  throw new Error(
    `passkey-signed transaction requires unsupported non-sponsor signature(s): ${signerList}. ` +
      "This usually means the swig role resolved to a session-authority signing path; " +
      "use account.send with a session key or a normal Ed25519 authority signer.",
  );
}

function resolvePasskeySigningPlan(
  context: AccountSigningContext,
  signWith: PasskeySignWith,
): AccountSigningPlan {
  const signer = resolvePasskeySigner(signWith, context.defaultPasskeySigner);
  assertPasskeySignerMatchesWallet(signer, context.wallet);

  const role = selectSingleNonSessionRole(
    context.currentSwig.findRolesByAuthorityAddress(signer.publicKeyBytes),
    `direct passkey role for swig ${context.wallet.address}`,
  );

  return {
    roleId: role.id,
    signers: [],
    options: {
      currentSlot: context.currentSlot,
      payer: context.feePayer,
      signingFn: passkeySignerToSigningFn(signer),
    },
    requiresSponsorOnlySignatures: true,
  };
}

function resolveEd25519SigningPlan(
  context: AccountSigningContext,
  signWith: Ed25519SignWith,
): AccountSigningPlan {
  const role = selectSingleNonSessionRole(
    context.currentSwig.findRolesByEd25519SignerPk(signWith.signer.address),
    `normal Ed25519 role for ${signWith.signer.address} on swig ${context.wallet.address}`,
  );

  return {
    roleId: role.id,
    signers: [signWith.signer],
    options: { payer: context.feePayer },
    requiresSponsorOnlySignatures: false,
  };
}

function resolveSessionSigningPlan(
  context: AccountSigningContext,
  session: SessionKey,
): AccountSigningPlan {
  if (context.currentSlot >= session.expiresAtSlot) {
    throw new SessionExpiredError(context.currentSlot, session.expiresAtSlot);
  }

  const role = context.currentSwig.findRoleBySessionKey(session.signer.address);
  if (!role) {
    throw new Error(
      `no session role found for ${session.signer.address} on swig ${context.wallet.address}`,
    );
  }

  return {
    roleId: role.id,
    signers: [session.signer],
    options: { payer: context.feePayer },
    requiresSponsorOnlySignatures: false,
  };
}

function isPasskeySignWith(signWith: SignWith): signWith is PasskeySignWith {
  return (
    signWith === "passkey" ||
    (typeof signWith === "object" &&
      "kind" in signWith &&
      signWith.kind === "passkey")
  );
}

function isEd25519SignWith(signWith: SignWith): signWith is Ed25519SignWith {
  return (
    typeof signWith === "object" &&
    "kind" in signWith &&
    signWith.kind === "ed25519"
  );
}

function resolvePasskeySigner(
  signWith: PasskeySignWith,
  defaultPasskeySigner?: PasskeySigner,
): PasskeySigner {
  const explicitSigner =
    typeof signWith === "object" ? signWith.signer : undefined;
  const signer = explicitSigner ?? defaultPasskeySigner;
  if (!signer) {
    throw new Error(
      "account.send: passkey signing requires a PasskeySigner. " +
        "Pass one via signWith.signer or attachAccount({ passkeySigner }).",
    );
  }
  return signer;
}

function assertPasskeySignerMatchesWallet(
  signer: PasskeySigner,
  wallet: PasskeyWallet,
): void {
  if (bytesEqual(signer.publicKeyBytes, wallet.publicKeyBytes)) return;
  throw new Error(
    `account.send: passkey signer public key does not match swig ${wallet.address}`,
  );
}

function selectSingleNonSessionRole<
  TRole extends { id: number; isSessionBased: () => boolean },
>(roles: TRole[], description: string): TRole {
  const nonSessionRoles = roles.filter((role) => !role.isSessionBased());
  if (nonSessionRoles.length === 0) {
    throw new Error(`no ${description} found`);
  }
  if (nonSessionRoles.length > 1) {
    throw new Error(
      `expected exactly one ${description}, got ${nonSessionRoles.length}`,
    );
  }
  return nonSessionRoles[0];
}

function isSignerRole(role: AccountRole): boolean {
  return (
    role === AccountRole.READONLY_SIGNER || role === AccountRole.WRITABLE_SIGNER
  );
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  return a.every((byte, index) => byte === b[index]);
}
