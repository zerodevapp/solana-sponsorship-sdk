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
   * Required when `authorities.length > 1`: the root passkey authorizes each
   * added authority via a Secp256r1 signature over the current slot, built
   * eagerly by swig. Bundled so the pair is both-or-neither.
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
    // Duplicate kinds create two roles of one kind; require*PasskeyRoleId then
    // refuses (roles.length > 1) and bricks the wallet. Fail at build time.
    throw new Error(
      "buildCreateMultiAuthoritySwigTx: authorities must not contain duplicates",
    );
  }
  if (params.authorities.length > 1 && params.rootSignature === undefined) {
    // Pre-empt swig's opaque "instruction data options not provided" error.
    throw new Error(
      "buildCreateMultiAuthoritySwigTx: signingFn and currentSlot are required when authorities.length > 1 — the root passkey must authorize each added authority with a Secp256r1 signature",
    );
  }
  if (params.authorities.length > 1 && params.authorities[0] === "session") {
    // swig's add_authority authenticates a session root only via an active
    // session (none exists at creation) → error 3014. Root must be 'direct'.
    throw new Error(
      "buildCreateMultiAuthoritySwigTx: the first (root) authority must be 'direct' when creating multiple authorities — a session-based root cannot authorize add-authority at creation (swig requires an active session)",
    );
  }

  const walletAddress = await findSwigPda(params.walletId);
  const actions = Actions.set().all().get();
  const [first, ...rest] = params.authorities;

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
