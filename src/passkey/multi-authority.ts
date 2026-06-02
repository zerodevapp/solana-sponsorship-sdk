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

export type AuthorityKind = "session" | "direct";

export type BuildCreateMultiAuthoritySwigTxParams = {
  sponsor: Address;
  latestBlockhash: { blockhash: string; lastValidBlockHeight: bigint };
  passkeyPublicKeyBytes: Uint8Array;
  authorities: AuthorityKind[];
  walletId: Uint8Array;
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

  const walletAddress = await findSwigPda(params.walletId);
  const actions = Actions.set().all().get();
  const [first, ...rest] = params.authorities;

  const builder = AddMultipleAuthoritiesInstructionBuilder.withCreateSwigInstruction({
    payer: params.sponsor,
    swigAddress: walletAddress,
    id: params.walletId,
    actions,
    authorityInfo: authorityInfoFor(first, params.passkeyPublicKeyBytes),
    options: {},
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
