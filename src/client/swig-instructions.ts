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
  /** The swig wallet's deposit address (a PDA — not a TransactionSigner). */
  from: Address;
  to: Address;
  lamports: bigint;
};

/**
 * Builds a system-program SOL transfer instruction where `from` is a PDA
 * (the swig deposit address) marked as WRITABLE_SIGNER. The swig program's
 * signV1 CPI will satisfy the signer requirement at runtime.
 *
 * Power-user escape hatch — prefer `account.transferSol({to, lamports,
 * signWith})` which builds this internally and broadcasts in one call.
 * Use the raw helper only when you genuinely need multi-instruction
 * composition through `account.send({ instructions: [...] })`.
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
  /**
   * The source token account — typically the ATA for
   * `(mint, depositAddress)`. The swig program's signV1 CPI satisfies
   * the signer requirement on the `authority` (the swig deposit
   * address), so the source token account itself only needs the
   * WRITABLE role.
   */
  source: Address;
  /** The destination token account (typically `(mint, to)`'s ATA). */
  destination: Address;
  /** The SPL token mint. Used by `getTransferCheckedInstruction` to
   *  cross-check the decimals at runtime. */
  mint: Address;
  /**
   * The token-account owner — for swig-managed token accounts this is
   * the swig wallet's deposit address (a PDA). Marked READONLY_SIGNER
   * so the swig signV1 CPI satisfies the signer requirement at runtime.
   */
  authority: Address;
  /** Raw token amount in base units (caller handles decimals). */
  amount: bigint;
  /** Mint's decimals. Required by the Token program's TransferChecked
   *  instruction to guard against decimal mis-encoding at the boundary. */
  decimals: number;
  /**
   * Optional token-program override (e.g. Token-2022). Defaults to
   * the legacy Token program.
   */
  tokenProgram?: Address;
};

/**
 * Builds an SPL Token `TransferChecked` instruction where `authority`
 * is a PDA (the swig deposit address) marked as READONLY_SIGNER. The
 * swig program's signV1 CPI satisfies the signer requirement at runtime.
 *
 * Power-user escape hatch — prefer `account.transferToken({mint, to,
 * amount, decimals, signWith})` which builds this internally (alongside
 * the createAssociatedTokenIdempotent prelude) and broadcasts in one call.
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
  /** The sponsor fee-payer — funds rent for the ATA on creation. */
  payer: Address;
  /** The associated token account address (use `findAssociatedTokenPda`). */
  ata: Address;
  /** The wallet that will own the ATA. */
  owner: Address;
  /** The token mint. */
  mint: Address;
  /**
   * Optional token-program override (e.g. Token-2022). Defaults to
   * the legacy Token program.
   */
  tokenProgram?: Address;
};

/**
 * Builds the Associated Token Account program's `CreateIdempotent`
 * instruction. Idempotent — a no-op when the ATA already exists, so it
 * can safely precede a `TransferChecked` without a pre-flight RPC to
 * check existence.
 *
 * `payer` is marked WRITABLE_SIGNER because the sponsor pays the rent
 * deposit; the surrounding `sponsorAndSend` flow ensures the sponsor
 * actually signs the wire transaction.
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
