import {
  appendTransactionMessageInstructions,
  blockhash,
  compileTransaction,
  createNoopSigner,
  createTransactionMessage,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import { findSwigPda, getCreateSwigInstruction } from "@swig-wallet/kit";
import {
  Actions,
  type CreateAuthorityInfo,
  createSecp256r1AuthorityInfo,
  createSecp256r1SessionAuthorityInfo,
} from "@swig-wallet/lib";

import type { SponsorshipRpc } from "../sponsorship.js";
import { sponsorTransaction } from "../sponsorship.js";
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
  const { message, walletAddress } = await buildCreatePasskeyWalletTx({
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

export async function createDirectPasskeyWallet(
  params: CreatePasskeyWalletParams,
): Promise<{ wallet: PasskeyWallet; signature: string }> {
  const { message, walletAddress } = await buildCreateDirectPasskeyWalletTx({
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

  const sponsor = await args.params.sponsorshipRpc.getFeePayer().send();
  const { value: latestBlockhash } = await args.params.solanaRpc
    .getLatestBlockhash()
    .send();

  const createIx = await getCreateSwigInstruction({
    payer: sponsor,
    id: walletId,
    actions,
    authorityInfo: args.authorityInfo,
  });

  const walletAddress = await findSwigPda(walletId);

  const message = await composeCreateMessage({
    sponsorshipRpc: args.params.sponsorshipRpc,
    createIx,
    latestBlockhash,
  });

  return { message, walletAddress, walletId };
}

async function composeCreateMessage(args: {
  sponsorshipRpc: SponsorshipRpc;
  createIx: Awaited<ReturnType<typeof getCreateSwigInstruction>>;
  latestBlockhash: { blockhash: string; lastValidBlockHeight: bigint };
}) {
  const sponsorAddress = await args.sponsorshipRpc.getFeePayer().send();
  const sponsorSigner = createNoopSigner(sponsorAddress);

  return pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(sponsorSigner, m),
    (m) => appendTransactionMessageInstructions([args.createIx], m),
    (m) =>
      setTransactionMessageLifetimeUsingBlockhash(
        {
          blockhash: blockhash(args.latestBlockhash.blockhash),
          lastValidBlockHeight: args.latestBlockhash.lastValidBlockHeight,
        },
        m,
      ),
  );
}
