import {
  appendTransactionMessageInstructions,
  blockhash,
  compileTransaction,
  createNoopSigner,
  createTransactionMessage,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Rpc,
  type SolanaRpcApi,
} from "@solana/kit";
import { findSwigPda, getCreateSwigInstruction } from "@swig-wallet/kit";
import {
  Actions,
  createSecp256r1SessionAuthorityInfo,
} from "@swig-wallet/lib";

import type { SponsorshipRpc } from "../sponsorship";
import { sponsorTransaction } from "../sponsorship";
import { MAX_SESSION_SLOTS } from "./constants";
import type { PasskeyWallet } from "./types";

export type BuildCreatePasskeyWalletTxParams = {
  sponsorshipRpc: SponsorshipRpc;
  solanaRpc: Rpc<SolanaRpcApi>;
  passkeyPublicKeyBytes: Uint8Array;
  walletId?: Uint8Array;
};

export type BuildCreatePasskeyWalletTxResult = {
  message: Awaited<ReturnType<typeof composeCreateMessage>>;
  walletAddress: Address;
  walletId: Uint8Array;
};

export async function buildCreatePasskeyWalletTx(
  params: BuildCreatePasskeyWalletTxParams,
): Promise<BuildCreatePasskeyWalletTxResult> {
  const walletId =
    params.walletId ?? crypto.getRandomValues(new Uint8Array(32));

  const authorityInfo = createSecp256r1SessionAuthorityInfo(
    params.passkeyPublicKeyBytes,
    MAX_SESSION_SLOTS,
  );
  const actions = Actions.set().all().get();

  const sponsor = await params.sponsorshipRpc.getFeePayer().send();
  const { value: latestBlockhash } = await params.solanaRpc
    .getLatestBlockhash()
    .send();

  const createIx = await getCreateSwigInstruction({
    payer: sponsor,
    id: walletId,
    actions,
    authorityInfo,
  });

  const walletAddress = await findSwigPda(walletId);

  const message = await composeCreateMessage({
    sponsorshipRpc: params.sponsorshipRpc,
    createIx,
    latestBlockhash,
  });

  return { message, walletAddress, walletId };
}

export type CreatePasskeyWalletParams = {
  sponsorshipRpc: SponsorshipRpc;
  solanaRpc: Rpc<SolanaRpcApi>;
  credentialId: Uint8Array;
  publicKeyBytes: Uint8Array;
  walletId?: Uint8Array;
};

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
