import {
  addSignersToTransactionMessage,
  compileTransaction,
  getBase64Encoder,
  getBase64EncodedWireTransaction,
  getPublicKeyFromAddress,
  getSignatureFromTransaction,
  getTransactionCodec,
  isSolanaError,
  partiallySignTransactionMessageWithSigners,
  SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE,
  SOLANA_ERROR__TRANSACTION_ERROR__ALREADY_PROCESSED,
  verifySignature,
  type Address,
  type AddressesByLookupTableAddress,
  type Base64EncodedWireTransaction,
  type IInstruction,
  type KeyPairSigner,
  type ReadonlyUint8Array,
  type Rpc,
  type Slot,
  type SolanaRpcApi,
  type Transaction,
} from "@solana/kit";
import {
  ADVANCE_NONCE_ACCOUNT_DISCRIMINATOR,
  SYSTEM_PROGRAM_ADDRESS,
} from "@solana-program/system";

import {
  resolveSignatureConfirmationOptions,
  waitForSignatureConfirmation,
} from "../passkey/confirmation.js";
import { bytesEqual } from "../passkey/extract.js";
import type {
  SignatureConfirmationOptions,
  SignatureConfirmationResult,
} from "../passkey/types.js";
import type {
  LegacySponsorshipResponse,
  SponsorshipMode,
  SponsorshipResponse,
  SponsorshipRpc,
} from "../sponsorship.js";
import { buildSponsoredTransactionMessage } from "../transaction-message.js";

const MAX_TRANSACTION_SIZE = 1_232;
const transactionCodec = getTransactionCodec();

export type SponsorAndSendParams = {
  instructions: readonly IInstruction[];
  signers?: readonly KeyPairSigner[];
  externalSign?: (wireBytes: Uint8Array) => Promise<Uint8Array>;
  confirm?: SignatureConfirmationOptions | false;
  feePayer?: Address;
  version?: "legacy" | 0;
  addressLookupTables?: AddressesByLookupTableAddress;
  minContextSlot?: Slot;
};

type BroadcastResult =
  | { submission: "submitted" }
  | { submission: "rejected" | "unknown"; submissionError: unknown };

export type SponsorAndSendResult = {
  confirmation?: SignatureConfirmationResult;
} & (
  | (LegacySponsorshipResponse & { submission: "legacy-broadcast" })
  | (SponsorshipResponse & BroadcastResult & { lastValidBlockHeight: bigint })
);

export async function sponsorAndSend(
  deps: {
    sponsorshipRpc: SponsorshipRpc;
    sponsorshipMode: SponsorshipMode;
    solanaRpc: Rpc<SolanaRpcApi>;
    getFeePayer: () => Promise<Address>;
  },
  params: SponsorAndSendParams,
): Promise<SponsorAndSendResult> {
  const { sponsorshipRpc, sponsorshipMode, solanaRpc, getFeePayer } = deps;
  const { instructions, signers = [], externalSign, confirm, version, addressLookupTables } = params;
  const confirmationOptions = confirm === false ? null : resolveSignatureConfirmationOptions(confirm);
  const [feePayer, latestBlockhash] = await Promise.all([
    params.feePayer ?? getFeePayer(),
    solanaRpc.getLatestBlockhash({ commitment: "finalized" }).send(),
  ]);
  const { lastValidBlockHeight } = latestBlockhash.value;

  if (sponsorshipMode === "sign-only") {
    assertFeeOnlyInstructions(instructions, feePayer);
  }
  const message = buildSponsoredTransactionMessage({
    feePayer,
    instructions,
    latestBlockhash: latestBlockhash.value,
    addressLookupTables,
    version,
  });
  const compiled = compileTransaction(message);
  assertPacketSize(transactionCodec.getSizeFromValue(compiled));
  if (sponsorshipMode === "sign-only" && Object.keys(compiled.signatures).length < 2) {
    throw new Error("Fee-only sponsorship requires a non-sponsor signer");
  }

  const withSigners = signers.length > 0
    ? addSignersToTransactionMessage([...signers], message)
    : message;
  const inlineSigned = await partiallySignTransactionMessageWithSigners(withSigners);
  const inlineWire = transactionCodec.encode(inlineSigned);
  const inlineApproval = decodeCanonicalWire(inlineWire);
  assertUnchangedApproval(compiled, inlineApproval);
  const approvedTransaction = externalSign
    ? decodeCanonicalWire(Uint8Array.from(await externalSign(Uint8Array.from(inlineWire))))
    : inlineApproval;
  assertUnchangedApproval(inlineApproval, approvedTransaction);

  if (sponsorshipMode === "sign-only") {
    await verifyUserApproval(approvedTransaction, feePayer);
  }

  const response = await sponsorshipRpc
    .requestSponsorship([getBase64EncodedWireTransaction(approvedTransaction)])
    .send();

  if (sponsorshipMode === "legacy-broadcast" && !("signedTransaction" in response)) {
    const confirmation = confirmationOptions
      ? await waitForSignatureConfirmation(solanaRpc, response.signature, confirmationOptions)
      : undefined;
    return { ...response, submission: "legacy-broadcast", confirmation };
  }
  if (sponsorshipMode !== "sign-only" || !("signedTransaction" in response)) {
    throw new Error(`Invalid sponsorship response for ${sponsorshipMode} deployment`);
  }

  await verifySponsorship(response, approvedTransaction, feePayer);

  const blockhashContext = latestBlockhash.context.slot;
  const contextSlot = params.minContextSlot !== undefined && params.minContextSlot > blockhashContext
    ? params.minContextSlot
    : blockhashContext;
  const broadcast = await broadcastSignedTransaction(
    solanaRpc, response.signedTransaction, response.signature, contextSlot,
  );
  const confirmation = confirmationOptions && broadcast.submission !== "rejected"
    ? await waitForSignatureConfirmation(
      solanaRpc, response.signature, confirmationOptions, lastValidBlockHeight,
    )
    : undefined;

  return { ...response, ...broadcast, lastValidBlockHeight, confirmation };
}

