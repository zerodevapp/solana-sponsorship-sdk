import {
  AccountRole,
  type Address,
  type IInstruction,
} from "@solana/kit";

export function assertInstructionsOnlyRequireSponsorSignature(
  instructions: IInstruction[],
  sponsor: Address,
  guidance: string,
): void {
  const extraSigners = new Set<Address>();
  for (const instruction of instructions) {
    for (const account of instruction.accounts ?? []) {
      if (!isSignerRole(account.role)) continue;
      if (account.address !== sponsor) {
        extraSigners.add(account.address);
      }
    }
  }
  if (extraSigners.size === 0) return;

  const signerList = [...extraSigners].join(", ");
  throw new Error(
    `passkey-signed transaction requires unsupported non-sponsor signature(s): ${signerList}. ${guidance}`,
  );
}

function isSignerRole(role: AccountRole): boolean {
  return (
    role === AccountRole.READONLY_SIGNER || role === AccountRole.WRITABLE_SIGNER
  );
}
