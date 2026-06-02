import {
  type Address,
  type IInstruction,
  type KeyPairSigner,
} from "@solana/kit";
import { getSignInstructions } from "@swig-wallet/kit";
import type { KitInstruction, SigningFn, Swig } from "@swig-wallet/lib";

import { SessionExpiredError } from "../passkey/errors.js";
import { requireDirectPasskeyRoleId } from "../passkey/role.js";
import {
  assertInstructionsOnlyRequireSponsorSignature,
} from "../passkey/signature-requirements.js";
import { passkeySignerToSigningFn } from "../passkey/signing-fn.js";
import type {
  PasskeySigner,
  PasskeyWallet,
  SessionKey,
} from "../passkey/types.js";

import type { SignWith } from "./account.js";

// `SignWith` allows `{kind:'passkey', signer?}` at the public boundary —
// `account.send` resolves the optional cache fallback before calling into
// this layer, so the inner contract is "signer is required, period".
type PasskeySignWith = { kind: "passkey"; signer: PasskeySigner };
type Ed25519SignWith = Extract<SignWith, { kind: "ed25519" }>;
export type ResolvedSignWith = SessionKey | PasskeySignWith | Ed25519SignWith;

type AccountSignInstructionOptions = {
  payer: Address;
  currentSlot?: bigint;
  signingFn?: SigningFn;
};

type AccountSigningContext = {
  signWith: ResolvedSignWith;
  instructions: IInstruction[];
  currentSwig: Swig;
  getCurrentSlot: () => Promise<bigint>;
  feePayer: Address;
  wallet: PasskeyWallet;
};

type AccountSendPayload = {
  instructions: IInstruction[];
  signers: KeyPairSigner[];
};

export async function buildAccountSendPayload(
  context: AccountSigningContext,
): Promise<AccountSendPayload> {
  const { signWith } = context;

  if (isPasskeySignWith(signWith)) {
    return resolvePasskeySigningPlan(
      context,
      signWith,
      context.getCurrentSlot(),
    );
  }

  if (isEd25519SignWith(signWith)) {
    return resolveEd25519SigningPlan(context, signWith);
  }

  return resolveSessionSigningPlan(context, signWith, context.getCurrentSlot());
}

async function resolvePasskeySigningPlan(
  context: AccountSigningContext,
  signWith: PasskeySignWith,
  currentSlot: Promise<bigint>,
): Promise<AccountSendPayload> {
  assertPasskeySignerMatchesWallet(signWith.signer, context.wallet);

  const roleId = requireDirectPasskeyRoleId(
    context.currentSwig,
    signWith.signer,
    context.wallet.address,
  );
  const instructions = await getAccountSignInstructions(context, roleId, {
    currentSlot: await currentSlot,
    payer: context.feePayer,
    signingFn: passkeySignerToSigningFn(signWith.signer),
  });

  assertInstructionsOnlyRequireSponsorSignature(
    instructions,
    context.feePayer,
    "This usually means the swig role resolved to a session-authority signing path; use account.send with a session key or a normal Ed25519 authority signer.",
  );

  return {
    instructions,
    signers: [],
  };
}

async function resolveEd25519SigningPlan(
  context: AccountSigningContext,
  signWith: Ed25519SignWith,
): Promise<AccountSendPayload> {
  const role = selectSingleNonSessionRole(
    context.currentSwig.findRolesByEd25519SignerPk(signWith.signer.address),
    `normal Ed25519 role for ${signWith.signer.address} on swig ${context.wallet.address}`,
  );
  const instructions = await getAccountSignInstructions(context, role.id, {
    payer: context.feePayer,
  });

  return {
    instructions,
    signers: [signWith.signer],
  };
}

async function resolveSessionSigningPlan(
  context: AccountSigningContext,
  session: SessionKey,
  currentSlotPromise: Promise<bigint>,
): Promise<AccountSendPayload> {
  const currentSlot = await currentSlotPromise;
  if (currentSlot >= session.expiresAtSlot) {
    throw new SessionExpiredError(currentSlot, session.expiresAtSlot);
  }

  const role = context.currentSwig.findRoleBySessionKey(session.signer.address);
  if (!role) {
    throw new Error(
      `no session role found for ${session.signer.address} on swig ${context.wallet.address}`,
    );
  }
  const instructions = await getAccountSignInstructions(context, role.id, {
    payer: context.feePayer,
  });

  return {
    instructions,
    signers: [session.signer],
  };
}

function isPasskeySignWith(
  signWith: ResolvedSignWith,
): signWith is PasskeySignWith {
  return (
    typeof signWith === "object" &&
    "kind" in signWith &&
    signWith.kind === "passkey"
  );
}

function isEd25519SignWith(
  signWith: ResolvedSignWith,
): signWith is Ed25519SignWith {
  return (
    typeof signWith === "object" &&
    "kind" in signWith &&
    signWith.kind === "ed25519"
  );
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

async function getAccountSignInstructions(
  context: AccountSigningContext,
  roleId: number,
  options: AccountSignInstructionOptions,
): Promise<IInstruction[]> {
  return (await getSignInstructions(
    context.currentSwig,
    roleId,
    context.instructions as KitInstruction[],
    false,
    options,
  )) as IInstruction[];
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  return a.every((byte, index) => byte === b[index]);
}
