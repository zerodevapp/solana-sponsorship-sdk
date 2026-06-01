import {
  address,
  addSignersToTransactionMessage,
  appendTransactionMessageInstructions,
  type Base64EncodedWireTransaction,
  blockhash,
  createNoopSigner,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  type IInstruction,
  type KeyPairSigner,
  type Rpc,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  type SolanaRpcApi,
  partiallySignTransactionMessageWithSigners,
} from "@solana/kit";

import {
  resolveSignatureConfirmationOptions,
  waitForSignatureConfirmation,
} from "../passkey/confirmation.js";
import type {
  SignatureConfirmationOptions,
  SignatureConfirmationResult,
} from "../passkey/types.js";
import type { Address } from "@solana/kit";

import type {
  SponsorshipResponse,
  SponsorshipRpc,
} from "../sponsorship.js";

export type SponsorAndSendParams = {
  instructions: IInstruction[];
  signers?: KeyPairSigner[];
  /**
   * Optional. Receives the wire-encoded transaction bytes after inline
   * `signers` have applied their signatures, and must return the bytes
   * with any additional external signatures applied. Used to integrate
   * Privy / Dynamic / web3.js wallets that sign by wire bytes.
   */
  externalSign?: (wireBytes: Uint8Array) => Promise<Uint8Array>;
  /**
   * Confirmation level. `false` skips post-broadcast confirmation polling.
   * Default: `'confirmed'`.
   */
  confirm?: SignatureConfirmationOptions | false;
  /**
   * Optional. Pins the sponsor fee payer to a specific address — typically
   * one already obtained via the client's cached `getFeePayer()` and reused
   * by a caller that needs the value upstream (e.g. swig CPI builders that
   * embed the payer in their wrapped instructions). When omitted, the fee
   * payer is fetched (cache-aware) via the client's `getFeePayer` thunk.
   */
  feePayer?: Address;
};

export type SponsorAndSendResult = SponsorshipResponse & {
  confirmation?: SignatureConfirmationResult;
};

export async function sponsorAndSend(
  deps: {
    sponsorshipRpc: SponsorshipRpc;
    solanaRpc: Rpc<SolanaRpcApi>;
    getFeePayer: () => Promise<Address>;
  },
  params: SponsorAndSendParams,
): Promise<SponsorAndSendResult> {
  const { sponsorshipRpc, solanaRpc, getFeePayer } = deps;
  const { instructions, signers = [], externalSign, confirm } = params;

  const [feePayerAddr, latestBlockhash] = await Promise.all([
    params.feePayer ?? getFeePayer(),
    solanaRpc.getLatestBlockhash({ commitment: "finalized" }).send(),
  ]);

  const feePayerSigner = createNoopSigner(address(feePayerAddr));
  const baseMessage = createTransactionMessage({ version: "legacy" });
  const withFeePayer = setTransactionMessageFeePayerSigner(
    feePayerSigner,
    baseMessage,
  );
  const withInstructions = appendTransactionMessageInstructions(
    instructions,
    withFeePayer,
  );
  const withLifetime = setTransactionMessageLifetimeUsingBlockhash(
    {
      blockhash: blockhash(latestBlockhash.value.blockhash),
      lastValidBlockHeight: latestBlockhash.value.lastValidBlockHeight,
    },
    withInstructions,
  );

  // Attach explicit signers to matching account-metas before partial signing.
  const withSigners =
    signers.length > 0
      ? addSignersToTransactionMessage(signers, withLifetime)
      : withLifetime;

  const signedTx = await partiallySignTransactionMessageWithSigners(withSigners);

  let encodedTx: Base64EncodedWireTransaction =
    getBase64EncodedWireTransaction(signedTx);

  if (externalSign) {
    const wireBytes = base64ToBytes(encodedTx);
    const externallySigned = await externalSign(wireBytes);
    encodedTx = bytesToBase64(externallySigned) as Base64EncodedWireTransaction;
  }

  const sponsoredResponse = await sponsorshipRpc
    .requestSponsorship([encodedTx])
    .send();

  if (confirm === false) {
    return sponsoredResponse;
  }

  const confirmation = await waitForSignatureConfirmation(
    solanaRpc,
    sponsoredResponse.signature,
    resolveSignatureConfirmationOptions(
      typeof confirm === "object" ? confirm : undefined,
    ),
  );

  return { ...sponsoredResponse, confirmation };
}

function base64ToBytes(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToBase64(b: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < b.length; i++) bin += String.fromCharCode(b[i]);
  return btoa(bin);
}
