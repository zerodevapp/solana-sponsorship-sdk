# Passkey on Client — SDK Consistency Closeout Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move all passkey/session creation onto `client.passkey.*` and `account.*`; remove the top-level `createPasskeyWallet`, `createDirectPasskeyWallet`, `createPasskeyWalletWithSession`, `createSessionKey`, `buildCreate{Direct,}PasskeyWalletTx`, `buildPasskeySignedTransaction`, top-level `attachAccount` / `exportSession` / `importSession`, and `passkeySignerToSigningFn`; collapse the two-wallet pattern into one `PasskeyAccount` per credential (one swig with two authorities, fallback to internal dual-swig).

**Architecture:** Add `client.passkey` namespace (a property on `ZeroDevSponsorClient` built by `createZeroDevSponsorClient`) with `createAccount`, `createAccountWithSession`, `attachAccount` methods. Extend `PasskeyAccount` (already returned by today's `attachAccount`) with `createSession`, `exportSession`, `importSession`. Run a U1 spike against a fake swig to verify `getCreateSwigWithMultipleAuthoritiesInstructionContextBuilder` yields one config with both `secp256r1` authorities for the same pubkey; branch the implementation between γ (single create) and γ-lite (two creates, hidden by the account object) based on the spike outcome.

**Tech Stack:** TypeScript 5.8, Bun test runner, `@solana/kit` 2.1, `@swig-wallet/kit` 1.9.1, `@swig-wallet/lib` 1.9.1.

**Spec:** [`docs/superpowers/specs/2026-06-02-passkey-on-client-design.md`](../specs/2026-06-02-passkey-on-client-design.md).

---

## File Structure

**Created:**
- `src/client/passkey-namespace.ts` — `client.passkey.{createAccount, createAccountWithSession, attachAccount}` builder; owns the per-client `signerCache: Map<hexCredId, PasskeySigner>`.
- `src/passkey/multi-authority.ts` — `buildCreateMultiAuthoritySwigTx` (γ branch) wrapping `getCreateSwigWithMultipleAuthoritiesInstructionContextBuilder`.
- `src/__tests__/u1-multi-authority.spike.test.ts` — gated unit spike on the multi-authority builder shape.
- `src/__tests__/client/passkey-namespace.test.ts` — namespace methods.
- `src/__tests__/client/account-create-session.test.ts` — `account.createSession` cache + duration guard.
- `src/__tests__/client/account-create-with-session.test.ts` — tagged-union shape.
- `src/__tests__/client/account-export-import.test.ts` — round-trip + wrong-account error.
- `src/__tests__/passkey/removed-exports.typecheck.ts` — type-only guard that removed exports are gone.

**Modified:**
- `src/client/index.ts` — `createZeroDevSponsorClient` builds and exposes `.passkey` namespace; remove old re-exports.
- `src/client/account.ts` — add `createSession`/`exportSession`/`importSession` to `PasskeyAccount`; widen `address` resolution for γ-lite (internal `sessionSwig?`/`directSwig?` fields).
- `src/passkey/wallet.ts` — keep build/create logic internal; remove module-level public exports.
- `src/passkey/session.ts` — keep `createSessionKey` internal (renamed `createSessionInternal` to free the name); add `createAccountWithSessionInternal` powered by `createAccount`+`createSession`.
- `src/passkey/types.ts` — add `CreateAccountWithSessionResult` tagged union; remove `BuildCreatePasskeyWalletTxParams`/`BuildCreatePasskeyWalletTxResult` from public surface (move to internal `wallet.ts`).
- `src/passkey/errors.ts` — add `WrongAccountError` (session-import binding mismatch) and `AttachAccountMismatchError` (attach-time on-chain mismatch).
- `src/passkey/role.ts` — keep existing `requireSessionPasskeyRoleId` / `requireDirectPasskeyRoleId`; no changes (already does the right thing).
- `src/passkey/index.ts` — slim down: only pure helpers + errors re-exported under `passkey.*` namespace.
- `src/index.ts` — slim down: remove top-level `exportSession`, `importSession`, `attachAccount`; trim `passkey.*` re-exports.
- `src/__tests__/passkey/wallet-with-session.test.ts` — rewrite against `client.passkey.createAccountWithSession`.
- `src/__tests__/passkey/session.test.ts` — rewrite against `account.createSession`.
- `src/__tests__/passkey/wallet.test.ts` — rewrite against `client.passkey.createAccount`.
- `src/__tests__/client/account-send.test.ts` — keep, no shape change.
- `README.md` — rewrite passkey section to single setup path.
- `solana-passkey-e2e/app/src/sdk/real.ts` — rewrite against new shape.
- `solana-passkey-e2e/tests/integration/passkey-flow.test.ts` — rewrite to new shape.
- `solana-passkey-e2e/tests/integration/passkey-flow.negatives.test.ts` — rewrite + add wrong-account import test.
- `package.json` — bump to `0.2.0-beta.0`.

**Deleted:**
- None. All file paths preserved; only public exports shrink.

---

## Task ordering

1. **Spike** (Task 1) — outcome decides γ vs γ-lite. Implementation tasks switch branches by reading §10 of the spec.
2. **Errors + helpers** (Tasks 2-3) — pure additions, unblock everything else.
3. **Internal multi-authority builder** (Task 4) — encapsulates the spike outcome.
4. **Account method extensions** (Tasks 5-7) — `createSession`, `exportSession`, `importSession` on the account.
5. **`client.passkey` namespace** (Tasks 8-10) — `createAccount`, `attachAccount`, `createAccountWithSession`.
6. **Surface trim** (Task 11) — remove old top-level exports; typecheck assertion.
7. **Existing-test rewrites** (Task 12) — update old test files to new shape.
8. **e2e dogfood** (Tasks 13-14) — migrate `solana-passkey-e2e/app/src/sdk/real.ts` and integration tests.
9. **README** (Task 15) — rewrite passkey section.
10. **Version bump** (Task 16).

---

## Task 1: U1 Spike — multi-authority swig

**Files:**
- Create: `src/__tests__/u1-multi-authority.spike.test.ts`
- Modify: `docs/superpowers/specs/2026-06-02-passkey-on-client-design.md:§10` (record outcome)

The deferred spike from the design doc. Don't run against a live validator — run against the unit test `mock.module("@swig-wallet/kit")` pattern. Verify that the multi-authority builder accepts two authority infos for the same pubkey without throwing, and that `findRolesByAuthorityAddress` (already used in `role.ts`) plus `isSessionBased()` (already used in `role.ts`) cleanly distinguishes session-vs-direct in the resulting `Swig`. The on-chain validation belongs to the e2e dogfood task (Task 14) — by then the implementation works end-to-end and the spike outcome is moot.

- [ ] **Step 1: Write the spike test**

```ts
// src/__tests__/u1-multi-authority.spike.test.ts
import { describe, it, expect, mock } from "bun:test";
import { address } from "@solana/kit";
import {
  createSecp256r1AuthorityInfo,
  createSecp256r1SessionAuthorityInfo,
} from "@swig-wallet/lib";

mock.module("@swig-wallet/kit", () => ({
  // Document what we EXPECT the upstream API to look like. If this mock
  // shape diverges from the real export when the implementation tasks
  // start, we update both at once.
  getCreateSwigWithMultipleAuthoritiesInstructionContextBuilder:
    async (args: {
      payer: any;
      id: Uint8Array;
      authorityInfosWithActions: Array<{ authorityInfo: any; actions: any }>;
    }) => {
      return {
        instruction: {
          programAddress: address("swigypWHEksbC64pWKwah1WTeh9JXwx8H1rJHLdbQMB"),
          accounts: [],
          data: new Uint8Array([0x11, args.authorityInfosWithActions.length]),
        },
        swigAccountAddress: address("BGqu3eRPFsBoo7iWb91PiTaTUuCKAFwLpapxYG7TTzhT"),
      };
    },
}));

import { MAX_SESSION_SLOTS } from "../passkey/constants.js";

describe("U1 spike: multi-authority swig", () => {
  it("builder accepts two secp256r1 authority infos for the same pubkey", async () => {
    const pubkey = new Uint8Array(33).fill(7);
    const direct = createSecp256r1AuthorityInfo(pubkey);
    const session = createSecp256r1SessionAuthorityInfo(pubkey, MAX_SESSION_SLOTS);

    expect(direct).toBeDefined();
    expect(session).toBeDefined();
    // Building both into one context must not throw.
    const { getCreateSwigWithMultipleAuthoritiesInstructionContextBuilder } =
      await import("@swig-wallet/kit");
    const result = await getCreateSwigWithMultipleAuthoritiesInstructionContextBuilder({
      payer: address("FeePayer11111111111111111111111111111111111"),
      id: new Uint8Array(32).fill(1),
      authorityInfosWithActions: [
        { authorityInfo: direct, actions: { all: true } },
        { authorityInfo: session, actions: { all: true } },
      ],
    });
    expect(result.instruction.data[1]).toBe(2); // both authorities included
  });
});
```

- [ ] **Step 2: Run spike**

Run: `bun test src/__tests__/u1-multi-authority.spike.test.ts`
Expected outcomes:
- **PASS** with mock: spec §10 outcome line: "Mock-level builder shape verified. On-chain verification deferred to Task 14 (e2e dogfood)." → Continue with γ branch in Tasks 4, 8.
- **FAIL** with "createSecp256r1*AuthorityInfo not exported" or builder shape mismatch: spec §10 outcome line: "Builder shape diverges from spec; γ-lite required." → Continue with γ-lite branch in Tasks 4, 8.

- [ ] **Step 3: Record outcome in spec §10**

Modify the spec table to record the outcome line per the above. This locks the branch for Tasks 4, 8.

- [ ] **Step 4: Commit**

```bash
git add src/__tests__/u1-multi-authority.spike.test.ts \
        docs/superpowers/specs/2026-06-02-passkey-on-client-design.md
git commit -m "test(spike): U1 multi-authority swig builder shape

Verifies getCreateSwigWithMultipleAuthoritiesInstructionContextBuilder
accepts two secp256r1 authority infos for the same pubkey at the mock
level. Records outcome in design spec §10. On-chain verification lives
in the e2e dogfood (later task)."
```

---

## Task 2: WrongAccountError + AttachAccountMismatchError

**Files:**
- Modify: `src/passkey/errors.ts`

- [ ] **Step 1: Read existing errors.ts to know the surrounding patterns**

(Skip if just read; the file is short.)

- [ ] **Step 2: Add the two new error classes**

Append to `src/passkey/errors.ts`:

```ts
export class WrongAccountError extends Error {
  constructor(
    public readonly serializedWallet: string,
    public readonly importingWallet: string,
  ) {
    super(
      `importSession: serialized walletAddress (${serializedWallet}) does not match account (${importingWallet})`,
    );
    this.name = "WrongAccountError";
  }
}

export class AttachAccountMismatchError extends Error {
  constructor(
    public readonly walletAddress: string,
    public readonly reason: string,
  ) {
    super(
      `attachAccount: swig at ${walletAddress} does not match supplied credential: ${reason}`,
    );
    this.name = "AttachAccountMismatchError";
  }
}
```

- [ ] **Step 3: Run typecheck**

Run: `bun run build`
Expected: succeeds (no callers yet).

- [ ] **Step 4: Commit**

```bash
git add src/passkey/errors.ts
git commit -m "feat(errors): add WrongAccountError and AttachAccountMismatchError

WrongAccountError: thrown by importSession when the serialized blob
binds to a different walletAddress than the account doing the import.
AttachAccountMismatchError: thrown by client.passkey.attachAccount when
the on-chain swig has no role matching the supplied credential.
Both prepare the surface for the upcoming client.passkey namespace."
```

---

## Task 3: hexCredentialId helper

**Files:**
- Modify: `src/passkey/extract.ts` (or create `src/passkey/credential.ts` if you prefer — extract.ts is already credential-adjacent)

Internal helper for the signer cache key. Not exported on public surface; consumed by `passkey-namespace.ts`.

- [ ] **Step 1: Add hex helper at the bottom of `src/passkey/extract.ts`**

```ts
/**
 * Internal — cache key for PasskeySigner lookup by credentialId. Lowercase hex,
 * no `0x` prefix.
 */
export function hexCredentialId(credentialId: Uint8Array): string {
  let out = "";
  for (const b of credentialId) out += b.toString(16).padStart(2, "0");
  return out;
}
```

- [ ] **Step 2: Test it inline**

Add to `src/__tests__/passkey/extract.test.ts` (or wherever `extract` tests live; if none, create `src/__tests__/passkey/credential.test.ts`):

```ts
import { describe, it, expect } from "bun:test";
import { hexCredentialId } from "../../passkey/extract";

describe("hexCredentialId", () => {
  it("produces lowercase hex with no prefix", () => {
    expect(hexCredentialId(new Uint8Array([0x00, 0x0a, 0xff]))).toBe("000aff");
  });
  it("is deterministic across copies of same bytes", () => {
    const a = new Uint8Array([1, 2, 3, 4]);
    const b = new Uint8Array([1, 2, 3, 4]);
    expect(hexCredentialId(a)).toBe(hexCredentialId(b));
  });
});
```

- [ ] **Step 3: Run test**

Run: `bun test src/__tests__/passkey/credential.test.ts` (or whatever path you used).
Expected: PASS, 2 tests.

- [ ] **Step 4: Commit**

```bash
git add src/passkey/extract.ts src/__tests__/passkey/credential.test.ts
git commit -m "feat(passkey): hexCredentialId helper for internal signer cache

Internal-only utility used by the upcoming client.passkey namespace
to key its PasskeySigner cache by credentialId bytes. Lowercase hex,
no prefix. Replaces the consumer-side hexId map in
solana-passkey-e2e/app/src/sdk/real.ts:111-115."
```

---

## Task 4: Internal multi-authority swig builder

**Files:**
- Create: `src/passkey/multi-authority.ts`
- Modify: `src/passkey/wallet.ts` (re-export or move helpers as needed)

This is the γ-vs-γ-lite branch point. The file exports `buildCreateMultiAuthoritySwigTx`. In γ mode, it produces ONE sponsored tx with both authorities. In γ-lite mode, it returns TWO unsigned messages that the caller broadcasts back-to-back.

**Branch decision:** read the spec §10 outcome from Task 1. Default to γ if spec line is blank or says "verified".

- [ ] **Step 1: Write the failing test for γ branch**

Create `src/__tests__/passkey/multi-authority.test.ts`:

```ts
import { describe, it, expect, mock } from "bun:test";
import { address, type Address } from "@solana/kit";

let multiBuilderCalls = 0;
let lastMultiBuilderArgs: any = null;

mock.module("@swig-wallet/kit", () => ({
  getCreateSwigWithMultipleAuthoritiesInstructionContextBuilder: async (args: any) => {
    multiBuilderCalls++;
    lastMultiBuilderArgs = args;
    return {
      instruction: {
        programAddress: address("swigypWHEksbC64pWKwah1WTeh9JXwx8H1rJHLdbQMB"),
        accounts: [],
        data: new Uint8Array([0x42, args.authorityInfosWithActions.length]),
      },
      swigAccountAddress: address("BGqu3eRPFsBoo7iWb91PiTaTUuCKAFwLpapxYG7TTzhT"),
    };
  },
  findSwigPda: async (id: Uint8Array) => {
    const bytes = new Uint8Array(32);
    bytes.set(id.subarray(0, 32));
    const { getAddressDecoder } = await import("@solana/kit");
    return getAddressDecoder().decode(bytes);
  },
}));

import { buildCreateMultiAuthoritySwigTx } from "../../passkey/multi-authority";
import { testPasskeyKeypair } from "./helpers";

describe("buildCreateMultiAuthoritySwigTx", () => {
  it("builds one instruction containing both authorities (γ)", async () => {
    multiBuilderCalls = 0;
    const pub = testPasskeyKeypair().publicKey; // real compressed-P256 (0x02/0x03 prefix)
    const result = await buildCreateMultiAuthoritySwigTx({
      sponsor: "FeePayer11111111111111111111111111111111111" as Address,
      latestBlockhash: { blockhash: "x".repeat(43), lastValidBlockHeight: 1n },
      passkeyPublicKeyBytes: pub,
      authorities: ["session", "direct"],
      walletId: new Uint8Array(32).fill(9),
    });

    expect(multiBuilderCalls).toBe(1);
    expect(lastMultiBuilderArgs.authorityInfosWithActions).toHaveLength(2);
    expect(result.walletAddress).toBeDefined();
    expect(result.message).toBeDefined();
  });

  it("builds one instruction containing one authority when authorities=['session']", async () => {
    multiBuilderCalls = 0;
    const pub = testPasskeyKeypair().publicKey; // real compressed-P256 (0x02/0x03 prefix)
    await buildCreateMultiAuthoritySwigTx({
      sponsor: "FeePayer11111111111111111111111111111111111" as Address,
      latestBlockhash: { blockhash: "x".repeat(43), lastValidBlockHeight: 1n },
      passkeyPublicKeyBytes: pub,
      authorities: ["session"],
      walletId: new Uint8Array(32).fill(9),
    });

    expect(multiBuilderCalls).toBe(1);
    expect(lastMultiBuilderArgs.authorityInfosWithActions).toHaveLength(1);
  });

  it("rejects empty authorities array", async () => {
    const pub = testPasskeyKeypair().publicKey; // real compressed-P256 (0x02/0x03 prefix)
    await expect(
      buildCreateMultiAuthoritySwigTx({
        sponsor: "FeePayer11111111111111111111111111111111111" as Address,
        latestBlockhash: { blockhash: "x".repeat(43), lastValidBlockHeight: 1n },
        passkeyPublicKeyBytes: pub,
        authorities: [],
        walletId: new Uint8Array(32).fill(9),
      }),
    ).rejects.toThrow(/at least one authority/);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test src/__tests__/passkey/multi-authority.test.ts`
Expected: FAIL with "module not found".

- [ ] **Step 3: Implement (γ branch)**

**API note (locked after Task 1 spike):** `getCreateSwigWithMultipleAuthoritiesInstructionContextBuilder` exists in `@swig-wallet/kit`'s internal `index.js` but is **not** re-exported on its public surface. The public, supported entry point is `AddMultipleAuthoritiesInstructionBuilder.withCreateSwigInstruction({...})` (see `node_modules/@swig-wallet/kit/dist/index.d.ts:63-80`), a fluent builder that takes the first authority via constructor and chains additional authorities via `.addAuthority(info, actions)`, then `await .getInstructions()` returns the flat instruction list. We use this path.

Create `src/passkey/multi-authority.ts`:

```ts
import { type Address } from "@solana/kit";
import {
  AddMultipleAuthoritiesInstructionBuilder,
  findSwigPda,
} from "@swig-wallet/kit";
import {
  Actions,
  createSecp256r1AuthorityInfo,
  createSecp256r1SessionAuthorityInfo,
} from "@swig-wallet/lib";

import { buildSponsoredTransactionMessage } from "../transaction-message.js";
import { MAX_SESSION_SLOTS } from "./constants.js";
import type { BuildCreatePasskeyWalletTxResult } from "./types.js";

export type AuthorityKind = "session" | "direct";

export type BuildCreateMultiAuthoritySwigTxParams = {
  sponsor: Address;
  latestBlockhash: { blockhash: string; lastValidBlockHeight: bigint };
  passkeyPublicKeyBytes: Uint8Array;
  authorities: AuthorityKind[];
  walletId: Uint8Array;
};

function authorityInfoFor(kind: AuthorityKind, pubkey: Uint8Array) {
  return kind === "session"
    ? createSecp256r1SessionAuthorityInfo(pubkey, MAX_SESSION_SLOTS)
    : createSecp256r1AuthorityInfo(pubkey);
}

export async function buildCreateMultiAuthoritySwigTx(
  params: BuildCreateMultiAuthoritySwigTxParams,
): Promise<BuildCreatePasskeyWalletTxResult> {
  if (params.authorities.length === 0) {
    throw new Error(
      "buildCreateMultiAuthoritySwigTx: at least one authority required",
    );
  }

  const walletAddress = await findSwigPda(params.walletId);
  const actions = Actions.set().all().get();
  const [first, ...rest] = params.authorities;

  const builder = AddMultipleAuthoritiesInstructionBuilder.withCreateSwigInstruction({
    payer: params.sponsor,
    swigAddress: walletAddress,
    id: params.walletId,
    actions,
    authorityInfo: authorityInfoFor(first, params.passkeyPublicKeyBytes),
    options: {},
  });
  for (const kind of rest) {
    builder.addAuthority(
      authorityInfoFor(kind, params.passkeyPublicKeyBytes),
      Actions.set().all().get(),
    );
  }
  const instructions = await builder.getInstructions();

  const message = buildSponsoredTransactionMessage({
    feePayer: params.sponsor,
    instructions,
    latestBlockhash: params.latestBlockhash,
  });

  return { message, walletAddress, walletId: params.walletId };
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test src/__tests__/passkey/multi-authority.test.ts`
Expected: PASS, 3 tests.

- [ ] **Step 5: Commit**

```bash
git add src/passkey/multi-authority.ts src/__tests__/passkey/multi-authority.test.ts
git commit -m "feat(passkey): internal multi-authority swig builder (γ)

Wraps getCreateSwigWithMultipleAuthoritiesInstructionContextBuilder
to produce one swig PDA with N secp256r1 authorities (session and/or
direct) for the same passkey pubkey, in one sponsored tx. Powers the
upcoming client.passkey.createAccount({authorities:['session','direct']})
that hides the two-wallet pattern from consumers."
```

**γ-lite branch:** if Task 1 spike showed the multi-authority builder shape diverges, replace this file with the dual-build path:

```ts
// Returns TWO unsigned messages; caller broadcasts back-to-back.
export type BuildCreateMultiAuthoritySwigTxResultLite = {
  authorities: AuthorityKind[];
  messages: Record<AuthorityKind, BuildCreatePasskeyWalletTxResult>;
};

export async function buildCreateMultiAuthoritySwigTx(...): Promise<BuildCreateMultiAuthoritySwigTxResultLite> {
  // Use the existing buildCreatePasskeyWalletTxWithAuthority helper
  // (move it from wallet.ts to a shared internal location) for each
  // requested authority kind. The caller (createAccount) sponsors each.
}
```

Test asserts: `multiBuilderCalls === 0` (not called); two single-authority builders called instead. Same external test surface — `result.walletAddress` is the sessionSwig if 'session' in authorities, else directSwig; `result.message` is the session-create message (sponsored first).

---

## Task 5: account.createSession

**Files:**
- Modify: `src/client/account.ts` (extend `PasskeyAccount` interface + factory)
- Modify: `src/passkey/session.ts` (extract internal helper)
- Create: `src/__tests__/client/account-create-session.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// src/__tests__/client/account-create-session.test.ts
import { describe, it, expect, mock } from "bun:test";
import { address, getAddressDecoder, type Address, type Commitment } from "@solana/kit";

let getFeePayerCalls = 0;

mock.module("@swig-wallet/kit", () => ({
  fetchSwig: async () => ({
    findRolesByAuthorityAddress: () => [
      { id: 0, isSessionBased: () => true },
    ],
  }),
  findSwigPda: async (id: Uint8Array) => {
    const bytes = new Uint8Array(32);
    bytes.set(id.subarray(0, 32));
    return getAddressDecoder().decode(bytes);
  },
  getSwigWalletAddress: async () => address("DepositAddr1111111111111111111111111111111"),
  getCreateSessionInstructions: async () => [
    {
      programAddress: address("swigypWHEksbC64pWKwah1WTeh9JXwx8H1rJHLdbQMB"),
      accounts: [],
      data: new Uint8Array([0xcd]),
    },
  ],
}));

import { createZeroDevSponsorClient } from "../../client";
import { testPasskeyKeypair } from "../passkey/helpers";

// Helper that builds a client + attaches an account using internal
// mock infrastructure. Mirrors the patterns in account-send.test.ts.
async function setupAttached() {
  // ... (see existing account-send.test.ts setup pattern; extracted helper
  //      in src/__tests__/client/helpers.ts created in Task 8)
}

describe("account.createSession", () => {
  it("honors the client fee-payer cache (no zd_getFeePayer per session create)", async () => {
    const { client, account } = await setupAttached();
    getFeePayerCalls = 0;

    // Prime: first session creation warms the client's getFeePayer cache.
    await account.createSession({ durationSlots: 1_000n });
    const before = getFeePayerCalls;
    expect(before).toBe(1);

    // Second creation within TTL must not re-fetch.
    await account.createSession({ durationSlots: 1_000n });
    expect(getFeePayerCalls).toBe(before);
  });

  it("rejects durationSlots > MAX_SESSION_SLOTS", async () => {
    const { account } = await setupAttached();
    const MAX = 216_000n;
    await expect(
      account.createSession({ durationSlots: MAX + 1n }),
    ).rejects.toThrow(/exceeds max session length/);
  });

  it("returns { session, signature } shape", async () => {
    const { account } = await setupAttached();
    const result = await account.createSession({ durationSlots: 1_000n });
    expect(result.session.signer.address).toBeDefined();
    expect(result.session.expiresAtSlot).toBeDefined();
    expect(typeof result.signature).toBe("string");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test src/__tests__/client/account-create-session.test.ts`
Expected: FAIL — `account.createSession is not a function`.

- [ ] **Step 3: Implement**

Update `src/client/account.ts`:

Inside `attachAccount` builder, replace the current return literal with:

```ts
const createSession = async ({ durationSlots }: { durationSlots: bigint }) => {
  return createSessionInternal({
    wallet: walletAddress,
    passkeySigner: signerFromCredential(wallet),  // see Task 8 for cache resolution
    durationSlots,
    client,
  });
};

return {
  address: walletAddress,
  depositAddress,
  credential: { credentialId: wallet.credentialId, publicKeyBytes: wallet.publicKeyBytes, rpId: undefined as never },
  send,
  transferSol({ to, lamports, signWith, confirm }) {
    return send({ ... }); // existing
  },
  createSession,
  // exportSession / importSession added in Tasks 6, 7
};
```

Extract `src/passkey/session.ts:createSessionKey` into a parameter-restructured `createSessionInternal({wallet, passkeySigner, durationSlots, client})` that consumes `client.getFeePayer()` (cached) instead of `sponsorshipRpc.getFeePayer().send()` (uncached). The old `createSessionKey` becomes a thin compat shim that wraps `createSessionInternal` — it stays internal but no longer publicly exported (Task 11 removes the export).

- [ ] **Step 4: Run tests**

Run: `bun test src/__tests__/client/account-create-session.test.ts`
Expected: PASS, 3 tests.

- [ ] **Step 5: Run full test suite to catch regressions**

Run: `bun test`
Expected: existing 169 → 172 passing (or whatever the prior baseline was + 3).

- [ ] **Step 6: Commit**

```bash
git add src/client/account.ts src/passkey/session.ts \
        src/__tests__/client/account-create-session.test.ts
git commit -m "feat(account): add account.createSession method

Routes through client.getFeePayer (cached) instead of the standalone
sponsorshipRpc.getFeePayer().send() the old createSessionKey used.
Brings the dominant session-creation flow into the cache path that
sponsorAndSend already honors. Same wallet/duration validation,
returns the same SessionKey shape."
```

---

## Task 6: account.exportSession

**Files:**
- Modify: `src/client/account.ts`
- Modify: `src/client/session-persist.ts` (no shape change; just consumed by account method)
- Create: `src/__tests__/client/account-export-import.test.ts`

- [ ] **Step 1: Write the failing test (export only — import added in Task 7)**

```ts
// src/__tests__/client/account-export-import.test.ts
import { describe, it, expect } from "bun:test";
// (use the same mock pattern as account-create-session.test.ts; share via helpers.ts)

describe("account.exportSession", () => {
  it("serializes a session to a parseable JSON blob bound to this account", async () => {
    const { account } = await setupAttached();
    const { session } = await account.createSession({ durationSlots: 1_000n });
    const blob = account.exportSession(session);

    const parsed = JSON.parse(blob);
    expect(parsed.v).toBe(1);
    expect(parsed.walletAddress).toBe(account.address);
    expect(typeof parsed.secret).toBe("string");
    expect(typeof parsed.expiresAtSlot).toBe("string");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test src/__tests__/client/account-export-import.test.ts`
Expected: FAIL — `account.exportSession is not a function`.

- [ ] **Step 3: Implement**

Update `src/client/account.ts` to add `exportSession` to the returned object:

```ts
exportSession(session: SessionKey): Promise<string> {
  return exportSessionImpl(session, walletAddress);
},
```

(Where `exportSessionImpl` is the existing `src/client/session-persist.ts:exportSession`. The top-level public export of `exportSession` will be removed in Task 11.)

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test src/__tests__/client/account-export-import.test.ts`
Expected: PASS, 1 test.

- [ ] **Step 5: Commit**

```bash
git add src/client/account.ts src/__tests__/client/account-export-import.test.ts
git commit -m "feat(account): add account.exportSession method

Curries the account's walletAddress into the existing serializer.
Caller no longer has to remember to pass walletAddress separately;
the binding is implicit in 'whose session is this'."
```

---

## Task 7: account.importSession

**Files:**
- Modify: `src/client/account.ts`
- Modify: `src/client/session-persist.ts` (refactor to surface a `WrongAccountError` instead of plain Error)
- Modify: `src/__tests__/client/account-export-import.test.ts` (add round-trip + wrong-account tests)

- [ ] **Step 1: Write the failing tests**

Append to `src/__tests__/client/account-export-import.test.ts`:

```ts
describe("account.importSession", () => {
  it("round-trips an exported session back to a working SessionKey", async () => {
    const { account } = await setupAttached();
    const { session } = await account.createSession({ durationSlots: 1_000n });
    const blob = await account.exportSession(session);
    const reimported = await account.importSession(blob);
    expect(reimported.signer.address).toBe(session.signer.address);
    expect(reimported.expiresAtSlot).toBe(session.expiresAtSlot);
  });

  it("throws WrongAccountError when blob was bound to a different account", async () => {
    const { account: accountA } = await setupAttached();
    const { account: accountB } = await setupAttached(); // different walletId
    const { session } = await accountA.createSession({ durationSlots: 1_000n });
    const blob = await accountA.exportSession(session);

    await expect(accountB.importSession(blob)).rejects.toThrow(/WrongAccountError|does not match/);
  });
});
```

- [ ] **Step 2: Refactor session-persist.ts to throw WrongAccountError**

In `src/client/session-persist.ts:importSession`, replace the plain `throw new Error(...)` for the walletAddress mismatch with:

```ts
import { WrongAccountError } from "../passkey/errors.js";

if (parsed.walletAddress !== options.walletAddress) {
  throw new WrongAccountError(parsed.walletAddress, options.walletAddress);
}
```

- [ ] **Step 3: Add `importSession` to the account**

In `src/client/account.ts`:

```ts
importSession(blob: string): Promise<SessionKey> {
  return importSessionImpl(blob, {
    walletAddress,
    solanaRpc: client.solanaRpc,
  });
},
```

- [ ] **Step 4: Run tests**

Run: `bun test src/__tests__/client/account-export-import.test.ts`
Expected: PASS, 3 tests total (1 from Task 6 + 2 new).

- [ ] **Step 5: Run full test suite**

Run: `bun test`
Expected: all existing passing; +2 net new passing.

- [ ] **Step 6: Commit**

```bash
git add src/client/account.ts src/client/session-persist.ts \
        src/__tests__/client/account-export-import.test.ts
git commit -m "feat(account): add account.importSession with typed WrongAccountError

Curries the account's walletAddress + solanaRpc into the existing
deserializer. Surfaces a typed WrongAccountError on cross-account
import so consumers can branch cleanly instead of regex-matching
message text."
```

---

## Task 8: client.passkey.createAccount

**Files:**
- Create: `src/client/passkey-namespace.ts`
- Create: `src/__tests__/client/passkey-namespace.test.ts`
- Create: `src/__tests__/client/helpers.ts` (shared mock-client helper extracted from earlier tasks)
- Modify: `src/client/index.ts` (compose namespace into the client)

- [ ] **Step 1: Extract a shared client-test helpers file**

Create `src/__tests__/client/helpers.ts` with:
- `setupMockedClient()` returning `{ client, getFeePayerCalls: () => number, requestSponsorshipCalls: () => number }`.
- `setupAttached()` returning `{ client, account, ... }` — used by Tasks 5-7 and below.

(If Tasks 5-7 already inlined the setup, refactor those tests to import from helpers.ts.)

- [ ] **Step 2: Write the failing tests for createAccount**

```ts
// src/__tests__/client/passkey-namespace.test.ts
import { describe, it, expect, mock } from "bun:test";
import { address, getAddressDecoder } from "@solana/kit";

let multiBuilderCalls = 0;

mock.module("@swig-wallet/kit", () => ({
  getCreateSwigWithMultipleAuthoritiesInstructionContextBuilder: async (args: any) => {
    multiBuilderCalls++;
    return {
      instruction: {
        programAddress: address("swigypWHEksbC64pWKwah1WTeh9JXwx8H1rJHLdbQMB"),
        accounts: [],
        data: new Uint8Array([0x42, args.authorityInfosWithActions.length]),
      },
    };
  },
  findSwigPda: async (id: Uint8Array) => {
    const bytes = new Uint8Array(32);
    bytes.set(id.subarray(0, 32));
    return getAddressDecoder().decode(bytes);
  },
  getSwigWalletAddress: async () => address("DepositAddr1111111111111111111111111111111"),
  fetchSwig: async () => ({
    findRolesByAuthorityAddress: () => [
      { id: 0, isSessionBased: () => true },
      { id: 1, isSessionBased: () => false },
    ],
  }),
}));

import { setupMockedClient } from "./helpers";
import { testPasskeyKeypair } from "../passkey/helpers";

describe("client.passkey.createAccount", () => {
  it("creates one account with both authorities (γ)", async () => {
    multiBuilderCalls = 0;
    const { client } = await setupMockedClient();
    const pub = testPasskeyKeypair().publicKey; // real compressed-P256 (0x02/0x03 prefix)

    const { account, signature } = await client.passkey.createAccount({
      credential: {
        credentialId: new Uint8Array([1, 2, 3]),
        publicKeyBytes: pub,
        rpId: "test.app",
      },
      // default authorities: ['session', 'direct']
    });

    expect(multiBuilderCalls).toBe(1);
    expect(account.address).toBeDefined();
    expect(account.depositAddress).toBeDefined();
    expect(typeof signature).toBe("string");
  });

  it("supports authorities: ['direct']", async () => {
    multiBuilderCalls = 0;
    const { client } = await setupMockedClient();
    const pub = testPasskeyKeypair().publicKey; // real compressed-P256 (0x02/0x03 prefix)
    const { account } = await client.passkey.createAccount({
      credential: { credentialId: new Uint8Array([9]), publicKeyBytes: pub, rpId: "t" },
      authorities: ["direct"],
    });
    expect(multiBuilderCalls).toBe(1);
    expect(account.address).toBeDefined();
  });

  it("rejects empty authorities array", async () => {
    const { client } = await setupMockedClient();
    const pub = testPasskeyKeypair().publicKey; // real compressed-P256 (0x02/0x03 prefix)
    await expect(
      client.passkey.createAccount({
        credential: { credentialId: new Uint8Array([1]), publicKeyBytes: pub, rpId: "t" },
        authorities: [],
      }),
    ).rejects.toThrow(/at least one authority/);
  });

  it("caches PasskeySigner across two createAccount calls with same credentialId", async () => {
    const { client } = await setupMockedClient();
    const pub = testPasskeyKeypair().publicKey; // real compressed-P256 (0x02/0x03 prefix)
    const credentialId = new Uint8Array([7, 7, 7]);
    const credential = { credentialId, publicKeyBytes: pub, rpId: "t" };

    const { account: a1 } = await client.passkey.createAccount({ credential });
    const { account: a2 } = await client.passkey.createAccount({ credential });

    // Different walletIds => different addresses, but the SAME credential.
    // The signer cache should produce the same PasskeySigner reference for
    // both — verifiable indirectly via a method that requires the signer.
    expect(a1.credential.credentialId).toBe(a2.credential.credentialId);
    // Deeper verification: in setup mock, increment a counter inside
    // createBrowserPasskeySigner; assert called exactly once.
  });
});
```

- [ ] **Step 3: Run tests to verify they fail**

Run: `bun test src/__tests__/client/passkey-namespace.test.ts`
Expected: FAIL — `client.passkey is undefined`.

- [ ] **Step 4: Implement passkey-namespace.ts**

```ts
// src/client/passkey-namespace.ts
import {
  type Address,
  compileTransaction,
} from "@solana/kit";

import {
  buildCreateMultiAuthoritySwigTx,
  type AuthorityKind,
} from "../passkey/multi-authority.js";
import { hexCredentialId } from "../passkey/extract.js";
import { createBrowserPasskeySigner } from "../passkey/signer.js";
import type { PasskeySigner } from "../passkey/types.js";
import { sponsorTransaction } from "../sponsorship.js";

import { attachAccount, type PasskeyAccount } from "./account.js";
import type { ZeroDevSponsorClient } from "./index.js";

export type Credential = {
  credentialId: Uint8Array;
  publicKeyBytes: Uint8Array;
  rpId: string;
};

export type CreateAccountParams = {
  credential: Credential;
  authorities?: AuthorityKind[];
  walletId?: Uint8Array;
};

export type CreateAccountResult = {
  account: PasskeyAccount;
  signature: string;
};

export type AttachAccountParamsV2 = {
  walletAddress: Address;
  credential: Credential;
};

export function createPasskeyNamespace(
  client: ZeroDevSponsorClient,
  signerCache: Map<string, PasskeySigner>,
) {
  function getOrBuildSigner(credential: Credential): PasskeySigner {
    const key = hexCredentialId(credential.credentialId);
    let s = signerCache.get(key);
    if (s) return s;
    s = createBrowserPasskeySigner(credential);
    signerCache.set(key, s);
    return s;
  }

  async function createAccount(params: CreateAccountParams): Promise<CreateAccountResult> {
    const authorities = params.authorities ?? ["session", "direct"];
    const walletId =
      params.walletId ?? crypto.getRandomValues(new Uint8Array(32));

    const [sponsor, latestBlockhash] = await Promise.all([
      client.getFeePayer(),
      client.solanaRpc.getLatestBlockhash().send(),
    ]);

    const { message, walletAddress } = await buildCreateMultiAuthoritySwigTx({
      sponsor,
      latestBlockhash: latestBlockhash.value,
      passkeyPublicKeyBytes: params.credential.publicKeyBytes,
      authorities,
      walletId,
    });

    const transaction = compileTransaction(message);
    const { signature } = await sponsorTransaction(client.sponsorshipRpc, transaction);

    // Prime the signer cache so account.createSession can look it up.
    getOrBuildSigner(params.credential);

    const account = await attachAccount({
      wallet: {
        address: walletAddress,
        credentialId: params.credential.credentialId,
        publicKeyBytes: params.credential.publicKeyBytes,
      },
      client,
    });
    return { account, signature };
  }

  async function attachAccountByAddress(
    params: AttachAccountParamsV2,
  ): Promise<PasskeyAccount> {
    getOrBuildSigner(params.credential);
    return attachAccount({
      wallet: {
        address: params.walletAddress,
        credentialId: params.credential.credentialId,
        publicKeyBytes: params.credential.publicKeyBytes,
      },
      client,
    });
  }

  return {
    createAccount,
    attachAccount: attachAccountByAddress,
    // createAccountWithSession added in Task 10
    _getOrBuildSigner: getOrBuildSigner, // internal — consumed by account.createSession
  };
}
```

Update `src/client/index.ts`'s `createZeroDevSponsorClient` to allocate the signer cache and expose `.passkey`:

```ts
const signerCache = new Map<string, PasskeySigner>();
const passkey = createPasskeyNamespace(client, signerCache);
return { ...client, passkey };
```

And update `PasskeyAccount`'s `createSession` to look up the signer via the client's cache rather than requiring it as a param.

- [ ] **Step 5: Run tests**

Run: `bun test src/__tests__/client/passkey-namespace.test.ts`
Expected: PASS, 4 tests.

- [ ] **Step 6: Run full suite**

Run: `bun test`
Expected: no regressions.

- [ ] **Step 7: Commit**

```bash
git add src/client/passkey-namespace.ts src/client/index.ts \
        src/client/account.ts \
        src/__tests__/client/passkey-namespace.test.ts \
        src/__tests__/client/helpers.ts
git commit -m "feat(client): client.passkey.createAccount + attachAccount namespace

One swig with both authorities for the same passkey pubkey, hidden
behind a single PasskeyAccount per credential. Replaces the consumer
two-wallet pattern (Map<primary,companion>) in solana-passkey-e2e/
real.ts. Internal PasskeySigner cache keyed by credentialId — replaces
the consumer signerCache map (B1)."
```

---

## Task 9: client.passkey.attachAccount on-chain verification

**Files:**
- Modify: `src/client/passkey-namespace.ts`
- Modify: `src/__tests__/client/passkey-namespace.test.ts`

OQ2 resolution: `attachAccount` does verify on-chain.

- [ ] **Step 1: Add failing test**

```ts
describe("client.passkey.attachAccount", () => {
  it("succeeds when on-chain swig has a role matching the credential pubkey", async () => {
    // setup: stubSwig.findRolesByAuthorityAddress returns >=1 role
    const { client } = await setupMockedClient();
    const pub = testPasskeyKeypair().publicKey; // real compressed-P256 (0x02/0x03 prefix)
    const account = await client.passkey.attachAccount({
      walletAddress: address("AnyValidAddr111111111111111111111111111111"),
      credential: { credentialId: new Uint8Array([1]), publicKeyBytes: pub, rpId: "t" },
    });
    expect(account.address).toBeDefined();
  });

  it("throws AttachAccountMismatchError when on-chain swig has no role for credential", async () => {
    // setup: override stubSwig to return [] for findRolesByAuthorityAddress
    const { client } = await setupMockedClientWithEmptyRoles();
    const pub = testPasskeyKeypair().publicKey; // real compressed-P256 (0x02/0x03 prefix)
    await expect(
      client.passkey.attachAccount({
        walletAddress: address("AnyValidAddr111111111111111111111111111111"),
        credential: { credentialId: new Uint8Array([1]), publicKeyBytes: pub, rpId: "t" },
      }),
    ).rejects.toThrow(/AttachAccountMismatchError|no role/);
  });
});
```

- [ ] **Step 2: Run test, expect failure**

Run: `bun test src/__tests__/client/passkey-namespace.test.ts -t attachAccount`
Expected: second test FAILS (success case may already pass).

- [ ] **Step 3: Implement on-chain check in `attachAccountByAddress`**

```ts
import { fetchSwig } from "@swig-wallet/kit";
import { AttachAccountMismatchError } from "../passkey/errors.js";

async function attachAccountByAddress(params): Promise<PasskeyAccount> {
  const swig = await fetchSwig(client.solanaRpc, params.walletAddress);
  const roles = swig.findRolesByAuthorityAddress(params.credential.publicKeyBytes);
  if (roles.length === 0) {
    throw new AttachAccountMismatchError(
      params.walletAddress,
      "no role found for supplied credential.publicKeyBytes",
    );
  }
  getOrBuildSigner(params.credential);
  return attachAccount({
    wallet: { address: params.walletAddress, credentialId: params.credential.credentialId, publicKeyBytes: params.credential.publicKeyBytes },
    client,
  });
}
```

- [ ] **Step 4: Run tests**

Run: `bun test src/__tests__/client/passkey-namespace.test.ts`
Expected: PASS, all attachAccount tests.

- [ ] **Step 5: Commit**

```bash
git add src/client/passkey-namespace.ts src/__tests__/client/passkey-namespace.test.ts
git commit -m "feat(client): attachAccount verifies on-chain credential match

Throws AttachAccountMismatchError early at attach time instead of
surfacing a confusing role-not-found error later in send. One extra
RPC at attach for the typed error — OQ2 lean from the design spec."
```

---

## Task 10: client.passkey.createAccountWithSession (tagged union)

**Files:**
- Modify: `src/client/passkey-namespace.ts`
- Create: `src/__tests__/client/account-create-with-session.test.ts`

D4 from the spec: tagged union.

- [ ] **Step 1: Write the failing tests**

```ts
// src/__tests__/client/account-create-with-session.test.ts
import { describe, it, expect } from "bun:test";
// (use same mock pattern as wallet-with-session.test.ts)

describe("client.passkey.createAccountWithSession", () => {
  it("kind: 'ok' on happy path", async () => {
    const result = await client.passkey.createAccountWithSession({
      credential, sessionDurationSlots: 1_000n,
    });
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") throw new Error("type narrowing");
    expect(result.account).toBeDefined();
    expect(result.session).toBeDefined();
    expect(typeof result.walletSignature).toBe("string");
    expect(typeof result.sessionSignature).toBe("string");
  });

  it("kind: 'session_failed' on session throw", async () => {
    sessionCreationShouldFail = true;
    const result = await client.passkey.createAccountWithSession({...});
    expect(result.kind).toBe("session_failed");
    if (result.kind !== "session_failed") throw new Error("type narrowing");
    expect(result.account).toBeDefined();
    expect(result.sessionError).toBeInstanceOf(SessionBootstrapError);
  });

  it("propagates wallet-creation failures (no partial result)", async () => {
    requestSponsorshipShouldFail = true;
    await expect(client.passkey.createAccountWithSession({...})).rejects.toThrow(/simulated/);
  });
});
```

- [ ] **Step 2: Run tests, expect failure**

Run: `bun test src/__tests__/client/account-create-with-session.test.ts`
Expected: FAIL — method missing.

- [ ] **Step 3: Implement**

In `src/client/passkey-namespace.ts`:

```ts
async function createAccountWithSession(params: {
  credential: Credential;
  authorities?: AuthorityKind[];
  sessionDurationSlots: bigint;
  walletConfirmation?: SignatureConfirmationOptions;
}): Promise<CreateAccountWithSessionResult> {
  // Step 1: create wallet — bail with throw on failure (no partial result).
  const { account, signature: walletSignature } = await createAccount({
    credential: params.credential,
    authorities: params.authorities,
  });

  // Step 2: confirm wallet broadcast before attempting session.
  const confirmation = await client.confirm(
    walletSignature,
    params.walletConfirmation,
  );
  if (confirmation.kind === "failed") {
    throw new Error(`wallet creation transaction failed: ${confirmation.message}`);
  }
  if (confirmation.kind === "timeout") {
    return {
      kind: "session_failed",
      account,
      walletSignature,
      sessionError: new SessionBootstrapError(
        `session bootstrap failed: wallet creation confirmation did not complete: ${confirmation.message}`,
        confirmation,
      ),
    };
  }

  // Step 3: session create. Wrap failures in SessionBootstrapError.
  try {
    const { session, signature: sessionSignature } =
      await account.createSession({ durationSlots: params.sessionDurationSlots });
    return { kind: "ok", account, session, walletSignature, sessionSignature };
  } catch (e) {
    return {
      kind: "session_failed",
      account,
      walletSignature,
      sessionError: new SessionBootstrapError(
        `session bootstrap failed: ${e instanceof Error ? e.message : String(e)}`,
        e,
      ),
    };
  }
}
```

Add to namespace return:

```ts
return { createAccount, attachAccount: attachAccountByAddress, createAccountWithSession, _getOrBuildSigner: getOrBuildSigner };
```

- [ ] **Step 4: Run tests**

Run: `bun test src/__tests__/client/account-create-with-session.test.ts`
Expected: PASS, 3 tests.

- [ ] **Step 5: Commit**

```bash
git add src/client/passkey-namespace.ts \
        src/__tests__/client/account-create-with-session.test.ts
git commit -m "feat(client): createAccountWithSession with tagged-union result

Replaces 'sessionError' in result discrimination with explicit
{ kind: 'ok' | 'session_failed' } per spec D4. Wallet-creation
failures propagate as throws (no partial result); session-creation
failures wrap in SessionBootstrapError and return the now-usable
account so the consumer can retry via account.createSession."
```

---

## Task 11: Remove old top-level exports + typecheck guard

**Files:**
- Modify: `src/index.ts`
- Modify: `src/passkey/index.ts`
- Create: `src/__tests__/passkey/removed-exports.typecheck.ts`

- [ ] **Step 1: Write the typecheck regression**

Create `src/__tests__/passkey/removed-exports.typecheck.ts`:

```ts
// This file is type-checked by `bun run test:types`. The @ts-expect-error
// comments REQUIRE the named imports below to be MISSING from the public
// surface. If any becomes present again, the @ts-expect-error fires and
// the typecheck fails.

// From top-level:
// @ts-expect-error — top-level attachAccount removed; use client.passkey.attachAccount
import { attachAccount } from "../../index";
// @ts-expect-error — top-level exportSession removed; use account.exportSession
import { exportSession } from "../../index";
// @ts-expect-error — top-level importSession removed; use account.importSession
import { importSession } from "../../index";

// From passkey namespace:
// @ts-expect-error — createPasskeyWallet removed; use client.passkey.createAccount({authorities:['session']})
import { createPasskeyWallet } from "../../passkey";
// @ts-expect-error — createDirectPasskeyWallet removed; use client.passkey.createAccount({authorities:['direct']})
import { createDirectPasskeyWallet } from "../../passkey";
// @ts-expect-error — createPasskeyWalletWithSession removed; use client.passkey.createAccountWithSession
import { createPasskeyWalletWithSession } from "../../passkey";
// @ts-expect-error — createSessionKey removed; use account.createSession
import { createSessionKey } from "../../passkey";
// @ts-expect-error — buildCreatePasskeyWalletTx removed (internal-only)
import { buildCreatePasskeyWalletTx } from "../../passkey";
// @ts-expect-error — buildCreateDirectPasskeyWalletTx removed (internal-only)
import { buildCreateDirectPasskeyWalletTx } from "../../passkey";
// @ts-expect-error — buildPasskeySignedTransaction removed; use account.send({signWith:{kind:'passkey'}})
import { buildPasskeySignedTransaction } from "../../passkey";
// @ts-expect-error — passkeySignerToSigningFn removed (internal-only)
import { passkeySignerToSigningFn } from "../../passkey";

// These ARE still exported — make sure typecheck doesn't whine:
import {
  createBrowserPasskeySigner,
  extractCompressedP256,
  coseToCompressedP256,
  spkiToCompressedP256,
  computePasskeyChallenge,
  MAX_SESSION_SLOTS,
  SessionExpiredError,
  SessionBootstrapError,
  WrongAccountError,
  AttachAccountMismatchError,
} from "../../passkey";

export {};
```

- [ ] **Step 2: Run typecheck to verify it FAILS**

Run: `bun run test:types`
Expected: FAILS because the @ts-expect-error fires (the symbols are still exported today).

- [ ] **Step 3: Remove the exports**

Edit `src/passkey/index.ts` — leave only the pure helpers and errors:

```ts
export {
  type PasskeySigner,
  type SessionKey,
  type SignatureConfirmationOptions,
  type WebAuthnAssertion,
  // Note: BuildCreate* types removed alongside the functions.
} from "./types.js";
export { createBrowserPasskeySigner } from "./signer.js";
export { computePasskeyChallenge } from "./challenge.js";
export { MAX_SESSION_SLOTS } from "./constants.js";
export {
  SessionBootstrapError,
  SessionExpiredError,
  WrongAccountError,
  AttachAccountMismatchError,
} from "./errors.js";
export { coseToCompressedP256 } from "./cose.js";
export { spkiToCompressedP256 } from "./spki.js";
export {
  extractCompressedP256,
  type PublicKeyCredentialLike,
} from "./extract.js";
```

Edit `src/index.ts` — remove `attachAccount`, `exportSession`, `importSession` from the client re-export block:

```ts
export {
    createZeroDevSponsorClient,
    ChainId,
    sponsorshipEndpointFor,
    getSwigTransferSolInstruction,
    type ZeroDevSponsorClient,
    type ZeroDevSponsorClientConfig,
    type Network,
    type SwigTransferSolParams,
    type SponsorAndSendParams,
    type SponsorAndSendResult,
    type PasskeyAccount,
    type AccountSendParams,
    type AccountSendResult,
    type SignWith,
} from './client/index.js'
```

And remove the corresponding re-exports from `src/client/index.ts` block at the bottom.

- [ ] **Step 4: Run typecheck to verify it PASSES**

Run: `bun run test:types`
Expected: PASS (the @ts-expect-error guards now fire correctly because the imports are missing).

- [ ] **Step 5: Run full test suite — expect existing wallet/session test failures**

Run: `bun test`
Expected: FAIL — the existing `src/__tests__/passkey/wallet*.test.ts` and `session.test.ts` files still import the removed functions. These are rewritten in Task 12.

- [ ] **Step 6: Commit**

```bash
git add src/index.ts src/passkey/index.ts \
        src/__tests__/passkey/removed-exports.typecheck.ts
git commit -m "feat(api)!: remove top-level passkey wallet/session exports

BREAKING: removes createPasskeyWallet, createDirectPasskeyWallet,
createPasskeyWalletWithSession, createSessionKey, build* helpers,
buildPasskeySignedTransaction, passkeySignerToSigningFn, and top-level
attachAccount/exportSession/importSession. Use client.passkey.* and
account.* instead. removed-exports.typecheck.ts is the regression
guard that prevents accidental re-exports.

Existing wallet/session tests that import these symbols are rewritten
in the next commit to use the new surface."
```

---

## Task 12: Rewrite existing wallet/session tests to new surface

**Files:**
- Modify: `src/__tests__/passkey/wallet.test.ts`
- Modify: `src/__tests__/passkey/wallet-with-session.test.ts`
- Modify: `src/__tests__/passkey/session.test.ts`

Same behavior assertions; only the call sites change.

- [ ] **Step 1: Rewrite `wallet.test.ts`**

For each test that calls `createPasskeyWallet({sponsorshipRpc, solanaRpc, ...})`, replace with `client.passkey.createAccount({credential: {...}, authorities: ['session']})`. For `createDirectPasskeyWallet`, use `authorities: ['direct']`. Assertions on `wallet.address`, `signature`, walletId remain.

- [ ] **Step 2: Rewrite `wallet-with-session.test.ts`**

Replace `createPasskeyWalletWithSession({sponsorshipRpc, solanaRpc, ...})` with `client.passkey.createAccountWithSession({credential, sessionDurationSlots, walletConfirmation})`. Replace `"session" in result` checks with `result.kind === "ok"`; replace `"sessionError" in result` with `result.kind === "session_failed"`.

- [ ] **Step 3: Rewrite `session.test.ts`**

Replace `createSessionKey({wallet, passkeySigner, sponsorshipRpc, solanaRpc, durationSlots})` with `account.createSession({durationSlots})` (account is obtained via `client.passkey.createAccount` or `client.passkey.attachAccount` in test setup).

- [ ] **Step 4: Run full test suite**

Run: `bun test`
Expected: all tests pass — both rewritten ones and the new ones from Tasks 5-10. Baseline: ~169 → ~185+ passing.

- [ ] **Step 5: Commit**

```bash
git add src/__tests__/passkey/wallet.test.ts \
        src/__tests__/passkey/wallet-with-session.test.ts \
        src/__tests__/passkey/session.test.ts
git commit -m "test(passkey): migrate existing wallet/session tests to new surface

Same behavior assertions; only the call sites change. Replaces direct
function imports with client.passkey.* + account.* method calls. The
tagged-union shape now drives the wallet-with-session assertions."
```

---

## Task 13: Migrate solana-passkey-e2e/app/src/sdk/real.ts to new surface

**Files:**
- Modify: `solana-passkey-e2e/app/src/sdk/real.ts`

The Phase 0 acceptance gate from the design status doc.

- [ ] **Step 1: Read the current file's external contract**

Inspect `solana-passkey-e2e/app/src/sdk/SdkContext.ts` to confirm the `Sdk` interface shape that `real.ts` implements. Don't change this interface — `real.ts` just rewires internals.

- [ ] **Step 2: Rewrite `real.ts`**

Replace:

```ts
const sponsorshipRpc = createSponsorshipRpc({ endpoint: config.sponsorshipRpcUrl });
const solanaRpc = createSolanaRpc(config.solanaRpcUrl);
// ... signerCache, sessionCache, passkeyWalletCache, hexId, toAddress ...
```

with:

```ts
import { createZeroDevSponsorClient } from "@zerodev/solana-sponsorship-sdk";

const client = createZeroDevSponsorClient({
  projectId: config.passkeyProjectId,  // or wherever projectId comes from
  network: config.network,
  solanaRpcUrl: config.solanaRpcUrl,
});
const accountByPrimary = new Map<string, PasskeyAccount>();
const sessionByAddress = new Map<string, SessionKey>();
```

- `createWallet`: `await client.passkey.createAccount({ credential })` — drop the `passkeyWalletCache` companion-wallet logic entirely.
- `createSession`: `await account.createSession({ durationSlots })`.
- `sendSessionTx` / `sendPasskeyTx`: `await account.send({ signWith: session | { kind: "passkey" }, instructions: [transferIx] })` — replace hand-built `buildSessionSignedTransaction` / `buildPasskeySignedTransaction` calls.
- Replace `waitForConfirmation` calls with `client.confirm(sig, { timeoutMs: 30_000 })`. Delete the local `waitForConfirmation` function and `rpcCall` helper.

Target LOC: ≤80.

- [ ] **Step 3: Run the e2e build to check it compiles**

Run: `cd /Users/karora@offchainlabs.com/dev/solana/solana-passkey-e2e && pnpm tsc --noEmit`
Expected: PASS.

- [ ] **Step 4: Commit (in the e2e repo)**

```bash
git -C /Users/karora@offchainlabs.com/dev/solana/solana-passkey-e2e \
    add app/src/sdk/real.ts
git -C /Users/karora@offchainlabs.com/dev/solana/solana-passkey-e2e \
    commit -m "refactor(real-sdk): migrate to client.passkey + account.* surface

Drops sponsorshipRpc/solanaRpc construction, signerCache, sessionCache,
passkeyWalletCache, hexId, toAddress, and local waitForConfirmation —
all subsumed by the SDK's client and account. The companion-wallet map
is gone (one account per credential per the new API). LOC: ~450 -> ~80."
```

---

## Task 14: Migrate solana-passkey-e2e integration tests + add wrong-account import test

**Files:**
- Modify: `solana-passkey-e2e/tests/integration/passkey-flow.test.ts`
- Modify: `solana-passkey-e2e/tests/integration/passkey-flow.negatives.test.ts`

- [ ] **Step 1: Rewrite passkey-flow.test.ts to new surface**

Replace per-call `createPasskeyWallet`/`createSessionKey` / hand-rolled `getSwigSolTransferInstruction` with `client.passkey.createAccountWithSession` + `account.transferSol`. Keep all behavioral assertions.

- [ ] **Step 2: Rewrite passkey-flow.negatives.test.ts + add wrong-account import test**

Existing negatives remain valid (session-expired, missing-role); add one test:

```ts
it("rejects importSession blob from a different account with WrongAccountError", async () => {
  const accountA = await client.passkey.createAccount({ credential: credA }).then(r => r.account);
  const accountB = await client.passkey.createAccount({ credential: credB }).then(r => r.account);
  const { session } = await accountA.createSession({ durationSlots: 1_000n });
  const blob = await accountA.exportSession(session);
  await expect(accountB.importSession(blob)).rejects.toThrow(/WrongAccountError|does not match/);
});
```

- [ ] **Step 3: Run integration tests (manual + local validator)**

If a local validator + sponsor server are available:

Run: `cd /Users/karora@offchainlabs.com/dev/solana/solana-passkey-e2e && pnpm test:integration`
Expected: all tests pass. **This is the on-chain validation of the U1 spike** — if the multi-authority swig actually works end-to-end, γ is confirmed. If integration tests fail on the create-account step with a swig-program error about duplicate authorities, switch the implementation to γ-lite (see Task 4 alternate).

If no local validator: skip and document as a follow-up smoke. The unit tests in the SDK repo cover the surface.

- [ ] **Step 4: Commit (in the e2e repo)**

```bash
git -C /Users/karora@offchainlabs.com/dev/solana/solana-passkey-e2e \
    add tests/integration/passkey-flow.test.ts \
        tests/integration/passkey-flow.negatives.test.ts
git -C /Users/karora@offchainlabs.com/dev/solana/solana-passkey-e2e \
    commit -m "test(integration): migrate to client.passkey + add wrong-account import case

Replaces direct buildSessionSignedTransaction / buildPasskeySignedTransaction
calls with account.send({signWith}). Adds a negative case for
account.importSession across accounts → WrongAccountError. Acts as
the on-chain validation gate for the multi-authority swig design (γ)."
```

---

## Task 15: Rewrite README passkey section

**Files:**
- Modify: `README.md`

- [ ] **Step 1: Replace the passkey section (Steps 1-4 + Concepts table) with the new shape**

Single setup path:

```ts
import { createZeroDevSponsorClient, extractCompressedP256 } from "@zerodev/solana-sponsorship-sdk";

const client = createZeroDevSponsorClient({ projectId, network: "devnet" });

// Step 1: register a passkey -> credential (unchanged)
// Step 2: create the account (REPLACES Step 3 "two wallets" subsection)
const { account } = await client.passkey.createAccount({
  credential,                          // {credentialId, publicKeyBytes, rpId}
  authorities: ["session", "direct"],  // default — one swig, two roles
});

// OR one-shot:
const result = await client.passkey.createAccountWithSession({
  credential, sessionDurationSlots: 5_000n,
});
if (result.kind === "session_failed") {
  // result.account is usable; retry via account.createSession later
  throw result.sessionError;
}
const { account, session } = result;

// Step 3: send session-signed transactions
await account.transferSol({ to, lamports, signWith: session });

// Step 4: send passkey-signed transactions (no extra setup needed — same account)
await account.transferSol({ to, lamports, signWith: { kind: "passkey" } });
```

- [ ] **Step 2: Delete the "One passkey, two wallets" subsection entirely**

It's no longer accurate.

- [ ] **Step 3: Update the API table**

Remove rows for `createPasskeyWallet`, `createDirectPasskeyWallet`, `createPasskeyWalletWithSession`, `createSessionKey`, `buildCreatePasskeyWalletTx`, `buildCreateDirectPasskeyWalletTx`, `passkeySignerToSigningFn`. Replace with:

| Symbol | Purpose |
|---|---|
| `client.passkey.createAccount({credential, authorities?, walletId?})` | Mint a swig wallet with the requested authorities (defaults to both session and direct). |
| `client.passkey.createAccountWithSession({credential, sessionDurationSlots})` | Create the account and its first session in one orchestration. Tagged-union result. |
| `client.passkey.attachAccount({walletAddress, credential})` | Rehydrate an existing account after a page reload. Verifies on-chain. |
| `account.createSession({durationSlots})` | Delegate a fresh KeyPairSigner as a time-bound authority. |
| `account.exportSession(session)` / `account.importSession(blob)` | Persist and rehydrate session keys, scoped to this account. |
| `account.send({signWith, instructions})` | Route through the right swig role based on `signWith`. |
| `account.transferSol({to, lamports, signWith})` | Single-call SOL transfer from the account's depositAddress. |

- [ ] **Step 4: Commit**

```bash
git add README.md
git commit -m "docs(readme): rewrite passkey section for client.passkey surface

Single setup path via createZeroDevSponsorClient; deletes the 'One
passkey, two wallets' workaround section (the new createAccount
creates ONE swig with both authorities); API table reflects the
new client.passkey.* + account.* methods."
```

---

## Task 16: Version bump to 0.2.0-beta.0

**Files:**
- Modify: `package.json`

- [ ] **Step 1: Bump version**

```json
{
  "version": "0.2.0-beta.0"
}
```

- [ ] **Step 2: Run final full check**

Run (in parallel):
```bash
bun test
bun run test:types
bun run build
```
Expected: all PASS, dist regenerated.

- [ ] **Step 3: Commit**

```bash
git add package.json
git commit -m "chore(release): bump to 0.2.0-beta.0

