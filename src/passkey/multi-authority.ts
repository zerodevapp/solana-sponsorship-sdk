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
import { buildDelegateActions, type DelegatePermissions } from "./permissions.js";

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
   * Guardrails for the delegate (session) authority. The direct (owner)
   * authority always gets `.all()`. Omit to grant the delegate `.all()` too.
   */
  permissions?: DelegatePermissions;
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

async function actionsForAuthority(
  kind: AuthorityKind,
  permissions: DelegatePermissions | undefined,
) {
  if (kind === "session" && permissions) {
    return buildDelegateActions(permissions);
  }
  return Actions.set().all().get();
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
  if (
    params.permissions?.kind === "guardrails" &&
    !params.authorities.includes("direct")
  ) {
    // Guardrail actions omit ManageAuthority/.all(), so a lone guarded
    // session authority would be a funds-holding wallet with no owner or
    // recovery path — nothing could ever add an authority or escalate.
    throw new Error(
      "buildCreateMultiAuthoritySwigTx: guardrail permissions require a 'direct' (owner) authority — a session-only wallet whose sole authority is guarded would have no authority able to add authorities or escalate, permanently bricking the wallet",
    );
  }

  const walletAddress = await findSwigPda(params.walletId);

  // Canonicalize root selection so the public `authorities` set is
  // order-insensitive: swig's add_authority authenticates a session-based
  // root only via an ACTIVE session (none exists at creation → error 3014),
  // so the root (first) authority must be a non-session 'direct' one. Order
  // the caller's set here rather than making them encode that builder rule.
  const ordered =
    params.authorities.length > 1
      ? [...params.authorities].sort(
          (a, b) => (a === "session" ? 1 : 0) - (b === "session" ? 1 : 0),
        )
      : params.authorities;
  const [first, ...rest] = ordered;

  const actions = await actionsForAuthority(first, params.permissions);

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
      await actionsForAuthority(kind, params.permissions),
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