function assertPacketSize(size: number): void {
  if (size > MAX_TRANSACTION_SIZE) {
    throw new Error(`Transaction exceeds the ${MAX_TRANSACTION_SIZE}-byte packet limit`);
  }
}

function decodeCanonicalWire(wire: ReadonlyUint8Array): Transaction {
  assertPacketSize(wire.length);
  const transaction = transactionCodec.decode(wire);
  if (!bytesEqual(wire, transactionCodec.encode(transaction))) {
    throw new Error("Invalid canonical transaction wire");
  }
  return transaction;
}

function assertUnchangedApproval(before: Transaction, after: Transaction): void {
  if (!bytesEqual(before.messageBytes, after.messageBytes)) {
    throw new Error("Approval changed transaction message bytes");
  }
  for (const account of Object.keys(before.signatures) as Address[]) {
    const original = before.signatures[account];
    const returned = after.signatures[account];
    if (original && (!returned || !bytesEqual(original, returned))) {
      throw new Error(`Approval changed an existing signature for ${account}`);
    }
  }
}

function assertFeeOnlyInstructions(instructions: readonly IInstruction[], feePayer: Address): void {
  for (const { programAddress, accounts, data } of instructions) {
    if (programAddress === feePayer || accounts?.some(({ address }) => address === feePayer)) {
      throw new Error("The sponsor fee payer cannot be an instruction account or program");
    }
    if (programAddress === SYSTEM_PROGRAM_ADDRESS &&
      data?.[0] === ADVANCE_NONCE_ACCOUNT_DISCRIMINATOR &&
      data[1] === 0 && data[2] === 0 && data[3] === 0) {
      throw new Error("Fee-only sponsorship requires a recent blockhash");
    }
  }
}

async function verifyUserApproval(transaction: Transaction, feePayer: Address): Promise<void> {
  if (transaction.signatures[feePayer] !== null) {
    throw new Error("Approval must leave the sponsor signature slot empty");
  }

  await Promise.all(
    (Object.keys(transaction.signatures) as Address[]).filter(
      (account) => account !== feePayer,
    ).map(async (account) => {
      const proof = transaction.signatures[account];
      if (!proof || !await verifySignature(
        await getPublicKeyFromAddress(account), proof, transaction.messageBytes,
      )) {
        throw new Error(`Approval must provide a valid signature for ${account}`);
      }
    }),
  );
}

async function verifySponsorship(
  response: SponsorshipResponse,
  approved: Transaction,
  feePayer: Address,
): Promise<void> {
  if (response.feePayer !== feePayer) {
    throw new Error("Sponsorship response changed the fee payer");
  }

  if (response.signedTransaction.length > Math.ceil(MAX_TRANSACTION_SIZE / 3) * 4) {
    throw new Error("Sponsorship response exceeds the transaction packet limit");
  }
  const signed = decodeCanonicalWire(getBase64Encoder().encode(response.signedTransaction));
  if (getBase64EncodedWireTransaction(signed) !== response.signedTransaction) {
    throw new Error("Sponsorship response must use canonical base64");
  }
  assertUnchangedApproval(approved, signed);
  const proof = signed.signatures[feePayer];
  if (!proof || response.signature !== getSignatureFromTransaction(signed) ||
    !await verifySignature(await getPublicKeyFromAddress(feePayer), proof, signed.messageBytes)) {
    throw new Error("Sponsorship response has an invalid sponsor signature");
  }
}

async function broadcastSignedTransaction(
  rpc: Rpc<SolanaRpcApi>,
  wire: Base64EncodedWireTransaction,
  signature: string,
  minContextSlot: Slot,
): Promise<BroadcastResult> {
  try {
    const submittedSignature = await rpc.sendTransaction(wire, {
      encoding: "base64",
      skipPreflight: false,
      preflightCommitment: "confirmed",
      maxRetries: 0n,
      minContextSlot,
    }).send();

    if (submittedSignature !== signature) {
      throw new Error("Solana RPC returned a different transaction signature");
    }
    return { submission: "submitted" };
  } catch (error) {
    const rejected = isSolanaError(error, SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE)
      && !isSolanaError(error.cause, SOLANA_ERROR__TRANSACTION_ERROR__ALREADY_PROCESSED);
    return { submission: rejected ? "rejected" : "unknown", submissionError: error };
  }
}
