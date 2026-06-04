import {
  AccountRole,
  type Address,
  type IInstruction,
} from "@solana/kit";
import {
  getTransferSolInstructionDataEncoder,
  SYSTEM_PROGRAM_ADDRESS,
} from "@solana-program/system";
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  getCreateAssociatedTokenIdempotentInstructionDataEncoder,
  getTransferCheckedInstructionDataEncoder,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token";

export type SwigTransferSolParams = {
  /** Swig deposit PDA, not a local signer. */
  from: Address;
  to: Address;
  lamports: bigint;
};

/**
 * SOL transfer whose PDA `from` is signed by swig's sign CPI.
 */
export function getSwigTransferSolInstruction(
  params: SwigTransferSolParams,
): IInstruction {
  const data = getTransferSolInstructionDataEncoder().encode({
    amount: params.lamports,
  });
  return {
    programAddress: SYSTEM_PROGRAM_ADDRESS,
    accounts: [
      { address: params.from, role: AccountRole.WRITABLE_SIGNER },
      { address: params.to, role: AccountRole.WRITABLE },
    ],
    data,
  };
}

export type SwigTransferTokenParams = {
  /** Source token account, usually the deposit address ATA. */
  source: Address;
  /** Destination token account, usually the recipient ATA. */
  destination: Address;
  /** SPL token mint. */
  mint: Address;
  /** Swig deposit PDA, marked signer for swig CPI. */
  authority: Address;
  /** Raw token amount in base units. */
  amount: bigint;
  /** Mint decimals for TransferChecked. */
  decimals: number;
  /** Optional token-program override, e.g. Token-2022. */
  tokenProgram?: Address;
};

/**
 * TransferChecked whose PDA `authority` is signed by swig's sign CPI.
 */
export function getSwigTransferTokenInstruction(
  params: SwigTransferTokenParams,
): IInstruction {
  const data = getTransferCheckedInstructionDataEncoder().encode({
    amount: params.amount,
    decimals: params.decimals,
  });
  return {
    programAddress: params.tokenProgram ?? TOKEN_PROGRAM_ADDRESS,
    accounts: [
      { address: params.source, role: AccountRole.WRITABLE },
      { address: params.mint, role: AccountRole.READONLY },
      { address: params.destination, role: AccountRole.WRITABLE },
      { address: params.authority, role: AccountRole.READONLY_SIGNER },
    ],
    data,
  };
}

export type SwigCreateAssociatedTokenIdempotentParams = {
  /** Sponsor fee payer; funds ATA rent when created. */
  payer: Address;
  /** Associated token account address. */
  ata: Address;
  /** ATA owner. */
  owner: Address;
  /** Token mint. */
  mint: Address;
  /** Optional token-program override, e.g. Token-2022. */
  tokenProgram?: Address;
};

/**
 * Idempotent ATA create with sponsor fee payer marked as signer.
 */
export function getSwigCreateAssociatedTokenIdempotentInstruction(
  params: SwigCreateAssociatedTokenIdempotentParams,
): IInstruction {
  const data = getCreateAssociatedTokenIdempotentInstructionDataEncoder().encode(
    {},
  );
  return {
    programAddress: ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
    accounts: [
      { address: params.payer, role: AccountRole.WRITABLE_SIGNER },
      { address: params.ata, role: AccountRole.WRITABLE },
      { address: params.owner, role: AccountRole.READONLY },
      { address: params.mint, role: AccountRole.READONLY },
      { address: SYSTEM_PROGRAM_ADDRESS, role: AccountRole.READONLY },
      {
        address: params.tokenProgram ?? TOKEN_PROGRAM_ADDRESS,
        role: AccountRole.READONLY,
      },
    ],
    data,
  };
}
