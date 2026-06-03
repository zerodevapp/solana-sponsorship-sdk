import { type Address, type compileTransaction } from "@solana/kit";
import {
  AddMultipleAuthoritiesInstructionBuilder,
  findSwigPda,
} from "@swig-wallet/kit";
import {
  Actions,
  createSecp256r1AuthorityInfo,
  createSecp256r1SessionAuthorityInfo,
} from "@swig-wallet/lib";

import { buildSponsoredTransactionMessage } from "../transaction-message.js";
import { MAX_SESSION_SLOTS } from "./constants.js";
import type { UpstreamSigningFn } from "./types.js";

export type AuthorityKind = "session" | "direct";

export type BuildCreateMultiAuthoritySwigTxParams = {
  sponsor: Address;
  latestBlockhash: { blockhash: string; lastValidBlockHeight: bigint };
  passkeyPublicKeyBytes: Uint8Array;
  authorities: AuthorityKind[];
  walletId: Uint8Array;
  /**
   * Required when `authorities.length > 1`. Every authority after the first
   * is added via swig's add-authority instruction, which the root (first)
   * authority must authorize with a Secp256r1 signature — swig builds that
   * instruction eagerly and needs the passkey signing fn plus the current
   * slot (the slot is baked into the signed message). Bundled so the pair
   * is structurally both-or-neither. Single-authority creation needs neither.
   */
  rootSignature?: {
    signingFn: UpstreamSigningFn;
    currentSlot: bigint;
  };
};

export type BuildCreateMultiAuthoritySwigTxResult = {
  message: Parameters<typeof compileTransaction>[0];
  walletAddress: Address;
  walletId: Uint8Array;
};

function authorityInfoFor(kind: AuthorityKind, pubkey: Uint8Array) {
  return kind === "session"
    ? createSecp256r1SessionAuthorityInfo(pubkey, MAX_SESSION_SLOTS)
    : createSecp256r1AuthorityInfo(pubkey);
}

export async function buildCreateMultiAuthoritySwigTx(
  params: BuildCreateMultiAuthoritySwigTxParams,
): Promise<BuildCreateMultiAuthoritySwigTxResult> {
  if (params.authorities.length === 0) {
    throw new Error(
      "buildCreateMultiAuthoritySwigTx: at least one authority required",
    );
  }
  if (new Set(params.authorities).size !== params.authorities.length) {
    // Two identical authority kinds (e.g. ['session','session']) would
    // produce a swig with two roles of the same kind — `requireSession
    // PasskeyRoleId` then refuses on `roles.length > 1` and the wallet
    // is permanently bricked. Fail at build time instead.
    throw new Error(
      "buildCreateMultiAuthoritySwigTx: authorities must not contain duplicates",
    );
  }
  if (params.authorities.length > 1 && params.rootSignature === undefined) {
    // Pre-empt swig's opaque "instruction data options not provided for
    // Secp256r1 based authority" with an actionable error.
    throw new Error(
      "buildCreateMultiAuthoritySwigTx: signingFn and currentSlot are required when authorities.length > 1 — the root passkey must authorize each added authority with a Secp256r1 signature",
    );
  }
  if (params.authorities.length > 1 && params.authorities[0] === "session") {
    // On-chain, swig's add_authority authenticates a session-based acting
    // role ONLY via an active ed25519 session (authenticate_session), which
    // cannot exist in the same transaction that creates the swig — the
    // program rejects it with PermissionDeniedSessionExpired (3014). The
    // root must be the non-session 'direct' authority.
    throw new Error(
      "buildCreateMultiAuthoritySwigTx: the first (root) authority must be 'direct' when creating multiple authorities — a session-based root cannot authorize add-authority at creation (swig requires an active session)",
    );
  }

  const walletAddress = await findSwigPda(params.walletId);
  const actions = Actions.set().all().get();
  const [first, ...rest] = params.authorities;

  // signingFn/currentSlot are stored on the builder and reused by every
  // subsequent eager `addAuthority` build; odometer is managed per-authority
  // by swig itself, so pass nothing else here.
  const builder = AddMultipleAuthoritiesInstructionBuilder.withCreateSwigInstruction({
    payer: params.sponsor,
    swigAddress: walletAddress,
    id: params.walletId,
    actions,
    authorityInfo: authorityInfoFor(first, params.passkeyPublicKeyBytes),
    options: params.rootSignature ?? {},
  });
  for (const kind of rest) {
    builder.addAuthority(
      authorityInfoFor(kind, params.passkeyPublicKeyBytes),
      Actions.set().all().get(),
    );
  }
  const instructions = await builder.getInstructions();

  const message = buildSponsoredTransactionMessage({
    feePayer: params.sponsor,
    instructions,
    latestBlockhash: params.latestBlockhash,
  });

  return { message, walletAddress, walletId: params.walletId };
}
