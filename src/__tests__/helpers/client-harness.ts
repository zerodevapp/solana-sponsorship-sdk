// =========================================================================
// Shared test harness for the `client.passkey.*` test suites.
//
// Two pieces:
//
// 1. `installFetchHarness(...)` — a `globalThis.fetch` mock that handles the
//    JSON-RPC methods every passkey-flow test depends on
//    (`zd_getFeePayer`, `zd_sponsorSolanaTransaction`, `getLatestBlockhash`,
//    `getSlot`, `getSignatureStatuses`). Unknown methods return a
//    `-32601 Method not found` envelope.
//
// 2. `buildSwigKitMockFactory(...)` — a factory that returns the same
//    `@swig-wallet/kit` stub object across the test suites. bun's
//    `mock.module(...)` must still be called at top-of-file in each test
//    file (it runs at module load), but the body it passes through is the
//    shared factory; per-test state lives in the factory's closure and is
//    mutated via `setKnobs(...)`.
//
// Behaviour parity with the originals is the goal — nothing here should
// change runtime behaviour of the SDK; this just compresses the duplicated
// boilerplate.
// =========================================================================
import { mock } from "bun:test";
import {
  address,
  getAddressDecoder,
  type Address,
  type IInstruction,
} from "@solana/kit";

// ---------------------------------------------------------------------------
// Fetch harness
// ---------------------------------------------------------------------------

export type SignatureStatus =
  | { confirmationStatus: "processed" | "confirmed" | "finalized"; err: unknown }
  | null;

export type SponsoredCall = { method: string; params: unknown };

export type HarnessKnobs = {
  currentSlot?: number;
  feePayer?: Address | string;
  walletSignature?: string;
  sessionSignature?: string;
  blockhash?: string;
  /**
   * Status sequence consumed by successive `getSignatureStatuses` calls.
   * Once exhausted, the last value (or `null`) is returned for every
   * subsequent poll. Defaults to one `{confirmationStatus: 'confirmed', err:
   * null}` so tests don't have to think about confirmation by default.
   */
  statusQueue?: SignatureStatus[];
  /** Override sponsor response per-call (1-indexed). Return a `Response`. */
  onSponsorshipRequest?: (counter: number) => Response | null;
  /** Override sig-status response per-call (1-indexed). Return a `Response`. */
  onGetSignatureStatuses?: (counter: number) => Response | null;
  /** If supplied, the harness throws this error from `getSignatureStatuses`. */
  signatureStatusError?: Error;
  /** Force every sponsor call to return a JSON-RPC error envelope. */
  sponsorshipShouldFail?: boolean;
  sponsorshipFailureMessage?: string;
};

export type HarnessHandle = {
  calls: SponsoredCall[];
  countCalls(method: string): number;
  /** Mutate `currentSlot` in-flight (rarely needed; mostly for completeness). */
  advanceSlot(by: number): void;
  /** Restore the prior `globalThis.fetch`. Idempotent. */
  restore(): void;
};

export const DEFAULT_BLOCKHASH = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi";
export const DEFAULT_WALLET_SIGNATURE = "1".repeat(64);
export const DEFAULT_SESSION_SIGNATURE = "2".repeat(64);
export const DEFAULT_CURRENT_SLOT = 500;

function jsonRpcResult(id: unknown, result: unknown): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }));
}

function jsonRpcError(id: unknown, code: number, message: string): Response {
  return new Response(
    JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }),
  );
}

