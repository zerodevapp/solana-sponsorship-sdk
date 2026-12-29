import {
  createNoopSigner,
  getBase64Decoder,
  getBase64Encoder,
  getTransactionDecoder,
  type Address,
  type AddressesByLookupTableAddress,
  type Base64EncodedWireTransaction,
  type IInstruction,
  type Rpc,
  type SolanaRpcApi,
  type TransactionMessageBytesBase64,
} from "@solana/kit";
import {
  getMintDecoder,
  getMintSize,
  getTransferCheckedInstruction,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token";
import { InsufficientNativeFunding, UnsupportedNativeFundingRoute } from "../funding/errors.js";
import type { GetNativeSwap } from "../funding/native-swap.js";
import {
  decodeLegacyTokenAccount,
  legacyAta,
  prepareRecipientAta,
  SYSTEM_PROGRAM_ADDRESS,
} from "./associated-token-preparation.js";
import type { SponsorAndSendParams, SponsorAndSendResult } from "./sponsor-and-send.js";

export type FundingOffer = { source: Address; mint: Address; rawAmount: bigint };

export type TransferApproval = {
  transfer: { to: Address; mint: Address; amount: bigint };
  expectedNewAccounts: readonly Address[];
  expectedDeposit: bigint;
  maximumDeposit: bigint;
  funding?: { mint: Address; maximumDebit: bigint; minimumOutput: bigint };
  expectedResidualSol: bigint;
  sponsoredNetworkFee: bigint;
};

export type TransferTokenParams = {
  wallet: Address;
  to: Address;
  mint: Address;
  amount: bigint;
  payment?: FundingOffer;
  confirm?: SponsorAndSendParams["confirm"];
  approve: (transaction: Uint8Array, summary: TransferApproval) => Promise<Uint8Array>;
};

type TransferDependencies = {
  solanaRpc: Rpc<SolanaRpcApi>;
  getFeePayer(): Promise<Address>;
  sponsorAndSend(params: SponsorAndSendParams): Promise<SponsorAndSendResult>;
  getNativeSwap?: GetNativeSwap;
};

export async function transferToken(
  deps: TransferDependencies,
  params: TransferTokenParams,
): Promise<SponsorAndSendResult> {
  const { solanaRpc: rpc } = deps;
  const { wallet, to, mint, amount } = params;
  if (amount <= 0n || to === wallet) throw new Error("A positive transfer to a different wallet is required");
  const [[source], [target], feePayer] = await Promise.all([
    legacyAta(wallet, mint),
    legacyAta(to, mint),
    deps.getFeePayer(),
  ]);
  const snapshot = await rpc.getMultipleAccounts([mint, source, wallet, target], {
    encoding: "base64", commitment: "confirmed",
  }).send();
  if (wallet === feePayer || to === feePayer) throw new Error("Sponsor may only appear as fee payer");
  const [mintAccount, sourceAccount, walletAccount, targetAccount] = snapshot.value;
  const recipient = await prepareRecipientAta(rpc, { payer: wallet, owner: to, mint }, {
    address: target, value: targetAccount, context: snapshot.context,
  });
  const token = decodeLegacyTokenAccount(sourceAccount, wallet, mint);
  if (!token || token.amount < amount) throw new Error("Insufficient balance in the wallet's legacy token ATA");
  if (!mintAccount || mintAccount.owner !== TOKEN_PROGRAM_ADDRESS || mintAccount.executable) {
    throw new Error("Only initialized legacy SPL Token mints are supported");
  }
  const mintBytes = getBase64Encoder().encode(mintAccount.data[0]);
  if (mintBytes.length !== getMintSize()) throw new Error("Invalid legacy SPL Token mint");
  const { decimals, isInitialized } = getMintDecoder().decode(mintBytes);
  if (!isInitialized) throw new Error("Token mint is not initialized");
  if (walletAccount && (
    walletAccount.owner !== SYSTEM_PROGRAM_ADDRESS || walletAccount.executable || walletAccount.data[0] !== ""
  )) throw new Error("The wallet must be a system account with no data");

  const walletSigner = recipient.instruction?.accounts[0].signer ?? createNoopSigner(wallet);
  const instructions: IInstruction[] = [
    ...(recipient.instruction ? [recipient.instruction] : []),
    getTransferCheckedInstruction({
      source, mint, destination: recipient.address, authority: walletSigner, amount, decimals,
    }),
  ];
  const lamports = walletAccount?.lamports ?? 0n;
  const floor = recipient.instruction
    ? await rpc.getMinimumBalanceForRentExemption(0n, { commitment: "confirmed" }).send()
    : 0n;
  const residual = lamports - recipient.expectedDeposit;
  let funding: TransferApproval["funding"];
  let addressLookupTables: AddressesByLookupTableAddress | undefined;
  let contextSlot = recipient.contextSlot;
  if (residual < 0n || (residual > 0n && residual < floor)) {
    const { payment } = params;
    if (!payment) throw new InsufficientNativeFunding("The wallet has insufficient native SOL to fund the recipient ATA");
    if (!deps.getNativeSwap || payment.source !== source || payment.mint !== mint) {
      throw new UnsupportedNativeFundingRoute("The funding offer must use the same qualified token source as the transfer");
    }
    const request = {
      wallet, source, mint, rawAmount: payment.rawAmount, feePayer, businessSource: source,
      businessAmount: amount, sourceBalance: token.amount,
      minimumOutput: recipient.maximumDeposit + floor - lamports,
      retainedInstructions: [...instructions],
    };
    if (payment.rawAmount <= 0n || amount + payment.rawAmount > token.amount) {
      throw new InsufficientNativeFunding("The token source cannot cover the transfer and approved funding offer");
    }
    const { loadQualifiedPoolAccounts, qualifyNativeSwap } = await import("../funding/native-swap.js");
    const [raw, view] = await Promise.all([
      deps.getNativeSwap({ wallet, source, mint, rawAmount: payment.rawAmount }),
      loadQualifiedPoolAccounts(rpc, request),
    ]);
    const swap = qualifyNativeSwap(raw, request, view);
    if (view.contextSlot !== undefined && view.contextSlot > contextSlot) contextSlot = view.contextSlot;
    addressLookupTables = swap.addressLookupTables;
    instructions.unshift(swap.instruction);
    funding = { mint, maximumDebit: swap.rawAmount, minimumOutput: swap.minimumOutput };
  }

  return deps.sponsorAndSend({
    instructions,
    feePayer,
    addressLookupTables,
    minContextSlot: contextSlot,
    confirm: params.confirm,
    externalSign: async (wire) => {
      const transaction = getTransactionDecoder().decode(wire);
      const encode = getBase64Decoder();
      const [simulation, fee] = await Promise.all([
        rpc.simulateTransaction(encode.decode(wire) as Base64EncodedWireTransaction, {
          encoding: "base64", commitment: "confirmed", sigVerify: false,
          minContextSlot: contextSlot,
          accounts: { encoding: "base64", addresses: [wallet] },
        }).send(),
        rpc.getFeeForMessage(encode.decode(transaction.messageBytes) as TransactionMessageBytesBase64, {
          commitment: "confirmed", minContextSlot: contextSlot,
        }).send(),
      ]);
      if (simulation.value.err !== null || !simulation.value.accounts || fee.value === null) {
        throw new Error("Could not simulate and price the approved transfer");
      }
      return params.approve(wire, {
        transfer: { to, mint, amount },
        expectedNewAccounts: recipient.instruction ? [recipient.address] : [],
        expectedDeposit: recipient.expectedDeposit,
        maximumDeposit: recipient.maximumDeposit,
        expectedResidualSol: simulation.value.accounts[0]?.lamports ?? 0n,
        sponsoredNetworkFee: fee.value,
        ...(funding && { funding }),
      });
    },
  });
}