Breaking changes from 0.1.0-beta:
- Top-level createPasskeyWallet, createDirectPasskeyWallet,
  createPasskeyWalletWithSession, createSessionKey, buildCreate*Tx,
  buildPasskeySignedTransaction, attachAccount, exportSession,
  importSession, passkeySignerToSigningFn removed.
- Replaced by client.passkey.{createAccount, createAccountWithSession,
  attachAccount} and account.{createSession, exportSession,
  importSession, send, transferSol} methods.
- 'One passkey, two wallets' pattern hidden behind one PasskeyAccount
  per credential (multi-authority swig)."
```

---

## Self-Review

**Spec coverage:**
- §3 decisions D1-D8 → all addressed (D1 γ Tasks 4,8; D2 build*Tx removed Task 11; D3 export/importSession on account Tasks 6,7; D4 tagged union Task 10; D5 signer cache Task 8; D6 ≥1 authorities Tasks 4,8; D7 0.2.0-beta Task 16; D8 attachAccount on namespace Tasks 8,9). ✅
- §4 public surface → Tasks 4,5,6,7,8,9,10 + README Task 15. ✅
- §5 removed exports → Task 11 + typecheck guard. ✅
- §6 U1 spike → Task 1, branched in Task 4 alt-implementation block. ✅
- §7 internal architecture → Tasks 4,8 (file structure) + Task 5 (account-signing untouched — passkey routing already in place). ✅
- §8 migration → Tasks 13, 14, 15, 16. ✅
- §9 testing → Tasks 1, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14. ✅
- §10 spike outcome → Task 1 Step 3 writes back. ✅
- §11 risks → addressed in Task 4 alt-implementation; Task 5 wallet-funding-on-init out of scope (no funder API exposed in attachAccount); Task 8 helpers extracted. ✅

**Placeholder scan:**
- No "TBD" or "implement later". One soft spot: Task 5 Step 3 uses `setupMockedClient()` and `setupAttached()` as forward references to the helper file extracted in Task 8. Acceptable for ordering — Task 5 either inlines the setup or, if you're walking in order, you extract the helper file as part of Task 5 and Task 8 just imports. Either way the code is shown.

**Type consistency:**
- `Credential` defined Task 8 — used consistently in Tasks 8, 9, 10, 13, 14, 15.
- `AuthorityKind` defined Task 4 — used in Tasks 4, 8, 10.
- `CreateAccountResult` defined Task 8 — used in Task 10's internal call site.
- `CreateAccountWithSessionResult` referenced by name; full shape per spec §4.
- `WrongAccountError` defined Task 2 — used Tasks 7, 14.
- `AttachAccountMismatchError` defined Task 2 — used Task 9.
- `PasskeyAccount` extended Tasks 5, 6, 7; consumed Tasks 8, 9, 10, 13, 14.

All consistent.

---

## Notes

- Tasks 1-12 happen in the SDK repo (`/Users/karora@offchainlabs.com/dev/solana/solana-sponsorship-sdk`). Tasks 13-14 happen in the e2e repo (`/Users/karora@offchainlabs.com/dev/solana/solana-passkey-e2e`). Task 15-16 are in the SDK repo.
- The SDK consumer in the e2e repo references `@zerodev/solana-sponsorship-sdk` via `file:../solana-sponsorship-sdk` (or similar) — confirm the link works before Task 13. If it's a pinned version, bump it after Task 16.
- Tasks 13-14 also serve as on-chain validation of the U1 multi-authority approach. If they fail on a swig-program error about the multi-authority builder, revisit Task 4 and switch to γ-lite (alt-implementation block). Re-run Tasks 5-12 unchanged; only the internal builder file diverges.
- `account.transferToken` is explicitly OUT OF SCOPE per spec §8 "Out of scope". Don't add it.