export function installFetchHarness(knobs: HarnessKnobs = {}): HarnessHandle {
  const originalFetch = globalThis.fetch;
  let currentSlot = knobs.currentSlot ?? DEFAULT_CURRENT_SLOT;
  const blockhash = knobs.blockhash ?? DEFAULT_BLOCKHASH;
  const walletSignature = knobs.walletSignature ?? DEFAULT_WALLET_SIGNATURE;
  const sessionSignature = knobs.sessionSignature ?? DEFAULT_SESSION_SIGNATURE;
  const feePayer = knobs.feePayer;
  if (!feePayer) {
    throw new Error("installFetchHarness: knobs.feePayer is required");
  }

  const calls: SponsoredCall[] = [];
  let sponsorCallCount = 0;
  let statusCallCount = 0;

  const fetchMock = mock(async (_url: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse((init?.body as string) || "{}");
    calls.push({ method: body.method, params: body.params });

    if (body.method === "zd_getFeePayer") {
      return jsonRpcResult(body.id, { feePayer });
    }
    if (body.method === "zd_sponsorSolanaTransaction") {
      sponsorCallCount++;
      const override = knobs.onSponsorshipRequest?.(sponsorCallCount);
      if (override) return override;
      if (knobs.sponsorshipShouldFail) {
        return jsonRpcError(
          body.id,
          -1,
          knobs.sponsorshipFailureMessage ?? "simulated sponsorship failure",
        );
      }
      // Default: 1st call = wallet sig, 2nd = session sig, subsequent = wallet sig.
      const signature =
        sponsorCallCount === 2 ? sessionSignature : walletSignature;
      return jsonRpcResult(body.id, {
        signature,
        feePayer,
        fee: 5000,
        message: "encodedWireTx",
      });
    }
    if (body.method === "getLatestBlockhash") {
      return jsonRpcResult(body.id, {
        context: { slot: currentSlot },
        value: { blockhash, lastValidBlockHeight: 100 },
      });
    }
    if (body.method === "getSlot") {
      return jsonRpcResult(body.id, currentSlot);
    }
    if (body.method === "getSignatureStatuses") {
      statusCallCount++;
      if (knobs.signatureStatusError) throw knobs.signatureStatusError;
      const override = knobs.onGetSignatureStatuses?.(statusCallCount);
      if (override) return override;
      const queue = knobs.statusQueue;
      const queuedIndex = queue
        ? Math.min(statusCallCount - 1, queue.length - 1)
        : -1;
      const queued: SignatureStatus =
        queue && queue.length > 0
          ? queue[queuedIndex]
          : { confirmationStatus: "confirmed", err: null };
      const value =
        queued === null
          ? [null]
          : [
              {
                confirmations: 1,
                slot: currentSlot,
                status: { Ok: null },
                ...queued,
              },
            ];
      return jsonRpcResult(body.id, { context: { slot: currentSlot }, value });
    }
    return jsonRpcError(body.id, -32601, `Method not found: ${body.method}`);
  });

  globalThis.fetch = fetchMock as typeof fetch;

  return {
    calls,
    countCalls(method) {
      return calls.filter((c) => c.method === method).length;
    },
    advanceSlot(by) {
      currentSlot += by;
    },
    restore() {
      globalThis.fetch = originalFetch;
    },
  };
}

// ---------------------------------------------------------------------------
// @swig-wallet/kit mock factory
// ---------------------------------------------------------------------------

const SWIG_PROGRAM = address("swigypWHEksbC64pWKwah1WTeh9JXwx8H1rJHLdbQMB");
const DEFAULT_DEPOSIT_ADDR = address(
  "SysvarRent111111111111111111111111111111111",
);

export type FakeRole = { id: number; isSessionBased: () => boolean };

export type SwigKitMockKnobs = {
  rolesByAuthority?: FakeRole[];
  /** Custom override for `findRolesByAuthorityAddress`. */
  findRolesByAuthorityAddress?: (publicKeyBytes: Uint8Array) => FakeRole[];
  /** Custom override for `findRoleBySessionKey`. */
  findRoleBySessionKey?: (sessionKey: Address) => FakeRole | null;
  /** Custom override for `findRolesByEd25519SignerPk`. */
  findRolesByEd25519SignerPk?: (signerKey: Address) => FakeRole[];
  /** When true, the next `getCreateSessionInstructions` call throws. */
  sessionCreationShouldFail?: boolean;
  /** When set, `getCreateSessionInstructions` throws this error if `walletConfirmed` is false. */
  sessionRequiresConfirmedWallet?: boolean;
  /** Mutable flag the test mock checks before calling the session builder. */
  walletConfirmed?: boolean;
  /** Hook to inspect/spy on `withCreateSwigInstruction` args. */
  onWithCreateSwigInstruction?: (args: unknown) => void;
  /** Hook to inspect `getCreateSessionInstructions` args (parent role, etc.). */
  onGetCreateSessionInstructions?: (args: unknown[]) => void;
  /** Override the resolved deposit address (defaults to a placeholder). */
  depositAddress?: Address;
};

export type SwigKitMockCounters = Readonly<{
  withCreateSwigInstructionCalls: number;
  addAuthorityCalls: number;
  getInstructionsCalls: number;
  getCreateSessionInstructionsCalls: number;
  findRolesByAuthorityAddressCalls: number;
  fetchSwigCalls: number;
}>;

export type SwigKitMockFactory = {
  /** Pass this into `mock.module("@swig-wallet/kit", factory.factory)`. */
  factory: () => Record<string, unknown>;
  setKnobs(knobs: SwigKitMockKnobs): void;
  reset(): void;
  /** Read-only counters, snapshot via spread when needed. */
  readonly counters: SwigKitMockCounters;
  /** Mutate `walletConfirmed` from outside (used by the wallet-confirmation test). */
  setWalletConfirmed(value: boolean): void;
};

const DEFAULT_ROLES: FakeRole[] = [
  { id: 0, isSessionBased: () => true },
  { id: 1, isSessionBased: () => false },
];

