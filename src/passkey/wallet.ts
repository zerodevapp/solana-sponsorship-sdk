import {
  type Address,
  compileTransaction,
} from "@solana/kit";
import { findSwigPda, getCreateSwigInstruction } from "@swig-wallet/kit";
import {
  Actions,
  type CreateAuthorityInfo,
  createSecp256r1AuthorityInfo,
  createSecp256r1SessionAuthorityInfo,
} from "@swig-wallet/lib";

import { sponsorTransaction } from "../sponsorship.js";
import { buildSponsoredTransactionMessage } from "../transaction-message.js";
import { MAX_SESSION_SLOTS } from "./constants.js";
import type {
  BuildCreatePasskeyWalletTxResult,
  BuildCreatePasskeyWalletTxParams,
  CreatePasskeyWalletParams,
  PasskeyWallet,
} from "./types.js";

export async function buildCreatePasskeyWalletTx(
  params: BuildCreatePasskeyWalletTxParams,
): Promise<BuildCreatePasskeyWalletTxResult> {
  return buildCreatePasskeyWalletTxWithAuthority({
    params,
    authorityInfo: createSecp256r1SessionAuthorityInfo(
      params.passkeyPublicKeyBytes,
      MAX_SESSION_SLOTS,
    ),
  });
}

export async function buildCreateDirectPasskeyWalletTx(
  params: BuildCreatePasskeyWalletTxParams,
): Promise<BuildCreatePasskeyWalletTxResult> {
  return buildCreatePasskeyWalletTxWithAuthority({
    params,
    authorityInfo: createSecp256r1AuthorityInfo(params.passkeyPublicKeyBytes),
  });
}

export async function createPasskeyWallet(
  params: CreatePasskeyWalletParams,
): Promise<{ wallet: PasskeyWallet; signature: string }> {
  return createPasskeyWalletWithBuilder(params, buildCreatePasskeyWalletTx);
}

export async function createDirectPasskeyWallet(
  params: CreatePasskeyWalletParams,
): Promise<{ wallet: PasskeyWallet; signature: string }> {
  return createPasskeyWalletWithBuilder(params, buildCreateDirectPasskeyWalletTx);
}

async function createPasskeyWalletWithBuilder(
  params: CreatePasskeyWalletParams,
  buildTransaction: (
    params: BuildCreatePasskeyWalletTxParams,
  ) => Promise<BuildCreatePasskeyWalletTxResult>,
): Promise<{ wallet: PasskeyWallet; signature: string }> {
  const { message, walletAddress } = await buildTransaction({
    sponsorshipRpc: params.sponsorshipRpc,
    solanaRpc: params.solanaRpc,
    passkeyPublicKeyBytes: params.publicKeyBytes,
    walletId: params.walletId,
  });

  const transaction = compileTransaction(message);
  const { signature } = await sponsorTransaction(params.sponsorshipRpc, transaction);

  return {
    wallet: {
      address: walletAddress,
      credentialId: params.credentialId,
      publicKeyBytes: params.publicKeyBytes,
    },
    signature,
  };
}

async function buildCreatePasskeyWalletTxWithAuthority(args: {
  params: BuildCreatePasskeyWalletTxParams;
  authorityInfo: CreateAuthorityInfo;
}): Promise<BuildCreatePasskeyWalletTxResult> {
  const walletId =
    args.params.walletId ?? crypto.getRandomValues(new Uint8Array(32));
  const actions = Actions.set().all().get();

  const [sponsor, latestBlockhash] = await Promise.all([
    args.params.sponsorshipRpc.getFeePayer().send(),
    args.params.solanaRpc.getLatestBlockhash().send(),
  ]);

  const createIx = await getCreateSwigInstruction({
    payer: sponsor,
    id: walletId,
    actions,
    authorityInfo: args.authorityInfo,
  });

  const walletAddress = await findSwigPda(walletId);

  const message = await composeCreateMessage({
    createIx,
    latestBlockhash: latestBlockhash.value,
    sponsor,
  });

  return { message, walletAddress, walletId };
}

async function composeCreateMessage(args: {
  createIx: Awaited<ReturnType<typeof getCreateSwigInstruction>>;
  latestBlockhash: { blockhash: string; lastValidBlockHeight: bigint };
  sponsor: Address;
}) {
  return buildSponsoredTransactionMessage({
    feePayer: args.sponsor,
    instructions: [args.createIx],
    latestBlockhash: args.latestBlockhash,
  });
}
