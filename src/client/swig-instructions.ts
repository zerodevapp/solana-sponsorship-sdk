import {
  AccountRole,
  type Address,
  type IInstruction,
} from "@solana/kit";
import {
  getTransferSolInstructionDataEncoder,
  SYSTEM_PROGRAM_ADDRESS,
} from "@solana-program/system";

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
 * Use this instead of `@solana-program/system`'s `getTransferSolInstruction`
 * for swig-inner SOL transfers, since the latter requires a TransactionSigner
 * (which a PDA cannot be).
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
    data: data as Uint8Array,
  };
}