export function buildSwigKitMockFactory(
  initialKnobs: SwigKitMockKnobs = {},
): SwigKitMockFactory {
  // Single mutable state object — counters and knobs both live here so the
  // factory closure captures references that survive per-test resets.
  const state = {
    knobs: { ...initialKnobs } as SwigKitMockKnobs,
    counters: {
      withCreateSwigInstructionCalls: 0,
      addAuthorityCalls: 0,
      getInstructionsCalls: 0,
      getCreateSessionInstructionsCalls: 0,
      findRolesByAuthorityAddressCalls: 0,
      fetchSwigCalls: 0,
    },
  };

  const factory = (): Record<string, unknown> => {
    const stubBuilder = {
      addAuthority(_authorityInfo: unknown) {
        state.counters.addAuthorityCalls++;
        return stubBuilder;
      },
      getInstructions: async () => {
        state.counters.getInstructionsCalls++;
        return [
          {
            programAddress: SWIG_PROGRAM,
            accounts: [],
            data: new Uint8Array([
              0x42,
              state.counters.addAuthorityCalls + 1,
            ]),
          },
        ];
      },
    };

    return {
      get SWIG_PROGRAM_ADDRESS() {
        return SWIG_PROGRAM;
      },
      AddMultipleAuthoritiesInstructionBuilder: {
        withCreateSwigInstruction(args: unknown) {
          state.counters.withCreateSwigInstructionCalls++;
          state.knobs.onWithCreateSwigInstruction?.(args);
          return stubBuilder;
        },
      },
      findSwigPda: async (id: Uint8Array) => {
        const bytes = new Uint8Array(32);
        bytes.set(id.subarray(0, 32));
        return getAddressDecoder().decode(bytes);
      },
      fetchSwig: async () => {
        state.counters.fetchSwigCalls++;
        return {
          findRolesByAuthorityAddress: (publicKeyBytes: Uint8Array) => {
            state.counters.findRolesByAuthorityAddressCalls++;
            if (state.knobs.findRolesByAuthorityAddress) {
              return state.knobs.findRolesByAuthorityAddress(publicKeyBytes);
            }
            return state.knobs.rolesByAuthority ?? DEFAULT_ROLES;
          },
          findRoleBySessionKey: (sessionKey: Address) =>
            state.knobs.findRoleBySessionKey
              ? state.knobs.findRoleBySessionKey(sessionKey)
              : null,
          findRolesByEd25519SignerPk: (signerKey: Address) =>
            state.knobs.findRolesByEd25519SignerPk
              ? state.knobs.findRolesByEd25519SignerPk(signerKey)
              : [],
        };
      },
      getSwigWalletAddress: async () =>
        state.knobs.depositAddress ?? DEFAULT_DEPOSIT_ADDR,
      getCreateSessionInstructions: async (...args: unknown[]) => {
        state.counters.getCreateSessionInstructionsCalls++;
        state.knobs.onGetCreateSessionInstructions?.(args);
        if (
          state.knobs.sessionRequiresConfirmedWallet &&
          !state.knobs.walletConfirmed
        ) {
          throw new Error("session created before wallet confirmed");
        }
        if (state.knobs.sessionCreationShouldFail) {
          throw new Error("upstream simulated session failure");
        }
        const ix: IInstruction = {
          programAddress: SWIG_PROGRAM,
          accounts: [],
          data: new Uint8Array([0xcd]),
        };
        return [ix];
      },
      // Plain swig-program CPI with no extra signers — enough for tests
      // that drive `account.send` / `account.transferSol` past role
      // selection and into `sponsorAndSend` without exercising the real
      // sign-instruction shape.
      getSignInstructions: async () => [
        {
          programAddress: SWIG_PROGRAM,
          accounts: [],
          data: new Uint8Array([0xfe]),
        },
      ],
    };
  };

  return {
    factory,
    setKnobs(knobs) {
      state.knobs = { ...knobs };
    },
    reset() {
      state.knobs = {};
      state.counters.withCreateSwigInstructionCalls = 0;
      state.counters.addAuthorityCalls = 0;
      state.counters.getInstructionsCalls = 0;
      state.counters.getCreateSessionInstructionsCalls = 0;
      state.counters.findRolesByAuthorityAddressCalls = 0;
      state.counters.fetchSwigCalls = 0;
    },
    get counters() {
      return state.counters;
    },
    setWalletConfirmed(value) {
      state.knobs.walletConfirmed = value;
    },
  };
}

// Shared constants re-exported so test files don't redefine them.
export const HARNESS_SWIG_PROGRAM = SWIG_PROGRAM;
export const HARNESS_DEPOSIT_ADDRESS = DEFAULT_DEPOSIT_ADDR;
