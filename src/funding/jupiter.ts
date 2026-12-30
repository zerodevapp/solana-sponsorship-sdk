import {
  AccountRole,
  address,
  createNoopSigner,
  getBase64Decoder,
  getBase64Encoder,
  type Address,
  type IInstruction,
  type ReadonlyUint8Array,
} from "@solana/kit";
import {
  getCloseAccountInstruction,
  getCreateAssociatedTokenIdempotentInstruction,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token";
import { UnsupportedNativeFundingRoute } from "./errors.js";

export { UnsupportedNativeFundingRoute } from "./errors.js";

export const JUPITER_PROGRAM = address(
  "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
);
export const WHIRLPOOL_PROGRAM = address(
  "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc",
);
export const USDC_MINT = address(
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
);
export const NATIVE_MINT = address(
  "So11111111111111111111111111111111111111112",
);
export const ROUTE_LOOKUP_TABLE = address(
  "63ZMcVWaQXeiViJvaVqVQBMbTRY5s3iWrT9MCqWU27L9",
);

const WHIRLPOOL = address("83v8iPyZihDEjDdY8RdZddyZNyUtXngz69Lgo9Kt5d6d");
const JUPITER_AUTHORITY = address(
  "GGztQqQ6pCPaJQnNpXBgELr5cs3WwDakRbh1iEMzjgSJ",
);
const JUPITER_EVENT_AUTHORITY = address(
  "D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf",
);
const SHARED_USDC = address("DVCeozFGbe6ew3eWTnZByjHeYqTq1cvbrB7JJhkLxaRJ");
const SHARED_WSOL = address("g7dD1FHSemkUQrX1Eak37wzvDjscgBW2pFCENwjLdMX");
const NATIVE_OUTPUT_ACCOUNT = address(
  "5HeitznGu7rFRpAmZZqyAKTnDMtfTH5xKik4rwvWQaa4",
);
const SOL_VAULT = address("D3CDPQLoa9jY1LXCkpUqd3JQDWz8DX1LDE1dhmJt9fq4");
const USDC_VAULT = address("dwxR9YF7WwnJJu7bPC4UNcWFpcSsooH6fxbpoa3fTbJ");
const FIRST_TICK_ARRAY = address(
  "FXgi6J3vaLJ8qQ6fyDcndYtSHSxG2qSAGFsJzPxVHBHx",
);
const SECOND_TICK_ARRAY = address(
  "H8hg3Fv9pLqBoCxieoLjkyBJDKLWhkoj6RGoaGjbKeHi",
);
const THIRD_TICK_ARRAY = address(
  "BNkEhhngq4oHRMf6sWzdcyacNW3TSLCnEJ2gWpjedTaK",
);
const WHIRLPOOL_ORACLE = address(
  "GwRSc3EPw2fCLJN7zWwcApXgHSrfmj9m4H5sfk1W2SUJ",
);
const SYSTEM_PROGRAM = address("11111111111111111111111111111111");
const COMPUTE_BUDGET_PROGRAM = address(
  "ComputeBudget111111111111111111111111111111",
);

const SHARED_ACCOUNTS_ROUTE_V2 = Uint8Array.of(
  209,
  152,
  83,
  147,
  124,
  254,
  216,
  233,
);
const ZERO_FEES = Uint8Array.of(0, 0, 0, 0);
const WHIRLPOOL_EXACT_IN_LEG = Uint8Array.of(1, 0, 0, 0, 17, 0, 16, 39, 0, 1);
const MAX_SLIPPAGE_BPS = 50;
const BPS_DENOMINATOR = 10_000n;
const ROUTE_FIELDS = new Set([
  "inputMint",
  "outputMint",
  "inAmount",
  "outAmount",
  "otherAmountThreshold",
  "swapMode",
  "slippageBps",
  "priceImpactPct",
  "routePlan",
  "computeBudgetInstructions",
  "setupInstructions",
  "swapInstruction",
  "cleanupInstruction",
  "otherInstructions",
  "tipInstruction",
  "addressesByLookupTableAddress",
  "blockhashWithMetadata",
  "transactionVersion",
]);
const SHARED_BUSINESS_ACCOUNTS = new Set<Address>([
  USDC_MINT,
  TOKEN_PROGRAM_ADDRESS,
  SYSTEM_PROGRAM,
]);

const base64ToBytes = getBase64Encoder();
const bytesToBase64 = getBase64Decoder();

type JupiterRequest = {
  wallet: Address;
  source: Address;
  feePayer: Address;
  rawAmount: bigint;
  retainedInstructions: readonly IInstruction[];
};

function requireRoute(condition: unknown): asserts condition {
  if (!condition) throw new UnsupportedNativeFundingRoute();
}

function object(value: unknown): Record<string, unknown> {
  requireRoute(
    value !== null && typeof value === "object" && !Array.isArray(value),
  );
  return value as Record<string, unknown>;
}

function hasBytesAt(
  bytes: ReadonlyUint8Array,
  offset: number,
  expected: Uint8Array,
): boolean {
  return expected.every((byte, index) => bytes[offset + index] === byte);
}

function swapData(encoded: unknown) {
  requireRoute(
    typeof encoded === "string" && /^[A-Za-z0-9+/]{55}=$/.test(encoded),
  );
  const data = base64ToBytes.encode(encoded);
  requireRoute(data.length === 41 && bytesToBase64.decode(data) === encoded);
  requireRoute(hasBytesAt(data, 0, SHARED_ACCOUNTS_ROUTE_V2) && data[8] === 0);
  requireRoute(
    hasBytesAt(data, 27, ZERO_FEES) &&
      hasBytesAt(data, 31, WHIRLPOOL_EXACT_IN_LEG),
  );
  const fields = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const rawAmount = fields.getBigUint64(9, true);
  const expectedOutput = fields.getBigUint64(17, true);
  const slippageBps = fields.getUint16(25, true);
  requireRoute(
    rawAmount > 0n && expectedOutput > 0n && slippageBps <= MAX_SLIPPAGE_BPS,
  );
  const minimumOutput =
    (expectedOutput * (BPS_DENOMINATOR - BigInt(slippageBps))) /
    BPS_DENOMINATOR;
  return { data, rawAmount, expectedOutput, slippageBps, minimumOutput };
}

function matchesInstruction(
  raw: Record<string, unknown>,
  expected: IInstruction,
): boolean {
  const { accounts = [], data } = expected;
  const rawAccounts = raw.accounts;
  return (
    raw.programId === expected.programAddress &&
    (data === undefined || raw.data === bytesToBase64.decode(data)) &&
    Array.isArray(rawAccounts) &&
    rawAccounts.length === accounts.length &&
    accounts.every(({ address, role }, index) => {
      const account = object(rawAccounts[index]);
      return (
        account.pubkey === address &&
        account.isWritable === ((role & AccountRole.WRITABLE) !== 0) &&
        account.isSigner === ((role & AccountRole.READONLY_SIGNER) !== 0)
      );
    })
  );
}

function qualifiedInstruction(
  request: JupiterRequest,
  data: ReadonlyUint8Array,
): IInstruction {
  const { wallet, source } = request;
  const { READONLY, WRITABLE, READONLY_SIGNER, WRITABLE_SIGNER } = AccountRole;
  const accounts = [
    [JUPITER_AUTHORITY, READONLY],
    [wallet, READONLY_SIGNER],
    [source, WRITABLE],
    [SHARED_USDC, WRITABLE],
    [SHARED_WSOL, WRITABLE],
    [wallet, WRITABLE],
    [USDC_MINT, READONLY, 115],
    [NATIVE_MINT, READONLY, 2],
    [TOKEN_PROGRAM_ADDRESS, READONLY, 3],
    [TOKEN_PROGRAM_ADDRESS, READONLY, 3],
    [JUPITER_EVENT_AUTHORITY, READONLY],
    [JUPITER_PROGRAM, READONLY],
    [WHIRLPOOL_PROGRAM, READONLY, 241],
    [TOKEN_PROGRAM_ADDRESS, READONLY, 3],
    [JUPITER_AUTHORITY, READONLY],
    [WHIRLPOOL, WRITABLE, 239],
    [SHARED_WSOL, WRITABLE],
    [SOL_VAULT, WRITABLE, 240],
    [SHARED_USDC, WRITABLE],
    [USDC_VAULT, WRITABLE, 233],
    [FIRST_TICK_ARRAY, WRITABLE],
    [SECOND_TICK_ARRAY, WRITABLE],
    [THIRD_TICK_ARRAY, WRITABLE],
    [WHIRLPOOL_ORACLE, READONLY, 237],
    [wallet, WRITABLE_SIGNER],
    [NATIVE_OUTPUT_ACCOUNT, WRITABLE],
    [SYSTEM_PROGRAM, READONLY],
  ] as const;
  return {
    programAddress: JUPITER_PROGRAM,
    data,
    accounts: accounts.map(([address, role, addressIndex]) =>
      addressIndex === undefined
        ? { address, role }
        : {
            address,
            role,
            addressIndex,
            lookupTableAddress: ROUTE_LOOKUP_TABLE,
          },
    ),
  };
}

function checkQuote(
  response: Record<string, unknown>,
  decoded: ReturnType<typeof swapData>,
) {
  const {
    inputMint,
    outputMint,
    inAmount,
    outAmount,
    swapMode,
    slippageBps,
    routePlan,
  } = response;
  requireRoute(
    inputMint === USDC_MINT &&
      outputMint === NATIVE_MINT &&
      swapMode === "ExactIn",
  );
  requireRoute(
    inAmount === String(decoded.rawAmount) &&
      outAmount === String(decoded.expectedOutput),
  );
  requireRoute(
    slippageBps === decoded.slippageBps &&
      Array.isArray(routePlan) &&
      routePlan.length === 1,
  );
  const leg = object(routePlan[0]);
  const { ammKey, label, ...amounts } = object(leg.swapInfo);
  requireRoute(
    leg.percent === 100 &&
      leg.bps === 10_000 &&
      ammKey === WHIRLPOOL &&
      label === "Whirlpool",
  );
  requireRoute(
    amounts.inputMint === inputMint &&
      amounts.outputMint === outputMint &&
      amounts.inAmount === inAmount &&
      amounts.outAmount === outAmount,
  );
  requireRoute(
    Object.keys(leg).length === 3 && Object.keys(amounts).length === 4,
  );
}

function checkUnusedInstructions(
  response: Record<string, unknown>,
  wallet: Address,
  walletWsolAta: Address,
) {
  const {
    computeBudgetInstructions = [],
    setupInstructions = [],
    cleanupInstruction,
    otherInstructions = [],
    tipInstruction,
  } = response;
  requireRoute(
    Array.isArray(otherInstructions) &&
      otherInstructions.length === 0 &&
      tipInstruction == null,
  );
  requireRoute(
    Array.isArray(computeBudgetInstructions) &&
      computeBudgetInstructions.length <= 1,
  );
  for (const value of computeBudgetInstructions) {
    const instruction = object(value);
    requireRoute(
      instruction.programId === COMPUTE_BUDGET_PROGRAM &&
        Array.isArray(instruction.accounts) &&
        instruction.accounts.length === 0 &&
        typeof instruction.data === "string" &&
        /^[A-Za-z0-9+/]{12}$/.test(instruction.data) &&
        base64ToBytes.encode(instruction.data)[0] === 3,
    );
  }
  requireRoute(Array.isArray(setupInstructions));
  if (setupInstructions.length === 0 && cleanupInstruction == null) return;

  const signer = createNoopSigner(wallet);
  const create = getCreateAssociatedTokenIdempotentInstruction({
    payer: signer,
    ata: walletWsolAta,
    owner: wallet,
    mint: NATIVE_MINT,
  });
  const close = getCloseAccountInstruction({
    account: walletWsolAta,
    destination: wallet,
    owner: signer,
  });
  requireRoute(
    setupInstructions.length === 1 &&
      matchesInstruction(object(setupInstructions[0]), create),
  );
  requireRoute(matchesInstruction(object(cleanupInstruction), close));
}

function checkLookupTable(
  rawTable: unknown,
  addresses: readonly Address[],
  instruction: IInstruction,
  protectedAddresses: ReadonlySet<Address>,
) {
  const tables = object(rawTable);
  const reported = tables[ROUTE_LOOKUP_TABLE];
  requireRoute(Object.keys(tables).length === 1 && Array.isArray(reported));
  requireRoute(
    reported.length === addresses.length &&
      addresses.every(
        (address, index) =>
          address === reported[index] && !protectedAddresses.has(address),
      ),
  );
  for (const account of instruction.accounts ?? []) {
    if ("lookupTableAddress" in account) {
      requireRoute(addresses[account.addressIndex] === account.address);
    }
  }
}

function checkAliases(
  instruction: IInstruction,
  request: JupiterRequest,
  walletWsolAta: Address,
) {
  const { wallet, source, feePayer, retainedInstructions } = request;
  const reserved = new Set([feePayer, walletWsolAta, ROUTE_LOOKUP_TABLE]);
  const swapAccounts = new Set([
    instruction.programAddress,
    ...(instruction.accounts ?? []).map((meta) => meta.address),
  ]);
  requireRoute(
    wallet !== source && [...swapAccounts].every((key) => !reserved.has(key)),
  );
  requireRoute(
    (instruction.accounts ?? []).every(
      ({ address }, index) =>
        (address !== wallet || index === 1 || index === 5 || index === 24) &&
        (address !== source || index === 2),
    ),
  );
  for (const retained of retainedInstructions) {
    requireRoute(
      retained.accounts?.every((meta) => !("lookupTableAddress" in meta)) ??
        true,
    );
    const addresses = [
      retained.programAddress,
      ...(retained.accounts ?? []).map((meta) => meta.address),
    ];
    requireRoute(
      addresses.every(
        (key) =>
          !reserved.has(key) &&
          (!swapAccounts.has(key) ||
            key === wallet ||
            key === source ||
            SHARED_BUSINESS_ACCOUNTS.has(key)),
      ),
    );
  }
  return new Set([wallet, source, ...reserved]);
}

export function qualifyJupiterNativeSwap(
  raw: unknown,
  request: JupiterRequest,
  view: { walletWsolAta: Address; lookupAddresses: readonly Address[] },
) {
  const response = object(raw);
  requireRoute(
    response.transactionVersion === 0 &&
      Object.keys(response).every((key) => ROUTE_FIELDS.has(key)),
  );
  const swap = object(response.swapInstruction);
  const decoded = swapData(swap.data);
  requireRoute(decoded.rawAmount === request.rawAmount);
  checkQuote(response, decoded);
  const instruction = qualifiedInstruction(request, decoded.data);
  requireRoute(matchesInstruction(swap, instruction));
  const protectedAddresses = checkAliases(
    instruction,
    request,
    view.walletWsolAta,
  );
  checkLookupTable(
    response.addressesByLookupTableAddress,
    view.lookupAddresses,
    instruction,
    protectedAddresses,
  );
  checkUnusedInstructions(response, request.wallet, view.walletWsolAta);
  return {
    instruction,
    rawAmount: decoded.rawAmount,
    minimumOutput: decoded.minimumOutput,
    expectedOutput: decoded.expectedOutput,
  };
}
