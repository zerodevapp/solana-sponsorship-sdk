import {
  address,
  getAddressDecoder,
  getBase64Encoder,
  type AccountInfoBase,
  type AccountInfoWithBase64EncodedData,
  type Address,
  type AddressesByLookupTableAddress,
  type IInstruction,
  type Rpc,
  type Slot,
  type SolanaRpcApi,
} from "@solana/kit";
import {
  findAssociatedTokenPda,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token";
import {
  JUPITER_PROGRAM,
  NATIVE_MINT,
  ROUTE_LOOKUP_TABLE,
  USDC_MINT,
  WHIRLPOOL_PROGRAM,
  qualifyJupiterNativeSwap,
} from "./jupiter.js";
import { InsufficientNativeFunding, UnsupportedNativeFundingRoute } from "./errors.js";

export { InsufficientNativeFunding, UnsupportedNativeFundingRoute } from "./errors.js";

export type RawNativeSwap = unknown;

export type GetNativeSwap = (options: {
  wallet: Address;
  source: Address;
  mint: Address;
  rawAmount: bigint;
}) => Promise<RawNativeSwap>;

export type NativeSwapRequest = Parameters<GetNativeSwap>[0] & {
  feePayer: Address;
  businessSource: Address;
  businessAmount: bigint;
  sourceBalance: bigint;
  minimumOutput: bigint;
  retainedInstructions: readonly IInstruction[];
};

export type QualifiedPoolAccounts = Readonly<{
  walletWsolAta: Address;
  lookupAddresses: readonly Address[];
  contextSlot?: Slot;
}>;

export type NativeSwap = {
  instruction: IInstruction;
  addressLookupTables: AddressesByLookupTableAddress;
  rawAmount: bigint;
  minimumOutput: bigint;
  expectedOutput: bigint;
};

const LOOKUP_TABLE_PROGRAM = address(
  "AddressLookupTab1e1111111111111111111111111",
);
const UPGRADEABLE_LOADER = address(
  "BPFLoaderUpgradeab1e11111111111111111111111",
);
const QUALIFIED_SNAPSHOT_SLOT = 487_374_179n;
const LOOKUP_TABLE_HEADER_SIZE = 56;
const PROGRAM_DATA_HEADER_SIZE = 45;
const LOOKUP_TABLE_ACTIVE = (1n << 64n) - 1n;
const ADDRESS_SIZE = 32;
const PROGRAM_DEPLOYMENTS = [
  [
    JUPITER_PROGRAM,
    address("4Ec7ZxZS6Sbdg5UGSLHbAnM7GQHp2eFd4KYWRexAipQT"),
    484_256_245n,
    2_189_837n,
    "167d078a49f20942f044a6113bd15cafe564a6ec3a677b1dc0762eee7b483e21",
  ],
  [
    WHIRLPOOL_PROGRAM,
    address("CtXfPzz36dH5Ws4UYKZvrQ1Xqzn42ecDW6y8NKuiN8nD"),
    457_152_296n,
    10_485_760n,
    "c422b22f3eefe86dd55878a4f505b9c68c26e241dc96af1573ca032b24b8ee3f",
  ],
  [
    TOKEN_PROGRAM_ADDRESS,
    address("3gvYRKWyXRR9xKWe1ZjPhLY5ZJRN7KDB4rFZFGoJfFk2"),
    419_472_000n,
    108_645n,
    "8190d3f7ceb6cb7a7a8d8924bff89f9f611e15ce1f806f2b6237f3311a98f697",
  ],
] as const;

const accountKeys = PROGRAM_DEPLOYMENTS.flatMap(([program, programData]) => [
  program,
  programData,
]);
const addressDecoder = getAddressDecoder();
const base64ToBytes = getBase64Encoder();
const verifiedPrograms = new WeakMap<Rpc<SolanaRpcApi>, Promise<Slot>>();

type RpcAccount = (AccountInfoBase & AccountInfoWithBase64EncodedData) | null;

function validateDeployments(accounts: readonly RpcAccount[]) {
  for (const [
    index,
    [, dataAddress, deploymentSlot, space],
  ] of PROGRAM_DEPLOYMENTS.entries()) {
    const program = accounts[index * 2];
    const programData = accounts[index * 2 + 1];
    if (
      !program?.executable ||
      program.owner !== UPGRADEABLE_LOADER ||
      !programData ||
      programData.executable ||
      programData.owner !== UPGRADEABLE_LOADER ||
      program.space !== 36n ||
      programData.space !== space
    ) {
      throw new UnsupportedNativeFundingRoute(
        "A qualified swap program deployment is unavailable",
      );
    }
    const programBytes = base64ToBytes.encode(program.data[0]);
    const dataBytes = base64ToBytes.encode(programData.data[0]);
    if (
      programBytes.length !== 36 ||
      dataBytes.length !== PROGRAM_DATA_HEADER_SIZE ||
      new DataView(programBytes.buffer, programBytes.byteOffset).getUint32(
        0,
        true,
      ) !== 2 ||
      addressDecoder.decode(programBytes, 4) !== dataAddress
    ) {
      throw new UnsupportedNativeFundingRoute(
        "A qualified swap executable has changed",
      );
    }
    const deployment = new DataView(
      dataBytes.buffer,
      dataBytes.byteOffset,
      dataBytes.byteLength,
    );
    if (
      deployment.getUint32(0, true) !== 3 ||
      deployment.getBigUint64(4, true) !== deploymentSlot
    ) {
      throw new UnsupportedNativeFundingRoute(
        "A qualified swap program deployment has changed",
      );
    }
  }
}

async function verifyExecutableBytes(rpc: Rpc<SolanaRpcApi>, minContextSlot: bigint) {
  const { value, context } = await rpc.getMultipleAccounts(
    PROGRAM_DEPLOYMENTS.map(([, programData]) => programData),
    { encoding: "base64", commitment: "finalized", minContextSlot },
  ).send();
  for (const [index, [, , , space, fingerprint]] of PROGRAM_DEPLOYMENTS.entries()) {
    const account = value[index];
    if (!account || account.executable || account.owner !== UPGRADEABLE_LOADER || account.space !== space) {
      throw new UnsupportedNativeFundingRoute("A qualified swap program fingerprint is unavailable");
    }
    const bytes = base64ToBytes.encode(account.data[0]);
    if (bytes.length !== Number(space)) {
      throw new UnsupportedNativeFundingRoute("A qualified swap program fingerprint has invalid data");
    }
    const digest = await crypto.subtle.digest("SHA-256", Uint8Array.from(bytes.subarray(PROGRAM_DATA_HEADER_SIZE)));
    const actual = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    if (actual !== fingerprint) {
      throw new UnsupportedNativeFundingRoute("A qualified swap program fingerprint has changed");
    }
  }
  return context.slot;
}

function requireExecutableFingerprints(rpc: Rpc<SolanaRpcApi>, minContextSlot: bigint): Promise<Slot> {
  const cached = verifiedPrograms.get(rpc);
  if (cached) return cached;
  const verification = verifyExecutableBytes(rpc, minContextSlot).catch((error) => {
    verifiedPrograms.delete(rpc);
    throw error;
  });
  verifiedPrograms.set(rpc, verification);
  return verification;
}

function readLookupTable(
  account: RpcAccount | undefined,
  slot: bigint,
): readonly Address[] {
  if (
    !account ||
    account.executable ||
    account.owner !== LOOKUP_TABLE_PROGRAM
  ) {
    throw new UnsupportedNativeFundingRoute(
      "The qualified swap lookup table is unavailable",
    );
  }
  const bytes = base64ToBytes.encode(account.data[0]);
  const addressBytes = bytes.length - LOOKUP_TABLE_HEADER_SIZE;
  if (
    addressBytes <= 0 ||
    addressBytes > 256 * ADDRESS_SIZE ||
    addressBytes % ADDRESS_SIZE !== 0
  ) {
    throw new UnsupportedNativeFundingRoute(
      "The qualified swap lookup table has invalid data",
    );
  }
  const metadata = new DataView(
    bytes.buffer,
    bytes.byteOffset,
    bytes.byteLength,
  );
  if (
    metadata.getUint32(0, true) !== 1 ||
    metadata.getBigUint64(4, true) !== LOOKUP_TABLE_ACTIVE ||
    metadata.getBigUint64(12, true) >= slot
  ) {
    throw new UnsupportedNativeFundingRoute(
      "The qualified swap lookup table is inactive",
    );
  }
  return Object.freeze(
    Array.from({ length: addressBytes / ADDRESS_SIZE }, (_, index) =>
      addressDecoder.decode(
        bytes,
        LOOKUP_TABLE_HEADER_SIZE + index * ADDRESS_SIZE,
      ),
    ),
  );
}

export async function loadQualifiedPoolAccounts(
  rpc: Rpc<SolanaRpcApi>,
  request: Pick<NativeSwapRequest, "wallet">,
): Promise<QualifiedPoolAccounts> {
  const config = {
    encoding: "base64",
    commitment: "finalized",
    minContextSlot: QUALIFIED_SNAPSHOT_SLOT,
  } as const;
  const [[walletWsolAta], programs, lookupTable] = await Promise.all([
    findAssociatedTokenPda({
      owner: request.wallet,
      mint: NATIVE_MINT,
      tokenProgram: TOKEN_PROGRAM_ADDRESS,
    }),
    rpc
      .getMultipleAccounts(accountKeys, {
        ...config,
        dataSlice: { offset: 0, length: PROGRAM_DATA_HEADER_SIZE },
      })
      .send(),
    rpc.getMultipleAccounts([ROUTE_LOOKUP_TABLE], config).send(),
  ]);
  validateDeployments(programs.value);
  const lookupAddresses = readLookupTable(
    lookupTable.value[0],
    lookupTable.context.slot,
  );
  const verifiedSlot = await requireExecutableFingerprints(rpc, programs.context.slot);
  const contextSlot = [programs.context.slot, lookupTable.context.slot, verifiedSlot]
    .reduce((a, b) => a > b ? a : b);
  return Object.freeze({ walletWsolAta, lookupAddresses, contextSlot });
}

export function qualifyNativeSwap(
  response: RawNativeSwap,
  request: NativeSwapRequest,
  view: QualifiedPoolAccounts,
): NativeSwap {
  if (request.mint !== USDC_MINT || request.source !== request.businessSource) {
    throw new UnsupportedNativeFundingRoute(
      "Native funding requires the business USDC source account",
    );
  }
  if (
    request.rawAmount <= 0n ||
    request.businessAmount <= 0n ||
    request.minimumOutput <= 0n
  ) {
    throw new UnsupportedNativeFundingRoute(
      "Native funding requires positive input and output bounds",
    );
  }
  if (request.sourceBalance < request.businessAmount + request.rawAmount) {
    throw new InsufficientNativeFunding(
      "The USDC balance does not cover the transfer and native funding debit",
    );
  }
  const swap = qualifyJupiterNativeSwap(response, request, view);
  if (swap.minimumOutput < request.minimumOutput) {
    throw new InsufficientNativeFunding(
      "The minimum native swap output is below the funding requirement",
    );
  }
  return { ...swap, addressLookupTables: { [ROUTE_LOOKUP_TABLE]: [...view.lookupAddresses] } };
}
