import {
  createNoopSigner,
  getBase64Encoder,
  type Address,
  type AccountInfoBase,
  type AccountInfoWithBase64EncodedData,
  type Rpc,
  type Slot,
  type SolanaRpcApi,
} from "@solana/kit";
import {
  AccountState,
  findAssociatedTokenPda,
  getCreateAssociatedTokenIdempotentInstruction,
  getTokenDecoder,
  getTokenSize,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token";

export const SYSTEM_PROGRAM_ADDRESS = "11111111111111111111111111111111";

export type RecipientAta = {
  address: Address;
  instruction: ReturnType<typeof getCreateAssociatedTokenIdempotentInstruction> | null;
  expectedDeposit: bigint;
  maximumDeposit: bigint;
  contextSlot: Slot;
};

export function legacyAta(owner: Address, mint: Address) {
  return findAssociatedTokenPda({ owner, mint, tokenProgram: TOKEN_PROGRAM_ADDRESS });
}

export function decodeLegacyTokenAccount(
  account: { owner: Address; executable: boolean; data: readonly [string, "base64"] } | null,
  owner: Address,
  mint: Address,
) {
  if (!account || account.executable || account.owner !== TOKEN_PROGRAM_ADDRESS) return null;
  const bytes = getBase64Encoder().encode(account.data[0]);
  if (bytes.length !== getTokenSize()) return null;
  const token = getTokenDecoder().decode(bytes);
  return token.owner === owner && token.mint === mint && token.state === AccountState.Initialized
    ? token
    : null;
}

export async function prepareRecipientAta(
  rpc: Rpc<SolanaRpcApi>,
  { payer, owner, mint }: { payer: Address; owner: Address; mint: Address },
  observed?: {
    address: Address;
    value: (AccountInfoBase & AccountInfoWithBase64EncodedData) | null;
    context: { slot: Slot };
  },
): Promise<RecipientAta> {
  const address = observed?.address ?? (await legacyAta(owner, mint))[0];
  const { value, context } = observed ??
    await rpc.getAccountInfo(address, { encoding: "base64", commitment: "confirmed" }).send();
  if (decodeLegacyTokenAccount(value, owner, mint)) {
    return { address, instruction: null, expectedDeposit: 0n, maximumDeposit: 0n, contextSlot: context.slot };
  }
  if (value && (value.owner !== SYSTEM_PROGRAM_ADDRESS || value.executable || value.data[0] !== "")) {
    throw new Error("Invalid recipient token account");
  }
  const maximumDeposit = await rpc.getMinimumBalanceForRentExemption(BigInt(getTokenSize()), { commitment: "confirmed" }).send();
  const prefund = value?.lamports ?? 0n;
  return {
    address,
    instruction: getCreateAssociatedTokenIdempotentInstruction({ payer: createNoopSigner(payer), ata: address, owner, mint }),
    expectedDeposit: prefund < maximumDeposit ? maximumDeposit - prefund : 0n,
    maximumDeposit,
    contextSlot: context.slot,
  };
}
