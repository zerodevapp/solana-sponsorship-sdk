import {
  AccountRole,
  address,
  createNoopSigner,
  type Address,
  type IInstruction,
  type KeyPairSigner,
} from "@solana/kit";
import {
  AuthorityType,
  findAssociatedTokenPda,
  getCreateAssociatedTokenInstruction,
  getSetAuthorityInstruction,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token";
import type { ZeroDevSponsorClient } from "./index.js";

const TOKEN_2022 = address("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const NATIVE_LEGACY_MINT = address("So11111111111111111111111111111111111111112");
const NATIVE_2022_MINT = address("9pan9bMn5HatX4EJdBwg9VgCa7Uz5HL8N1m5D3NdXejP");

export type BuildAssociatedTokenAccountInstructionsParams = {
  client: Pick<ZeroDevSponsorClient, "solanaRpc" | "getFeePayer">;
  owner: Address;
  ownerSigner?: KeyPairSigner;
  wallet: KeyPairSigner;
  mint: Address;
  tokenProgram?: Address;
};

export type AssociatedTokenAccountPreparationResult =
  | { kind: "existing"; ataAddress: Address; sendParams: null }
  | {
      kind: "wallet-funded";
      ataAddress: Address;
      sendParams: { instructions: [IInstruction] };
    }
  | {
      kind: "sponsored";
      ataAddress: Address;
      sendParams: {
        instructions: [IInstruction, IInstruction];
        feePayer: Address;
      };
    };

export async function buildAssociatedTokenAccountInstructions({
  client,
  owner,
  ownerSigner,
  wallet,
  mint,
  tokenProgram = TOKEN_PROGRAM_ADDRESS,
}: BuildAssociatedTokenAccountInstructionsParams): Promise<AssociatedTokenAccountPreparationResult> {
  if (tokenProgram !== TOKEN_PROGRAM_ADDRESS && tokenProgram !== TOKEN_2022) {
    throw new Error(`Unsupported token program: ${tokenProgram}`);
  }
  if (ownerSigner && ownerSigner.address !== owner) {
    throw new Error("ownerSigner must sign for the ATA owner");
  }

  const [ataAddress] = await findAssociatedTokenPda({ owner, mint, tokenProgram });
  const account = await client.solanaRpc.getAccountInfo(ataAddress, { encoding: "base64" }).send();
  if (account.value?.owner === tokenProgram) {
    return { kind: "existing", ataAddress, sendParams: null };
  }

  const lockSigner = ownerSigner ?? (owner === wallet.address ? wallet : undefined);
  if (
    tokenProgram === TOKEN_2022 &&
    mint !== NATIVE_LEGACY_MINT &&
    mint !== NATIVE_2022_MINT &&
    lockSigner
  ) {
    const sponsor = await client.getFeePayer();
    const create = getCreateAssociatedTokenInstruction({
      payer: createNoopSigner(sponsor),
      ata: ataAddress,
      owner,
      mint,
      tokenProgram,
    });
    const accounts = create.accounts;
    const sponsorCreate: IInstruction = {
      ...create,
      accounts: [
        { address: sponsor, role: AccountRole.WRITABLE_SIGNER },
        ...accounts.slice(1),
      ],
    };
    const lock = getSetAuthorityInstruction(
      {
        owned: ataAddress,
        owner: lockSigner,
        authorityType: AuthorityType.CloseAccount,
        newAuthority: sponsor,
      },
      { programAddress: TOKEN_2022 },
    );
    return {
      kind: "sponsored",
      ataAddress,
      sendParams: {
        instructions: [sponsorCreate, lock],
        feePayer: sponsor,
      },
    };
  }

  const create = getCreateAssociatedTokenInstruction({
    payer: wallet,
    ata: ataAddress,
    owner,
    mint,
    tokenProgram,
  });
  return {
    kind: "wallet-funded",
    ataAddress,
    sendParams: { instructions: [create] },
  };
}
