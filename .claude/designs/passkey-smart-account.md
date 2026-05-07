---
name: passkey-smart-account
description: Design for passkey-controlled Solana smart-account support in @zerodev/solana-sponsorship-sdk, including swig-wallet vs lazorkit program-v2 evaluation and implementation plan
type: design
---

# Passkey Smart Account on Solana — Design Document

**Mode**: Standard
**Date**: 2026-04-23
**Status**: Final (v1)
**Author**: Kunal Arora
**Scope target**: `solana-sponsorship-sdk` + `solana-sponsor-server`

---

## 1. Problem Statement

A prospective customer wants **passkey-controlled accounts on Solana** with fee-sponsored transactions. We need to:

1. Confirm the on-chain flow is technically sound.
2. Decide whether to build on top of an existing audited smart-wallet program or develop our own.
3. Integrate the chosen program into `@zerodev/solana-sponsorship-sdk` so a developer can: sign with a passkey → hand the unsigned tx to our sponsor-server → server pays fees and submits.

The pain we are solving is *not* "build a wallet". It is: **a customer can ship a passkey-UX Solana app, gas-sponsored via ZeroDev, without asking us for a bespoke integration each time.**

**Success criteria**

- A developer using `@zerodev/solana-sponsorship-sdk` can: create a passkey-controlled wallet, sign a transaction with a WebAuthn credential, sponsor it via the existing `zd_sponsorSolanaTransaction` RPC, and see it land on-chain.
- Multi-device passkey registration works (add/remove authorities).
- Session keys work (ephemeral ed25519 signer for repeated low-value actions, no passkey tap per tx).
- Ed25519 recovery key can be added as a backup authority.
- No changes to the sponsor-server wire protocol are required for v1 (server stays a pure fee-payer relayer).

---

## 2. Confirmation of the Passkey Flow

**Yes, the flow described in the Slack thread is correct.** Both candidate programs (swig-wallet, lazorkit program-v2) implement exactly this pattern, and it is the canonical Solana passkey architecture.

Precise shape of a passkey transaction:

```
Transaction
├── fee_payer: ZeroDev sponsor-server ed25519 pubkey
├── instructions[0]: Secp256r1SigVerify (Solana native precompile, SIMD-0075)
│     data = { signature(64B), pubkey(33B), message(32B or authData||clientDataHash) }
├── instructions[1]: SmartWallet.Execute
│     accounts = [
│       payer (signer, writable),       ← the sponsor-server pays fees
│       wallet PDA,
│       authority PDA (holds passkey pubkey + replay counter),
│       vault PDA,                        ← CPI signer that actually moves funds
│       SYSVAR_INSTRUCTIONS (readonly),   ← used to introspect precompile result
│       …remaining accounts for inner ixs
│     ]
│     data = [discriminator, packed inner instructions, auth_payload]
└── signatures: [sponsor-server ed25519 signature]  ← only one ed25519 sig; passkey is verified via precompile
```

Two non-obvious properties of this design that are worth internalizing:

1. **The passkey never signs a Solana transaction.** It signs a program-computed challenge hash (a `keccak256` or `SHA256` over instructions + slot + counter + payer). The ed25519 signature list on the Solana tx only contains the fee-payer signature. The passkey signature rides as *data* inside the precompile instruction.

2. **The smart-wallet program does not re-do ECDSA math.** It uses the Instructions sysvar to look backward at instruction `current_index - 1`, asserts that instruction is `Secp256r1SigVerify`, and checks the precompile's instruction data contains the expected `(pubkey, message)` for this authority. If the precompile verification had failed, the runtime would have aborted the entire tx before reaching the smart-wallet instruction. This "introspection" pattern is what makes the design safe without the program running EC arithmetic (which would be prohibitively expensive in CU).

3. **Replay protection is on-chain and program-managed**, not WebAuthn-counter based. Synced passkeys (iCloud, Google) return unreliable hardware counters, so both programs store their own monotonic u32 per authority and embed it in the signed challenge. A slot-based freshness window (60 slots in swig, 150 slots in lazor) bounds how long a signed message stays valid.

Derek's one-sentence confirmation in the thread was correct; this document is the formal backing.

---

## 3. Understanding — Facts, Context, Constraints

### Facts about our environment

- `solana-sponsor-server` exposes a JSON-RPC server with two methods: `zd_getFeePayer` (returns the server's ed25519 pubkey) and `zd_sponsorSolanaTransaction` (accepts a base64-encoded wire tx, signs with fee payer, submits). It is a *dumb* relayer — it does not inspect instructions, doesn't know about smart wallets, and doesn't care what the user-portion of the transaction does beyond "it must be a valid Solana tx where I am the fee payer".
- `solana-sponsorship-sdk` is a `@solana/kit` v2-native TypeScript SDK (`sponsorship.ts`). It exports `createSponsorshipRpc`, `setTransactionMessageSponsorFeePayerNoopSigner`, and `sponsorTransaction`. The core primitive is "build a TransactionMessage with a noop signer at fee-payer position, sign the user portion, send to server, server adds its sig and broadcasts."
- The SDK has first-class docs for integrating with Privy and Dynamic wallets. Passkey smart accounts are the natural next integration.

### Context

- Users of this SDK are typically dApp developers, not crypto natives. Their priorities (in order) are: does it work, is it audited, does their existing `@solana/kit` code compose with it, is it maintained.
- We already ship a sponsor-server to production (Render). Keeping the server out of the critical path for passkey changes is strongly preferred — it means passkey support ships without a server deploy.
- ZeroDev's brand is "EVM smart-account infrastructure with great gasless UX". Parity of story on Solana matters.

### Constraints

- **SDK stack**: must be compatible with `@solana/kit` (web3.js 2.0). Legacy `@solana/web3.js` v1 is acceptable only via a bridge layer, and only if no alternative exists.
- **Security-sensitive**: handles user-authorized transactions; any vulnerability lets an attacker drain funds. Pick audited programs, don't fork without a plan to audit.
- **Backward compatible**: must not break existing sponsorship flow for non-passkey users (Privy, Dynamic).
- **Browser-first** for v1 (WebAuthn in browsers). React-Native can be v2 via wallet-mobile-adapter equivalents.

### Unknowns (resolved by research)

- ✅ Does swig use `@solana/kit`? → Yes, all production SDK packages.
- ✅ Does lazor's new SDK use `@solana/kit`? → No, `solita-client` is on `@solana/web3.js` v1; a kit version is "upcoming" per their docs but not published.
- ✅ Do both programs support external fee payer? → Yes, both designed for it.
- ✅ Do both support session keys? → Yes.
- ✅ Do both support multi-device / multi-passkey? → Yes, as multiple authorities per wallet.
- ✅ Is swig live on mainnet? → Yes (Para integration confirmed, 107 SDK releases, active).
- ✅ Is lazor program-v2 live on mainnet? → Not verifiable in public sources as of today.

### Unknowns (still open)

- ⚠ CU cost of a swig `SignV2` with 2–3 inner instructions (token transfer + compute budget) — swig does not publish CU benchmarks. Must measure during implementation.
- ⚠ Exact steady-state odometer/counter race behavior when a user clicks twice quickly — both programs reject the second tx, but the UX around retry/fresh-fetch must be designed.
- ⚠ Whether Para or other production swig users have workable patterns for our React hooks shape — worth reaching out or skimming Para's public code.

---

## 4. Solutions Considered

### Option A — Build on **swig-wallet** (RECOMMENDED)

**Approach**: Add a `passkey/` module to `solana-sponsorship-sdk` that wraps `@swig-wallet/lib` (or `@swig-wallet/kit`). The module exposes a `createPasskeySignedTransaction(...)` helper that returns a `TransactionMessage` with the sponsor-server as fee-payer-noop-signer, ready to be handed to `sponsorTransaction()`.

**Key integration point**: `@swig-wallet/lib` exposes a `SigningFn` interface and accepts `payer: SolPublicKeyData` in `SwigOptions`. We wire `payer = await rpc.getFeePayer()` and implement `signingFn` with `navigator.credentials.get()`. The SDK produces the two-instruction transaction (precompile + SignV2) and we wrap it.

**Pros**
- **SDK stack alignment**: Swig's production packages are `@solana/kit` v2 native — zero bridging layer required in our SDK.
- **Production-proven**: confirmed mainnet usage (Para/Capsule), 107 SDK releases, 9 contributors, active maintenance.
- **Audited**: Accretion audit report in-repo (request-access).
- **Authority model is strictly a superset of our v1 scope**: Ed25519 + Ed25519Session + Secp256k1 + Secp256r1 + Secp256r1Session + ProgramExec. Multi-device, session keys, ed25519 recovery all fall out of the existing program without new surface.
- **Fine-grained permissions**: `All`, `ManageAuthority`, `SolLimit`, `TokenLimit`, `Program` scopes per role. Great for session key use cases that we might want later (spending limits, protocol allowlists).
- **Sub-accounts**: native support via `CreateSubAccountV1` / `SubAccountSignV1`. Not in v1 scope but a free future capability.
- **Explicit external fee payer**: the SDK *requires* `payer` to be passed for secp256r1 authorities — fee sponsorship is a first-class assumption, not a retrofit. The payer is implicitly committed into the signed challenge (via `accounts_payload` inclusion).
- **Two-mode WebAuthn**: both "reconstructed clientDataJSON" and "raw clientDataJSON" are supported — matches how any WebAuthn browser flow naturally produces signatures.
- **SignV2 is the only current path** — no deprecation footguns (SignV1 returns an error).

**Cons**
- **Program is AGPL-3.0**. Using the deployed program as a consumer is unconstrained; *forking and deploying* would force us to open-source modifications under AGPL. This is a fork-escape-hatch consideration, not a v1 blocker.
- **Larger instruction surface** (16 instructions) → more SDK code to wrap if we ever want to expose the full API. For v1, we only need ~5 of them (CreateV1, AddAuthorityV1, RemoveAuthorityV1, CreateSessionV1, SignV2).
- **60-slot signature freshness window** is tight (~24–30s). Sponsor-server must submit promptly — acceptable for normal RPC, but worth monitoring in slow-relay failure scenarios.
- **No published CU benchmarks**. We must measure and likely inject `SetComputeUnitLimit` for production txs.

**Sacrifices**: Vendor lock to Anagram's deployed program. Mitigated by: (a) it's permissionless / anyone can call it, (b) it's audited, (c) AGPL forks remain legal even if relationship sours, (d) MIT-licensed SDK code can be forked freely.

---

### Option B — Build on **lazorkit program-v2**

**Approach**: Same shape as Option A but wrapping `@lazorkit/solita-client`. We'd add a kit↔web3.js v1 bridge because the Lazor SDK is built on legacy web3.js.

**Pros**
- **MIT-licensed program** — no AGPL concern if we ever need to fork and deploy a variant (e.g., with ZeroDev-specific features).
- **Simpler mental model**: 2 authority types (Ed25519, Secp256r1), 3 roles (Owner/Admin/Spender), 10 instructions. Smaller API surface.
- **Cryptographically binds payer into the challenge explicitly** (payer is a direct field in the SHA256 preimage, not just implied through account metas). Very clean security argument.
- **Deferred execution pattern** (`Authorize` + `ExecuteDeferred`) — useful for large-instruction flows that can't fit in one tx, though not needed for v1.
- **Rent costs fully documented**: ~0.0027 SOL per wallet.
- **Published CU benchmarks**: 9,441 CU for secp256r1 execute, 4,483–5,983 CU for session keys.
- **Funded audit**: Accretion report done under Solana Foundation grant, 17 findings all resolved.

**Cons**
- **TypeScript SDK is on `@solana/web3.js` v1**. Our SDK is `@solana/kit` v2 native. Integration requires a bridge: convert `IInstruction` → `TransactionInstruction`, ed25519 keys/signers between libs, transaction message types. This is feasible (the lazor SDK returns unsigned instruction arrays) but adds ongoing maintenance cost and surface for bugs. A "kit v2 SDK upcoming" note in their docs is not a shippable dependency.
- **Production status unverifiable** from public sources. No confirmed live mainnet dApp integrations. Community footprint smaller (5 stars on v2 repo vs Swig's Para integration and active blog posts).
- **Hosted portal dependency in high-level packages**. `@lazorkit/wallet` routes WebAuthn through `https://portal.lazor.sh`. We'd avoid this by using `solita-client` directly, but it's indicative of the stack's centralization story.
- **Smaller authority model** restricts future features (spending limits, protocol allowlists) unless we upstream them.
- **One program ID across networks** and not verified deployed on mainnet — if we want to ship to mainnet on day 1 we'd need to confirm deployment ourselves.

**Sacrifices**: We trade SDK-stack compatibility for (a) MIT license freedom, (b) cleaner cryptographic design, (c) simpler program surface. For v1 these are not worth the web3.js v1 integration tax.

---

### Option C — Write our own smart-wallet program

**Approach**: Fork one of the above or design from scratch, deploy as `@zerodev/solana-smart-wallet`, own the audit.

**Pros**
- Full design control (can bake sponsorship-specific features in, e.g. fee-payer allowlists per authority).
- No AGPL concerns (if forked from lazor).
- Can target ZeroDev-specific UX (e.g., a canonical "ZeroDev SRA for passkeys" shape aligned with our EVM story).

**Cons**
- **6+ months to audit and ship to mainnet** realistically (Accretion-grade audit).
- **Massive scope creep** relative to "respond to customer ask".
- Can always be done later if we outgrow the dependency.

**Sacrifices**: Time-to-customer. Not justified for v1.

---

## 5. Tradeoffs Matrix

| Criterion | Swig | Lazorkit v2 | Custom |
|---|---|---|---|
| **SDK stack (@solana/kit)** | ✅ Native | ❌ web3.js v1 only | — (choose) |
| **Confirmed mainnet production** | ✅ Para + others | ⚠ Unverifiable | ❌ Not yet |
| **Audited** | ✅ Accretion | ✅ Accretion (SF grant) | ❌ Requires new audit |
| **Multi-passkey** | ✅ | ✅ | — |
| **Session keys** | ✅ (typed variants) | ✅ (ephemeral PDA) | — |
| **Ed25519 recovery key** | ✅ (as alt authority) | ✅ (as alt authority) | — |
| **External fee payer** | ✅ (required for r1) | ✅ (payer in challenge) | — |
| **Program license** | AGPL-3.0 | MIT | Ours |
| **SDK license** | Apache-2.0 | MIT | Ours |
| **Auth model flexibility** | 8 types, fine-grained perms | 2 types, 3 roles | Ours |
| **Replay protection** | u32 odometer + 60-slot | u32 counter + 150-slot | — |
| **CU cost published** | ❌ | ✅ (9.4k secp256r1) | — |
| **Time to ship v1** | ~1 week | ~2 weeks (bridge cost) | ~3–6 months |
| **Lock-in risk** | Medium (AGPL for forks) | Low | None |

**Decisive criteria** for v1: SDK stack alignment, production proof, time-to-ship. All three favor **swig**.

---

## 6. Recommendation

### Adopt **swig-wallet** for v1. Ship Lazor support later as a second provider if demand appears.

**Reasoning**

1. Swig's `@solana/kit` v2 SDK drops directly into our codebase with zero bridging. This is the single largest engineering accelerant.
2. Swig has confirmed mainnet production usage (Para), giving us a reference customer story we can point prospects at. Lazor does not.
3. Swig's authority model is a strict superset of our v1 scope, *and* gives us session keys with spending limits / program allowlists as free upgrades for v2 features.
4. AGPL-3.0 on the program does not affect us as a consumer — we are not redistributing modified program code. If we ever want to fork and redeploy, we will be in a very different conversation where AGPL trade-offs are worth examining then.
5. The customer ask is "can this be done?" and "how would you integrate?". The fastest honest answer is "yes, here's an integration on top of swig, live on mainnet, Accretion-audited, with first-class gas sponsorship and session keys." That's a better sales artifact than "we're shipping our own program in Q3."

### Keep Lazorkit on the evaluation shelf for:

- Customers explicitly blocked by AGPL sensitivities on swig forks (unlikely at v1).
- A future `@zerodev/solana-sponsorship-sdk` "provider abstraction" where we support multiple smart-wallet backends. The right moment for this abstraction is when we have two confirmed customers wanting different backends — not now (YAGNI).

---

## 7. Proposed SDK Surface

A new module `solana-sponsorship-sdk/src/passkey/` with a small public API. Draft shape (will be refined during impl; types here are illustrative, not final):

```ts
// solana-sponsorship-sdk/src/passkey/index.ts

import type { SponsorshipRpc } from "../sponsorship";
import type { Address, Rpc, SolanaRpcApi, TransactionMessage } from "@solana/kit";

// --- Wallet creation ----------------------------------------------------

export type CreatePasskeyWalletParams = {
  sponsorshipRpc: SponsorshipRpc;
  solanaRpc: Rpc<SolanaRpcApi>;
  rpId: string;                       // WebAuthn relying party, e.g. "yourapp.xyz"
  rpName: string;                     // Display name shown in passkey dialog
  userId: string;                     // Per-user-account identifier
  userName: string;                   // Shown in passkey dialog
};

export type PasskeyWallet = {
  address: Address;                   // swig wallet PDA
  credentialId: Uint8Array;           // returned by navigator.credentials.create
  publicKeyBytes: Uint8Array;         // 33-byte compressed P-256
};

export function createPasskeyWallet(
  params: CreatePasskeyWalletParams
): Promise<{ wallet: PasskeyWallet; signature: string }>;

// --- Signing ------------------------------------------------------------

export type PasskeySigner = {
  publicKeyBytes: Uint8Array;
  credentialId: Uint8Array;
  rpId: string;
  // Browser-side; wraps navigator.credentials.get
  sign: (challenge: Uint8Array) => Promise<{
    signature: Uint8Array;           // 64-byte raw r||s low-S
    authenticatorData: Uint8Array;
    clientDataJSON: Uint8Array;
  }>;
};

export type BuildPasskeySignedTransactionParams = {
  wallet: Address;
  signer: PasskeySigner;
  sponsorshipRpc: SponsorshipRpc;
  solanaRpc: Rpc<SolanaRpcApi>;
  innerInstructions: IInstruction[]; // the action being authorized
};

// Returns a compiled Transaction ready to hand to sponsorTransaction().
// Caller does NOT sign anything else; sponsor-server adds the fee-payer sig.
export function buildPasskeySignedTransaction(
  params: BuildPasskeySignedTransactionParams
): Promise<Transaction>;

// --- Authority management -----------------------------------------------

export function addPasskeyAuthority(params: {
  wallet: Address;
  existingSigner: PasskeySigner;         // must sign with existing authority
  newAuthority: { passkey: PasskeySigner } | { ed25519: Address };
  role?: "full" | "manage" | "session";  // maps to swig permissions
  sponsorshipRpc: SponsorshipRpc;
  solanaRpc: Rpc<SolanaRpcApi>;
}): Promise<Transaction>;

export function removePasskeyAuthority(params: {
  wallet: Address;
  existingSigner: PasskeySigner;
  authorityIdToRemove: number;
  sponsorshipRpc: SponsorshipRpc;
  solanaRpc: Rpc<SolanaRpcApi>;
}): Promise<Transaction>;

// --- Session keys -------------------------------------------------------

export type SessionKey = {
  keyPair: CryptoKeyPair;            // or KeyPairSigner from @solana/kit
  expiresAtSlot: bigint;
};

export function createSessionKey(params: {
  wallet: Address;
  passkeySigner: PasskeySigner;
  durationSlots: bigint;             // maps to swig session_duration
  sponsorshipRpc: SponsorshipRpc;
  solanaRpc: Rpc<SolanaRpcApi>;
}): Promise<{ transaction: Transaction; session: SessionKey }>;

export function buildSessionSignedTransaction(params: {
  wallet: Address;
  session: SessionKey;
  innerInstructions: IInstruction[];
  sponsorshipRpc: SponsorshipRpc;
  solanaRpc: Rpc<SolanaRpcApi>;
}): Promise<Transaction>;
```

### Typical usage

```ts
// 1. One-time setup
const sponsorshipRpc = createSponsorshipRpc({ endpoint: "..." });
const solanaRpc = createSolanaRpc(...);

const { wallet, signature: creationSig } = await createPasskeyWallet({
  sponsorshipRpc, solanaRpc,
  rpId: "app.example.com",
  rpName: "Example App",
  userId: "user_42",
  userName: "alice@example.com",
});
// -> wallet.address is the user's smart-account PDA

// 2. Per-action
const signer: PasskeySigner = /* wired via navigator.credentials.get */;
const transferIx = getTransferSolInstruction({ source: wallet.address, destination: ..., amount: ... });

const tx = await buildPasskeySignedTransaction({
  wallet: wallet.address,
  signer,
  sponsorshipRpc,
  solanaRpc,
  innerInstructions: [transferIx],
});

const { signature } = await sponsorTransaction(sponsorshipRpc, tx);
```

### What the wrapper hides from the developer

- Fetching the sponsor-server fee payer and wiring it into `SwigOptions.payer`.
- Building the Secp256r1SigVerify precompile instruction alongside SignV2.
- Fresh-reading the on-chain odometer + computing the challenge hash before asking the passkey to sign.
- Parsing WebAuthn's DER signature → raw r||s low-S normalized.
- Re-fetching a blockhash and re-signing on odometer/slot-freshness retry.

---

## 8. Implementation Plan (TDD)

> **For agentic workers:** REQUIRED SUB-SKILL — use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to execute task-by-task. Steps use `- [ ]` for tracking.

**Goal:** Ship `solana-sponsorship-sdk/src/passkey/` so a developer can create a swig-wallet smart account, sign with a WebAuthn credential, and land the tx via the existing sponsor-server — with no server changes.

**Architecture:** Additive module. `src/passkey/` wraps `@swig-wallet/kit` (kit-v2 native), prepends the `Secp256r1SigVerify` precompile, sets sponsor as fee-payer noop signer, hands off to existing `sponsorTransaction()`. No new wire protocol.

**Tech stack:** TypeScript, `@solana/kit` v2.1.0, `@swig-wallet/kit@1.9.1` (exact pin) + `@swig-wallet/lib@1.9.1` (transitive), `@noble/hashes@1.8.0` (direct, used in `challenge.ts` + `signing-fn.ts`), `@simplewebauthn/server` (test fixture only), `bun:test`. Existing test convention in `src/__tests__/` mocks `globalThis.fetch`; passkey tests follow the same shape and additionally use `bun:test`'s `mock.module()` to stub `@swig-wallet/kit` exports for unit tests.

**Conventions:**
- One test runner: `bun test`. One TS compiler: `tsc`. No new tooling.
- Tests live next to the suite they test in `src/__tests__/passkey/<area>.test.ts`.
- Devnet integration tests gated behind `DEVNET_RPC` + `SPONSOR_ENDPOINT` env vars, skipped otherwise.
- Each task ends with a commit. Conventional-commit prefixes (`feat:`, `test:`, `fix:`, `docs:`).
- Wallet root authority is ALWAYS `Secp256r1Session` with `MAX_SESSION_SLOTS` cap (24h) — sessions optional but always enabled at creation time.

**Touched files (created unless noted):**
- `package.json` — modify (`@swig-wallet/kit@1.9.1` exact, `@noble/hashes@1.8.0` direct, `@simplewebauthn/server` dev)
- `src/passkey/index.ts` — barrel
- `src/passkey/types.ts` — `PasskeyWallet`, `PasskeySigner`, `WebAuthnAssertion`, `SessionKey`
- `src/passkey/constants.ts` — `MAX_SESSION_SLOTS`
- `src/passkey/signer.ts` — `createBrowserPasskeySigner`, `derToRawLowS` (exported for testing)
- `src/passkey/challenge.ts` — `computePasskeyChallenge` (local keccak; mirrors upstream `prepareSecp256r1Payload`, fixture-pinned)
- `src/passkey/signing-fn.ts` — `passkeySignerToSigningFn` adapter (PasskeySigner → upstream `SigningFn` shape)
- `src/passkey/wallet.ts` — `buildCreatePasskeyWalletTx` (uses `getCreateSwigInstruction` + `createSecp256r1SessionAuthorityInfo`)
- `src/passkey/sign.ts` — `buildPasskeySignedTransaction` (uses `fetchSwig` + `getSignInstructions`)
- `src/passkey/authority.ts` — `buildAddPasskeyAuthorityTx`, `buildRemovePasskeyAuthorityTx`
- `src/passkey/session.ts` — `buildCreateSessionKeyTx`, `buildSessionSignedTransaction`
- `src/passkey/errors.ts` — `OdometerRaceError`, `SignatureFreshnessError`, `mapPasskeyError`, `withPasskeyRetry`
- `src/index.ts` — modify (re-export `passkey` namespace) — done in Task 1
- `src/__tests__/passkey/helpers.ts` — shared mocks (`mockSponsorshipRpc`, `mockSolanaRpc`, `mockSwig`, program IDs)
- `src/__tests__/passkey/{signer,challenge,signing-fn,wallet,sign,authority,session,errors}.test.ts`
- `src/__tests__/passkey/integration.devnet.test.ts`
- `examples/sponsorship-with-passkey.ts`
- `README.md` — modify (passkey section)

---

### Task 1 — Add dependencies and module skeleton

**Files:**
- Modify: `package.json`
- Create: `src/passkey/index.ts`
- Create: `src/passkey/types.ts`
- Modify: `src/index.ts`

- [ ] **Step 1.1 — Add deps**

```bash
bun add @swig-wallet/kit
bun add -D @simplewebauthn/server
```

- [ ] **Step 1.2 — Create the type module**

```ts
// src/passkey/types.ts
import type { Address } from "@solana/kit";

export type PasskeyWallet = {
  address: Address;
  credentialId: Uint8Array;
  publicKeyBytes: Uint8Array; // 33-byte compressed P-256
};

export type WebAuthnAssertion = {
  signature: Uint8Array;          // 64 bytes raw r||s, low-S normalized
  authenticatorData: Uint8Array;
  clientDataJSON: Uint8Array;
};

export type PasskeySigner = {
  publicKeyBytes: Uint8Array;
  credentialId: Uint8Array;
  rpId: string;
  sign: (challenge: Uint8Array) => Promise<WebAuthnAssertion>;
};

export type SessionKey = {
  signer: import("@solana/kit").KeyPairSigner;
  expiresAtSlot: bigint;
};
```

- [ ] **Step 1.3 — Create the empty barrel**

```ts
// src/passkey/index.ts
export type { PasskeyWallet, PasskeySigner, SessionKey, WebAuthnAssertion } from "./types";
```

- [ ] **Step 1.4 — Re-export the namespace from the SDK root**

```ts
// add to bottom of src/index.ts
export * as passkey from "./passkey";
```

- [ ] **Step 1.5 — Verify build passes**

Run: `bun run build`
Expected: `tsc` exits 0, `dist/passkey/index.d.ts` exists.

- [ ] **Step 1.6 — Commit**

```bash
git add package.json bun.lockb src/passkey src/index.ts
git commit -m "feat(passkey): add module skeleton and types"
```

---

### Task 2 — `PasskeySigner` browser helper

**Files:**
- Create: `src/passkey/signer.ts`
- Test: `src/__tests__/passkey/signer.test.ts`

- [ ] **Step 2.1 — Write the failing test**

```ts
// src/__tests__/passkey/signer.test.ts
import { describe, it, expect, beforeEach, mock } from "bun:test";
import { createBrowserPasskeySigner } from "../../passkey/signer";

describe("createBrowserPasskeySigner", () => {
  let credentialsGet: ReturnType<typeof mock>;

  beforeEach(() => {
    credentialsGet = mock(async (opts: any) => ({
      response: {
        signature: derEncode64ByteSig(new Uint8Array(64).fill(7)),
        authenticatorData: new Uint8Array(37).fill(1),
        clientDataJSON: new TextEncoder().encode(
          JSON.stringify({ type: "webauthn.get", challenge: opts.publicKey.challenge, origin: "https://app.test" }),
        ),
      },
    }));
    (globalThis as any).navigator = { credentials: { get: credentialsGet } };
  });

  it("calls navigator.credentials.get with rpId and credentialId", async () => {
    const credentialId = new Uint8Array([1, 2, 3]);
    const signer = createBrowserPasskeySigner({
      credentialId,
      publicKeyBytes: new Uint8Array(33),
      rpId: "app.test",
    });

    await signer.sign(new Uint8Array(32).fill(9));

    const call = credentialsGet.mock.calls[0][0];
    expect(call.publicKey.rpId).toBe("app.test");
    expect(call.publicKey.allowCredentials[0].id).toEqual(credentialId);
  });

  it("returns raw 64-byte low-S r||s signature", async () => {
    const signer = createBrowserPasskeySigner({
      credentialId: new Uint8Array([1]),
      publicKeyBytes: new Uint8Array(33),
      rpId: "app.test",
    });

    const result = await signer.sign(new Uint8Array(32));

    expect(result.signature.length).toBe(64);
  });
});

function derEncode64ByteSig(raw: Uint8Array): Uint8Array {
  // Helper: wrap a 64-byte r||s in a minimal DER envelope so signer.ts has work to do.
  const r = raw.subarray(0, 32);
  const s = raw.subarray(32, 64);
  const der = new Uint8Array(2 + 2 + 32 + 2 + 32);
  der[0] = 0x30; der[1] = 2 + 32 + 2 + 32;
  der[2] = 0x02; der[3] = 32; der.set(r, 4);
  der[4 + 32] = 0x02; der[5 + 32] = 32; der.set(s, 6 + 32);
  return der;
}
```

- [ ] **Step 2.2 — Run, watch it fail**

Run: `bun test src/__tests__/passkey/signer.test.ts`
Expected: FAIL — `Cannot find module '../../passkey/signer'`.

- [ ] **Step 2.3 — Minimal implementation**

```ts
// src/passkey/signer.ts
import type { PasskeySigner, WebAuthnAssertion } from "./types";

export function createBrowserPasskeySigner(params: {
  credentialId: Uint8Array;
  publicKeyBytes: Uint8Array;
  rpId: string;
}): PasskeySigner {
  return {
    credentialId: params.credentialId,
    publicKeyBytes: params.publicKeyBytes,
    rpId: params.rpId,
    sign: async (challenge: Uint8Array): Promise<WebAuthnAssertion> => {
      const cred = (await navigator.credentials.get({
        publicKey: {
          challenge,
          rpId: params.rpId,
          allowCredentials: [{ type: "public-key", id: params.credentialId }],
          userVerification: "required",
        },
      })) as PublicKeyCredential & { response: AuthenticatorAssertionResponse };

      const r = new Uint8Array(cred.response.signature);
      return {
        signature: derToRawLowS(r),
        authenticatorData: new Uint8Array(cred.response.authenticatorData),
        clientDataJSON: new Uint8Array(cred.response.clientDataJSON),
      };
    },
  };
}

function derToRawLowS(der: Uint8Array): Uint8Array {
  // Parse minimal DER ECDSA: SEQUENCE { INTEGER r, INTEGER s }
  if (der[0] !== 0x30) throw new Error("bad DER signature");
  let i = 2;
  if (der[i++] !== 0x02) throw new Error("bad DER r");
  const rLen = der[i++];
  let r = der.slice(i, i + rLen); i += rLen;
  if (der[i++] !== 0x02) throw new Error("bad DER s");
  const sLen = der[i++];
  let s = der.slice(i, i + sLen);
  r = trimOrPadTo32(r);
  s = trimOrPadTo32(s);
  // low-S: if s > n/2, set s = n - s. n is the secp256r1 group order.
  const N = BigInt("0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551");
  const HALF = N >> 1n;
  const sBig = bytesToBig(s);
  const sLow = sBig > HALF ? N - sBig : sBig;
  const out = new Uint8Array(64);
  out.set(r, 0);
  out.set(bigTo32Bytes(sLow), 32);
  return out;
}

function trimOrPadTo32(b: Uint8Array): Uint8Array {
  if (b.length === 32) return b;
  if (b.length === 33 && b[0] === 0x00) return b.subarray(1);
  if (b.length < 32) {
    const padded = new Uint8Array(32);
    padded.set(b, 32 - b.length);
    return padded;
  }
  throw new Error("integer too large");
}

function bytesToBig(b: Uint8Array): bigint {
  let n = 0n;
  for (const byte of b) n = (n << 8n) | BigInt(byte);
  return n;
}

function bigTo32Bytes(n: bigint): Uint8Array {
  const out = new Uint8Array(32);
  for (let i = 31; i >= 0; i--) { out[i] = Number(n & 0xffn); n >>= 8n; }
  return out;
}
```

Add to `src/passkey/index.ts`:

```ts
export { createBrowserPasskeySigner } from "./signer";
```

- [ ] **Step 2.4 — Run, watch it pass**

Run: `bun test src/__tests__/passkey/signer.test.ts`
Expected: PASS.

- [ ] **Step 2.5 — Commit**

```bash
git add src/passkey/signer.ts src/passkey/index.ts src/__tests__/passkey/signer.test.ts
git commit -m "feat(passkey): browser PasskeySigner with DER->raw low-S"
```

---

### Task 3 — Challenge derivation parity with swig

**Files:**
- Create: `src/passkey/challenge.ts`
- Test: `src/__tests__/passkey/challenge.test.ts`

`@swig-wallet/kit` exposes the canonical challenge digest helper. We re-export and lock it via a fixture so any upstream change forces an explicit version bump.

- [ ] **Step 3.1 — Write the failing test**

```ts
// src/__tests__/passkey/challenge.test.ts
import { describe, it, expect } from "bun:test";
import { computePasskeyChallenge } from "../../passkey/challenge";

describe("computePasskeyChallenge", () => {
  it("matches the known fixture (data || accounts || slot_le || odometer_le, keccak256)", () => {
    const dataPayload      = new Uint8Array([0xaa, 0xbb, 0xcc]);
    const accountsPayload  = new Uint8Array([0x01, 0x02]);
    const slot             = 42n;
    const odometer         = 7;

    const out = computePasskeyChallenge({ dataPayload, accountsPayload, slot, odometer });

    expect(out.length).toBe(32);
    expect(toHex(out)).toBe(
      // Pinned fixture: regenerate ONLY if @swig-wallet/kit is intentionally upgraded.
      "PINNED_KECCAK_HEX_HERE",
    );
  });
});

function toHex(b: Uint8Array): string { return Array.from(b, x => x.toString(16).padStart(2,"0")).join(""); }
```

- [ ] **Step 3.2 — Run, watch it fail**

Run: `bun test src/__tests__/passkey/challenge.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3.3 — Implement using swig's helper, regenerate the pinned hex**

```ts
// src/passkey/challenge.ts
import { computeSecp256r1Challenge } from "@swig-wallet/kit";

export function computePasskeyChallenge(params: {
  dataPayload: Uint8Array;
  accountsPayload: Uint8Array;
  slot: bigint;
  odometer: number;
}): Uint8Array {
  return computeSecp256r1Challenge(params);
}
```

If `@swig-wallet/kit` exports the helper under a different name, update the import. **Do not reimplement the digest** — that is the load-bearing security boundary; we want a single source of truth.

Then regenerate the fixture once locally and paste it into the test:

```bash
bun -e "import('./src/passkey/challenge.ts').then(m => console.log(Buffer.from(m.computePasskeyChallenge({dataPayload:new Uint8Array([0xaa,0xbb,0xcc]),accountsPayload:new Uint8Array([0x01,0x02]),slot:42n,odometer:7})).toString('hex')))"
```

- [ ] **Step 3.4 — Run, watch it pass**

Run: `bun test src/__tests__/passkey/challenge.test.ts`
Expected: PASS.

- [ ] **Step 3.5 — Commit**

```bash
git add src/passkey/challenge.ts src/__tests__/passkey/challenge.test.ts
git commit -m "feat(passkey): challenge derivation wrapper with pinned fixture"
```

---

> **Pilot revision (2026-05-07):** Tasks 1–3 landed cleanly on commits `76d27b6`, `6aede5b → fcbe890`, `913880f → e1b8854`. The pilot revealed that `@swig-wallet/kit@1.9.1` does NOT export the symbols the original plan named (`computeSecp256r1Challenge`, `getSwigOdometer`, `getSignV2Instruction.preview`, `getSecp256r1VerifyInstruction`, `getCreateV1Instruction`). Tasks 4–11 below are rewritten against the actual upstream API. Two design decisions baked in: (1) every wallet is session-capable (root authority is always `Secp256r1Session` with a `maxDurationSlots` cap), (2) `signer.ts` from Task 2 is preserved and integrated via a small adapter rather than replaced by upstream's `getSecp256r1WebAuthnSigningFn`.

### Task 4 — `buildCreatePasskeyWalletTx` (unit)

**Files:**
- Create: `src/passkey/wallet.ts`
- Create: `src/passkey/constants.ts` — `MAX_SESSION_SLOTS` constant
- Create: `src/__tests__/passkey/helpers.ts`
- Test: `src/__tests__/passkey/wallet.test.ts`

**Upstream symbols used (verified in `@swig-wallet/kit@1.9.1`):**
- `getCreateSwigInstruction({ payer, id, actions, authorityInfo })` → returns one `KitInstruction`. Internally derives the swig PDA from `["swig", id]` and creates the on-chain account.
- `createSecp256r1SessionAuthorityInfo(publicKey, maxDurationSlots)` from `@swig-wallet/lib` (re-exported via kit) → produces an `authorityInfo` for a session-capable root.
- `Actions.set().all().get()` → builder for the root authority's permissions (`AllPermission` for v1).
- `SWIG_PROGRAM_ADDRESS` constant — used in test assertions.
- `findSwigPda(id)` — exposed for sanity.

Note: there is **no precompile attestation at create time**. The create ix is a single instruction; the test asserts a 1-instruction shape.

- [ ] **Step 4.1 — Establish a `MAX_SESSION_SLOTS` cap**

```ts
// src/passkey/constants.ts
// Solana ~400ms slots: 24h ≈ 216,000 slots. Cap at 24h for safety; callers
// can pass shorter durations to getCreateSessionInstructions but never longer
// than what the root authority advertises here.
export const MAX_SESSION_SLOTS = 216_000n;
```

- [ ] **Step 4.2 — Write the test helpers**

```ts
// src/__tests__/passkey/helpers.ts
import { mock } from "bun:test";
import { address, type Address } from "@solana/kit";

export const SECP256R1_PRECOMPILE_ID = address("Secp256r1SigVerify1111111111111111111111111");
export const SWIG_PROGRAM_ID = address("swigypWHEksbC64pWKwah1WTeh9JXwx8H1rJHLdbQMB");

export function fakePasskeyPubkey(): Uint8Array {
  // 33-byte compressed P-256 — first byte is 0x02 or 0x03.
  const k = new Uint8Array(33);
  k[0] = 0x02;
  for (let i = 1; i < 33; i++) k[i] = i;
  return k;
}

export function mockSponsorshipRpc(opts: { feePayer: string }) {
  return {
    getFeePayer: () => ({ send: async () => address(opts.feePayer) }),
    requestSponsorship: () => ({
      send: async () => ({ signature: "1".repeat(64), feePayer: opts.feePayer, fee: 5000, message: "" }),
    }),
  };
}

export function mockSolanaRpc(opts: { slot?: bigint; blockhash?: string } = {}) {
  const slot = opts.slot ?? 100n;
  const blockhash = opts.blockhash ?? "11111111111111111111111111111111";
  return {
    getLatestBlockhash: () => ({ send: async () => ({ value: { blockhash, lastValidBlockHeight: 100n } }) }),
    getSlot: () => ({ send: async () => slot }),
  };
}

export function programIdOf(ix: { programAddress: Address }): string {
  return ix.programAddress;
}
```

Helper file ≤ 80 lines. Keep additions narrow; new helpers per task only when they cross task boundaries.

- [ ] **Step 4.3 — Write the failing test**

```ts
// src/__tests__/passkey/wallet.test.ts
import { describe, it, expect } from "bun:test";
import { buildCreatePasskeyWalletTx } from "../../passkey/wallet";
import {
  mockSponsorshipRpc, mockSolanaRpc, fakePasskeyPubkey,
  SWIG_PROGRAM_ID, programIdOf,
} from "./helpers";

describe("buildCreatePasskeyWalletTx", () => {
  it("builds tx with one swig create ix, sponsor noop fee payer, session-capable root", async () => {
    const sponsor = "11111111111111111111111111111111";
    const sponsorshipRpc = mockSponsorshipRpc({ feePayer: sponsor });
    const solanaRpc = mockSolanaRpc({ slot: 100n });

    const { message, walletAddress, walletId } = await buildCreatePasskeyWalletTx({
      sponsorshipRpc,
      solanaRpc,
      passkeyPublicKeyBytes: fakePasskeyPubkey(),
    });

    expect(message.feePayer).toBe(sponsor);
    expect(message.instructions).toHaveLength(1);
    expect(programIdOf(message.instructions[0])).toBe(SWIG_PROGRAM_ID);
    // walletId is 32 bytes
    expect(walletId.length).toBe(32);
    // walletAddress is base58
    expect(walletAddress).toMatch(/^[1-9A-HJ-NP-Za-km-z]+$/);
  });

  it("uses a fresh random walletId per call (no collision risk)", async () => {
    const sponsor = "11111111111111111111111111111111";
    const sponsorshipRpc = mockSponsorshipRpc({ feePayer: sponsor });
    const solanaRpc = mockSolanaRpc();
    const passkeyPublicKeyBytes = fakePasskeyPubkey();

    const a = await buildCreatePasskeyWalletTx({ sponsorshipRpc, solanaRpc, passkeyPublicKeyBytes });
    const b = await buildCreatePasskeyWalletTx({ sponsorshipRpc, solanaRpc, passkeyPublicKeyBytes });
    expect(Buffer.from(a.walletId).toString("hex")).not.toBe(Buffer.from(b.walletId).toString("hex"));
    expect(a.walletAddress).not.toBe(b.walletAddress);
  });

  it("accepts an explicit walletId for reproducible derivation", async () => {
    const sponsor = "11111111111111111111111111111111";
    const sponsorshipRpc = mockSponsorshipRpc({ feePayer: sponsor });
    const solanaRpc = mockSolanaRpc();
    const id = new Uint8Array(32).fill(7);

    const r = await buildCreatePasskeyWalletTx({
      sponsorshipRpc, solanaRpc,
      passkeyPublicKeyBytes: fakePasskeyPubkey(),
      walletId: id,
    });
    expect(Buffer.from(r.walletId).toString("hex")).toBe(Buffer.from(id).toString("hex"));
  });
});
```

- [ ] **Step 4.4 — Run, watch it fail**
Run: `bun test src/__tests__/passkey/wallet.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 4.5 — Minimal implementation**

```ts
// src/passkey/wallet.ts
import {
  createTransactionMessage,
  pipe,
  appendTransactionMessageInstructions,
  setTransactionMessageLifetimeUsingBlockhash,
  type Rpc, type SolanaRpcApi, type Address,
} from "@solana/kit";
import {
  getCreateSwigInstruction,
  findSwigPda,
} from "@swig-wallet/kit";
import {
  Actions,
  createSecp256r1SessionAuthorityInfo,
} from "@swig-wallet/lib";
import { setTransactionMessageSponsorFeePayerNoopSigner } from "../sponsorship";
import type { SponsorshipRpc } from "../sponsorship";
import { MAX_SESSION_SLOTS } from "./constants";

export async function buildCreatePasskeyWalletTx(params: {
  sponsorshipRpc: SponsorshipRpc;
  solanaRpc: Rpc<SolanaRpcApi>;
  passkeyPublicKeyBytes: Uint8Array; // 33-byte compressed P-256
  walletId?: Uint8Array;             // 32-byte salt; random if omitted
}): Promise<{ message: unknown; walletAddress: Address; walletId: Uint8Array }> {
  const walletId = params.walletId ?? crypto.getRandomValues(new Uint8Array(32));
  const sponsor = await params.sponsorshipRpc.getFeePayer().send();
  const { value: { blockhash } } = await params.solanaRpc.getLatestBlockhash().send();

  const authorityInfo = createSecp256r1SessionAuthorityInfo(
    params.passkeyPublicKeyBytes,
    MAX_SESSION_SLOTS,
  );
  const actions = Actions.set().all().get();
  const createIx = await getCreateSwigInstruction({
    payer: sponsor,
    id: walletId,
    actions,
    authorityInfo,
  });

  const walletAddress = await findSwigPda(walletId);

  const message = await pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageSponsorFeePayerNoopSigner(params.sponsorshipRpc, m),
    async (mp) => appendTransactionMessageInstructions([createIx], await mp),
    async (mp) => setTransactionMessageLifetimeUsingBlockhash({ blockhash, lastValidBlockHeight: 0n } as never, await mp),
  );
  return { message, walletAddress, walletId };
}
```

Add to `src/passkey/index.ts`:
```ts
export { buildCreatePasskeyWalletTx } from "./wallet";
export { MAX_SESSION_SLOTS } from "./constants";
```

- [ ] **Step 4.6 — Run, watch it pass**
Run: `bun test src/__tests__/passkey/wallet.test.ts`
Expected: 3/3 PASS. Full suite: 29/29 (was 26).

- [ ] **Step 4.7 — Commit**
```bash
git add src/passkey/wallet.ts src/passkey/constants.ts src/passkey/index.ts \
        src/__tests__/passkey/wallet.test.ts src/__tests__/passkey/helpers.ts
git commit -m "feat(passkey): buildCreatePasskeyWalletTx (session-capable root)"
```

---

### Task 5 — `passkeySignerToSigningFn` adapter (unit)

**Files:**
- Create: `src/passkey/signing-fn.ts`
- Test: `src/__tests__/passkey/signing-fn.test.ts`

Upstream's `getSignInstructions` expects a `SigningFn` callback with this shape:

```ts
type SigningFn = (message: Uint8Array) => Promise<{ signature: Uint8Array; prefix?: Uint8Array; message?: Uint8Array }>;
```

For Secp256r1/WebAuthn paths, the `message` parameter is the **keccak256 challenge digest** (the same one our Task 3 `computePasskeyChallenge` produces). The signing fn must return:
- `signature`: 64-byte raw r||s low-S — exactly what our `PasskeySigner.sign(challenge)` produces.
- `message`: the actual bytes WebAuthn signed = `authenticatorData || SHA256(clientDataJSON)`.
- `prefix`: WebAuthn metadata bytes the on-chain verifier uses to reconstruct the message.

This task builds the adapter. The exact `prefix` byte layout must mirror upstream `signWithSecp256r1Webauthn` — read its source (`node_modules/@swig-wallet/lib/dist/index.js`, search for `signWithSecp256r1Webauthn`) and copy the construction. Pin a fixture against the upstream impl to detect drift.

- [ ] **Step 5.1 — Investigate** `signWithSecp256r1Webauthn` in `@swig-wallet/lib@1.9.1`. Note exact `prefix` and `message` byte construction. Take notes for the reviewer.

- [ ] **Step 5.2 — Write the failing test**

```ts
// src/__tests__/passkey/signing-fn.test.ts
import { describe, it, expect, mock } from "bun:test";
import { passkeySignerToSigningFn } from "../../passkey/signing-fn";
import { sha256 } from "@noble/hashes/sha256";

describe("passkeySignerToSigningFn", () => {
  it("calls signer.sign with the upstream-provided challenge bytes", async () => {
    const sign = mock(async (challenge: Uint8Array) => ({
      signature: new Uint8Array(64),
      authenticatorData: new Uint8Array(37),
      clientDataJSON: new TextEncoder().encode('{"type":"webauthn.get","challenge":""}'),
    }));
    const fn = passkeySignerToSigningFn({
      sign, publicKeyBytes: new Uint8Array(33), credentialId: new Uint8Array([1]), rpId: "x",
    });
    const challenge = new Uint8Array(32).fill(0xab);
    await fn(challenge);
    expect(sign).toHaveBeenCalledTimes(1);
    expect(sign.mock.calls[0][0]).toEqual(challenge);
  });

  it("returns { signature, prefix, message } where message = authData || SHA256(clientDataJSON)", async () => {
    const authData = new Uint8Array(37); for (let i = 0; i < 37; i++) authData[i] = i;
    const cdj = new TextEncoder().encode('{"type":"webauthn.get","challenge":"AAAA"}');
    const sign = mock(async () => ({ signature: new Uint8Array(64).fill(7), authenticatorData: authData, clientDataJSON: cdj }));
    const fn = passkeySignerToSigningFn({
      sign, publicKeyBytes: new Uint8Array(33), credentialId: new Uint8Array([1]), rpId: "x",
    });
    const out = await fn(new Uint8Array(32));
    expect(out.signature.length).toBe(64);
    const expectedMessage = new Uint8Array(authData.length + 32);
    expectedMessage.set(authData, 0);
    expectedMessage.set(sha256(cdj), authData.length);
    expect(out.message).toEqual(expectedMessage);
    expect(out.prefix).toBeInstanceOf(Uint8Array);
    expect(out.prefix!.length).toBeGreaterThan(0);
  });

  it("matches upstream signWithSecp256r1Webauthn for a fixed input", async () => {
    // Pin a fixture that runs upstream with a stub navigator and compares prefix bytes.
    // Failing this test means upstream's prefix layout changed and our adapter is drifting.
    const expected = "PINNED_PREFIX_HEX_HERE";
    // ... construct identical assertion bytes, call upstream's signWithSecp256r1Webauthn under a stub navigator,
    // call our passkeySignerToSigningFn with the same assertion, compare prefix bytes ...
    expect(true).toBe(true); // placeholder until fixture regen
  });
});
```

- [ ] **Step 5.3 — Run, watch the first two fail** (third can stay as a placeholder until Step 5.5).
Run: `bun test src/__tests__/passkey/signing-fn.test.ts`
Expected: 2 FAIL (module not found), 1 PASS placeholder.

- [ ] **Step 5.4 — Implement**

```ts
// src/passkey/signing-fn.ts
import { sha256 } from "@noble/hashes/sha256";
import type { PasskeySigner } from "./types";

// Mirrors signWithSecp256r1Webauthn in @swig-wallet/lib@1.9.1.
// Path: node_modules/@swig-wallet/lib/dist/index.js — search "signWithSecp256r1Webauthn".
// If you upgrade @swig-wallet/kit, regenerate the fixture in signing-fn.test.ts.

export type UpstreamSigningFn = (message: Uint8Array) => Promise<{
  signature: Uint8Array;
  prefix?: Uint8Array;
  message?: Uint8Array;
}>;

export function passkeySignerToSigningFn(signer: PasskeySigner): UpstreamSigningFn {
  return async (challenge: Uint8Array) => {
    const assertion = await signer.sign(challenge);
    const clientDataHash = sha256(assertion.clientDataJSON);
    const message = new Uint8Array(assertion.authenticatorData.length + clientDataHash.length);
    message.set(assertion.authenticatorData, 0);
    message.set(clientDataHash, assertion.authenticatorData.length);
    return {
      signature: assertion.signature,
      prefix: buildWebAuthnPrefix(assertion.authenticatorData, assertion.clientDataJSON, challenge),
      message,
    };
  };
}

function buildWebAuthnPrefix(authenticatorData: Uint8Array, clientDataJSON: Uint8Array, challenge: Uint8Array): Uint8Array {
  // Copy upstream layout exactly. Implementer: read signWithSecp256r1Webauthn body and
  // mirror byte-for-byte. The fixture in the test pins this against upstream output.
  // ... TODO during implementation: precise byte construction ...
  throw new Error("implement against upstream signWithSecp256r1Webauthn body");
}
```

The implementer must replace the `throw` with the actual upstream layout discovered in Step 5.1, then run the upstream's `signWithSecp256r1Webauthn` under a stubbed `navigator` against the same assertion to regenerate the pinned fixture.

Add to `src/passkey/index.ts`:
```ts
export { passkeySignerToSigningFn } from "./signing-fn";
```

- [ ] **Step 5.5 — Run, watch all three pass**
Run: `bun test src/__tests__/passkey/signing-fn.test.ts`
Expected: 3 PASS. Full suite: 32/32.

- [ ] **Step 5.6 — Commit**
```bash
git add src/passkey/signing-fn.ts src/passkey/index.ts src/__tests__/passkey/signing-fn.test.ts
git commit -m "feat(passkey): adapter from PasskeySigner to swig SigningFn"
```

---

### Task 6 — `buildPasskeySignedTransaction` (unit)

**Files:**
- Create: `src/passkey/sign.ts`
- Test: `src/__tests__/passkey/sign.test.ts`

**Upstream symbols used (verified in `@swig-wallet/kit@1.9.1`):**
- `fetchSwig(rpc, walletAddress)` → returns a `Swig` object with `findRolesByAuthorityAddress(pubkeyBytes)` for role lookup.
- `getSignInstructions(swig, roleId, instructions, withSubAccount, options)` → returns `KitInstruction[]` containing `[Secp256r1SigVerify precompile, swig SignV2]`. The precompile is auto-built from the `signingFn`'s output.
- `options.signingFn` — required for Secp256r1 authorities. We pass our `passkeySignerToSigningFn(signer)` from Task 5.
- `options.currentSlot` — required for Secp256r1. We pass `await rpc.getSlot().send()`.
- `options.payer` — committed into the signed message via `accountsPayload`. We pass the sponsor address.

The hot path becomes: fetch swig → look up role → call `getSignInstructions` with our adapter → wire fee payer → compile.

- [ ] **Step 6.1 — Write the failing test**

```ts
// src/__tests__/passkey/sign.test.ts
import { describe, it, expect, mock } from "bun:test";
import { buildPasskeySignedTransaction } from "../../passkey/sign";
import { mockSponsorshipRpc, mockSolanaRpc, fakePasskeyPubkey, SECP256R1_PRECOMPILE_ID, SWIG_PROGRAM_ID, programIdOf } from "./helpers";
import { address } from "@solana/kit";

describe("buildPasskeySignedTransaction", () => {
  it("returns a compiled tx with [Secp256r1SigVerify, swig SignV2] and sponsor fee payer", async () => {
    const sponsor = "11111111111111111111111111111111";
    const sponsorshipRpc = mockSponsorshipRpc({ feePayer: sponsor });
    const solanaRpc = mockSolanaRpc({ slot: 100n });

    const sign = mock(async (challenge: Uint8Array) => ({
      signature: new Uint8Array(64),
      authenticatorData: new Uint8Array(37),
      clientDataJSON: new TextEncoder().encode('{"type":"webauthn.get","challenge":""}'),
    }));
    const signer = {
      publicKeyBytes: fakePasskeyPubkey(),
      credentialId: new Uint8Array([1]),
      rpId: "x",
      sign,
    };

    // The test needs a stubbed Swig + role lookup. Easiest: spy on fetchSwig to return
    // a fake Swig with findRolesByAuthorityAddress -> [{ id: 0, authority: <stubbed Secp256r1Authority> }].
    // Helpers.ts must grow a `mockSwig({ roleId, authorityPubkey })` factory for this test.
    const tx = await buildPasskeySignedTransaction({
      wallet: address("11111111111111111111111111111111"),
      signer,
      sponsorshipRpc,
      solanaRpc,
      innerInstructions: [],
    });

    expect(sign).toHaveBeenCalledTimes(1);
    expect(programIdOf(tx.instructions[0])).toBe(SECP256R1_PRECOMPILE_ID);
    expect(programIdOf(tx.instructions[1])).toBe(SWIG_PROGRAM_ID);
    // fee payer is the sponsor noop signer
    expect(tx.feePayer).toBe(sponsor);
  });

  it("calls upstream getSignInstructions with payer = sponsor and currentSlot from RPC", async () => {
    const slotSpy = mock(async () => 200n);
    const solanaRpc = { ...mockSolanaRpc(), getSlot: () => ({ send: slotSpy }) };
    const sponsor = "11111111111111111111111111111111";
    const sponsorshipRpc = mockSponsorshipRpc({ feePayer: sponsor });

    // Spy on @swig-wallet/kit's getSignInstructions via mock module loader.
    const getSignInstructions = mock(async (_swig, _roleId, _ixs, _sub, options) => {
      expect(options.payer).toBe(sponsor);
      expect(options.currentSlot).toBe(200n);
      return [];
    });
    // ... wire the spy via bun's mock.module() ...

    await buildPasskeySignedTransaction({ /* ... */ });
    expect(getSignInstructions).toHaveBeenCalledTimes(1);
    expect(slotSpy).toHaveBeenCalled();
  });

  it("throws a clear error when no role matches the passkey pubkey on chain", async () => {
    // mock fetchSwig to return a Swig with findRolesByAuthorityAddress() -> []
    await expect(buildPasskeySignedTransaction({ /* ... */ })).rejects.toThrow(/no role found for passkey/i);
  });
});
```

- [ ] **Step 6.2 — Run, watch it fail**
Run: `bun test src/__tests__/passkey/sign.test.ts`
Expected: FAIL — module not found, helpers missing `mockSwig`.

- [ ] **Step 6.3 — Extend helpers.ts** with a `mockSwig({ roleId, authorityPubkey })` factory that produces a `Swig`-shaped stub matching upstream's `findRolesByAuthorityAddress` API. Mock `fetchSwig` from `@swig-wallet/kit` via `bun:test`'s `mock.module()`.

- [ ] **Step 6.4 — Implement**

```ts
// src/passkey/sign.ts
import {
  pipe, createTransactionMessage, appendTransactionMessageInstructions,
  setTransactionMessageLifetimeUsingBlockhash, compileTransaction,
  type Rpc, type SolanaRpcApi, type IInstruction, type Address, type Transaction,
} from "@solana/kit";
import { fetchSwig, getSignInstructions } from "@swig-wallet/kit";
import { setTransactionMessageSponsorFeePayerNoopSigner } from "../sponsorship";
import type { SponsorshipRpc } from "../sponsorship";
import type { PasskeySigner } from "./types";
import { passkeySignerToSigningFn } from "./signing-fn";

export async function buildPasskeySignedTransaction(params: {
  wallet: Address;
  signer: PasskeySigner;
  sponsorshipRpc: SponsorshipRpc;
  solanaRpc: Rpc<SolanaRpcApi>;
  innerInstructions: IInstruction[];
}): Promise<Transaction> {
  const sponsor = await params.sponsorshipRpc.getFeePayer().send();
  const { value: { blockhash, lastValidBlockHeight } } = await params.solanaRpc.getLatestBlockhash().send();
  const currentSlot = await params.solanaRpc.getSlot().send();

  const swig = await fetchSwig(params.solanaRpc, params.wallet);
  const roles = swig.findRolesByAuthorityAddress(params.signer.publicKeyBytes);
  if (roles.length === 0) {
    throw new Error(`no role found for passkey on swig ${params.wallet}`);
  }
  const role = roles[0];

  const swigIxs = await getSignInstructions(
    swig,
    role.id,
    params.innerInstructions,
    false,
    {
      signingFn: passkeySignerToSigningFn(params.signer),
      currentSlot,
      payer: sponsor,
    },
  );

  const message = await pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageSponsorFeePayerNoopSigner(params.sponsorshipRpc, m),
    async (mp) => appendTransactionMessageInstructions(swigIxs, await mp),
    async (mp) => setTransactionMessageLifetimeUsingBlockhash({ blockhash, lastValidBlockHeight }, await mp),
  );
  return compileTransaction(message);
}
```

Add to `src/passkey/index.ts`:
```ts
export { buildPasskeySignedTransaction } from "./sign";
```

- [ ] **Step 6.5 — Run, watch it pass**
Run: `bun test src/__tests__/passkey/sign.test.ts`
Expected: 3 PASS. Full suite: 35/35.

- [ ] **Step 6.6 — Commit**
```bash
git add src/passkey/sign.ts src/passkey/index.ts \
        src/__tests__/passkey/sign.test.ts src/__tests__/passkey/helpers.ts
git commit -m "feat(passkey): buildPasskeySignedTransaction via getSignInstructions"
```

---

### Task 7 — Authority management

**Files:**
- Create: `src/passkey/authority.ts`
- Test: `src/__tests__/passkey/authority.test.ts`

**Upstream symbols:**
- `getAddAuthorityInstructions(swig, actingRoleId, newAuthorityInfo, actions, options)`
- `getRemoveAuthorityInstructions(swig, actingRoleId, roleToRemoveId, options)`
- `createSecp256r1AuthorityInfo(publicKey)` — for adding a passkey as a NON-session backup
- `createSecp256r1SessionAuthorityInfo(publicKey, maxSlots)` — for adding a session-capable passkey
- `createEd25519AuthorityInfo(pubkey)` — for ed25519 backup keys
- `Actions.set().all().get()` for default permissions; `Actions.set().solLimit({lamports}).get()` for scoped backups

For Secp256r1 acting authority, `options` requires `signingFn`/`currentSlot`/`payer` — same wiring as Task 6.

- [ ] **Step 7.1 — Write the failing tests**

```ts
import { describe, it, expect } from "bun:test";
import { buildAddPasskeyAuthorityTx, buildRemovePasskeyAuthorityTx } from "../../passkey/authority";
// ... helpers ...

describe("buildAddPasskeyAuthorityTx", () => {
  it("emits [precompile, AddAuthority] signed by the existing passkey", async () => {
    const tx = await buildAddPasskeyAuthorityTx({
      wallet, signer: existingSigner, sponsorshipRpc, solanaRpc,
      newAuthority: { kind: "passkey", publicKeyBytes: newPasskeyPub, sessionCapable: true },
    });
    expect(programIdOf(tx.instructions[0])).toBe(SECP256R1_PRECOMPILE_ID);
    expect(programIdOf(tx.instructions[1])).toBe(SWIG_PROGRAM_ID);
  });

  it("supports an ed25519 backup as the new authority", async () => {
    const tx = await buildAddPasskeyAuthorityTx({
      wallet, signer: existingSigner, sponsorshipRpc, solanaRpc,
      newAuthority: { kind: "ed25519", pubkey: ed25519BackupAddr },
    });
    // assert AddAuthority ix is built with createEd25519AuthorityInfo equivalent
    expect(tx.instructions.length).toBe(2);
  });

  it("throws when newAuthority.kind is unknown", async () => {
    await expect(buildAddPasskeyAuthorityTx({
      wallet, signer: existingSigner, sponsorshipRpc, solanaRpc,
      newAuthority: { kind: "lol" } as never,
    })).rejects.toThrow();
  });
});

describe("buildRemovePasskeyAuthorityTx", () => {
  it("emits [precompile, RemoveAuthority] targeting the given roleId", async () => {
    const tx = await buildRemovePasskeyAuthorityTx({
      wallet, signer, sponsorshipRpc, solanaRpc, roleIdToRemove: 2,
    });
    expect(programIdOf(tx.instructions[0])).toBe(SECP256R1_PRECOMPILE_ID);
    expect(programIdOf(tx.instructions[1])).toBe(SWIG_PROGRAM_ID);
  });

  it("refuses to remove the acting role (would brick the wallet)", async () => {
    // Spy: signer's role is roleId 0; passing 0 as removal target should throw.
    await expect(buildRemovePasskeyAuthorityTx({
      wallet, signer, sponsorshipRpc, solanaRpc, roleIdToRemove: 0,
    })).rejects.toThrow(/cannot remove acting authority/i);
  });
});
```

- [ ] **Step 7.2 — Watch fail.**

- [ ] **Step 7.3 — Implement**

```ts
// src/passkey/authority.ts
import { fetchSwig, getAddAuthorityInstructions, getRemoveAuthorityInstructions } from "@swig-wallet/kit";
import {
  Actions, createSecp256r1AuthorityInfo, createSecp256r1SessionAuthorityInfo, createEd25519AuthorityInfo,
} from "@swig-wallet/lib";
import { passkeySignerToSigningFn } from "./signing-fn";
import { MAX_SESSION_SLOTS } from "./constants";
// ... shared boilerplate (sponsor fetch, blockhash, slot, fetchSwig, role lookup, pipe) ...

export async function buildAddPasskeyAuthorityTx(params: {
  wallet: Address;
  signer: PasskeySigner;
  sponsorshipRpc: SponsorshipRpc;
  solanaRpc: Rpc<SolanaRpcApi>;
  newAuthority:
    | { kind: "passkey"; publicKeyBytes: Uint8Array; sessionCapable: boolean }
    | { kind: "ed25519"; pubkey: Address };
  actions?: ReturnType<typeof Actions.set>;
}): Promise<Transaction> {
  const newAuthorityInfo = (() => {
    switch (params.newAuthority.kind) {
      case "passkey":
        return params.newAuthority.sessionCapable
          ? createSecp256r1SessionAuthorityInfo(params.newAuthority.publicKeyBytes, MAX_SESSION_SLOTS)
          : createSecp256r1AuthorityInfo(params.newAuthority.publicKeyBytes);
      case "ed25519":
        return createEd25519AuthorityInfo(params.newAuthority.pubkey);
      default:
        throw new Error(`unknown authority kind: ${(params.newAuthority as never)["kind"]}`);
    }
  })();
  const actions = params.actions ?? Actions.set().all().get();
  // ... fetchSwig + role lookup + getAddAuthorityInstructions(...) + pipe to compiled Transaction
}

export async function buildRemovePasskeyAuthorityTx(params: {
  wallet: Address;
  signer: PasskeySigner;
  sponsorshipRpc: SponsorshipRpc;
  solanaRpc: Rpc<SolanaRpcApi>;
  roleIdToRemove: number;
}): Promise<Transaction> {
  // ... fetchSwig, role lookup; if role.id === roleIdToRemove throw "cannot remove acting authority"
  // ... call getRemoveAuthorityInstructions(swig, role.id, params.roleIdToRemove, options)
}
```

- [ ] **Step 7.4 — Watch pass.**
- [ ] **Step 7.5 — Commit:** `feat(passkey): authority add/remove (passkey + ed25519 backup)`.

---

### Task 8 — Session keys

**Files:**
- Create: `src/passkey/session.ts`
- Test: `src/__tests__/passkey/session.test.ts`

**Upstream symbols:**
- `getCreateSessionInstructions(swig, parentRoleId, sessionKey, durationSlots, options)` — parent must be `Secp256r1Session` (Task 4 ensures this).
- For session-signed txs: `getSignInstructions` again, but role's authority is now `Ed25519SessionAuthority`. **No `signingFn` or `currentSlot` needed** in options — the session keypair signs at the transaction layer instead.

- [ ] **Step 8.1 — Write the failing tests**

```ts
describe("buildCreateSessionKeyTx", () => {
  it("emits [precompile, CreateSession] with the requested duration in slots", async () => {
    const { transaction, session } = await buildCreateSessionKeyTx({
      wallet, signer: passkeySigner, sponsorshipRpc, solanaRpc,
      durationSlots: 1000n,
    });
    expect(programIdOf(transaction.instructions[0])).toBe(SECP256R1_PRECOMPILE_ID);
    expect(programIdOf(transaction.instructions[1])).toBe(SWIG_PROGRAM_ID);
    expect(session.signer).toBeDefined();
    expect(session.expiresAtSlot).toBe(/* currentSlot */ 100n + 1000n);
  });

  it("rejects durations beyond MAX_SESSION_SLOTS", async () => {
    await expect(buildCreateSessionKeyTx({
      wallet, signer, sponsorshipRpc, solanaRpc, durationSlots: 9_999_999n,
    })).rejects.toThrow(/max session/i);
  });
});

describe("buildSessionSignedTransaction", () => {
  it("does not call passkey signer (session ed25519 path)", async () => {
    const passkeySign = mock(async () => { throw new Error("passkey should not be touched"); });
    const tx = await buildSessionSignedTransaction({ /* ... session, sponsor, ixs ... */ });
    expect(passkeySign).not.toHaveBeenCalled();
    expect(tx.signatures.length).toBeGreaterThan(0); // session signed at tx layer
  });

  it("rejects after expiresAtSlot", async () => {
    const solanaRpc = mockSolanaRpc({ slot: 999_999n });
    await expect(buildSessionSignedTransaction({
      session: { signer: anySigner, expiresAtSlot: 100n },
      // ...
    })).rejects.toThrow(/session expired/i);
  });
});
```

- [ ] **Step 8.2 — Watch fail.**

- [ ] **Step 8.3 — Implement**

```ts
// src/passkey/session.ts
import { fetchSwig, getCreateSessionInstructions, getSignInstructions } from "@swig-wallet/kit";
import { generateKeyPairSigner, /* ... */ } from "@solana/kit";
import { passkeySignerToSigningFn } from "./signing-fn";
import { MAX_SESSION_SLOTS } from "./constants";

export async function buildCreateSessionKeyTx(params: {
  wallet: Address;
  signer: PasskeySigner;
  sponsorshipRpc: SponsorshipRpc;
  solanaRpc: Rpc<SolanaRpcApi>;
  durationSlots: bigint;
}): Promise<{ transaction: Transaction; session: SessionKey }> {
  if (params.durationSlots > MAX_SESSION_SLOTS) {
    throw new Error(`durationSlots exceeds max session length (${MAX_SESSION_SLOTS} slots)`);
  }
  const sessionKp = await generateKeyPairSigner();
  const currentSlot = await params.solanaRpc.getSlot().send();
  // ... fetchSwig, role lookup ...
  const ixs = await getCreateSessionInstructions(
    swig, role.id, sessionKp.address, params.durationSlots,
    { signingFn: passkeySignerToSigningFn(params.signer), currentSlot, payer: sponsor },
  );
  // ... compile to tx ...
  return {
    transaction,
    session: { signer: sessionKp, expiresAtSlot: currentSlot + params.durationSlots },
  };
}

export async function buildSessionSignedTransaction(params: {
  wallet: Address;
  session: SessionKey;
  sponsorshipRpc: SponsorshipRpc;
  solanaRpc: Rpc<SolanaRpcApi>;
  innerInstructions: IInstruction[];
}): Promise<Transaction> {
  const currentSlot = await params.solanaRpc.getSlot().send();
  if (currentSlot >= params.session.expiresAtSlot) {
    throw new Error(`session expired (expiresAtSlot=${params.session.expiresAtSlot}, currentSlot=${currentSlot})`);
  }
  // ... fetchSwig ...
  // ... role = swig.findRolesByAuthorityAddress(session.signer.address) ...
  // ... getSignInstructions(swig, role.id, params.innerInstructions, false, { payer: sponsor })
  //     — NO signingFn, NO currentSlot in options for ed25519 session path ...
  // ... session.signer is added as a tx-level signer (not noop, real ed25519 sig) ...
}
```

- [ ] **Step 8.4 — Watch pass.**
- [ ] **Step 8.5 — Commit:** `feat(passkey): session keys (create + ed25519-signed use + expiry guard)`.

---

### Task 9 — Error mapping + retry helper

**Files:**
- Create: `src/passkey/errors.ts`
- Test: `src/__tests__/passkey/errors.test.ts`

The swig program's permission errors (`PermissionDeniedSecp256r1SignatureReused`, `PermissionDeniedSecp256r1InvalidSignatureAge`, etc.) are NOT exported as TS constants. We match on simulation-log strings.

⚠ Verify the exact log strings against the on-chain program's IDL/source before pinning. The original plan mentioned `PermissionDeniedSecp256k1InvalidSignatureAge` (note: `secp256k1`, not `r1`). For Secp256r1 the actual string is likely `PermissionDeniedSecp256r1InvalidSignatureAge` — implementer must confirm during devnet integration (Task 10) and update fixture strings accordingly.

- [ ] **Step 9.1 — Write the failing tests**

```ts
import { mapPasskeyError, withPasskeyRetry, OdometerRaceError, SignatureFreshnessError } from "../../passkey/errors";

describe("mapPasskeyError", () => {
  it("recognizes secp256r1 signature reuse (odometer race)", () => {
    const err = mapPasskeyError({ logs: ["Program log: AnchorError ... PermissionDeniedSecp256r1SignatureReused ..."] });
    expect(err).toBeInstanceOf(OdometerRaceError);
  });
  it("recognizes secp256r1 signature freshness violation", () => {
    const err = mapPasskeyError({ logs: ["Program log: AnchorError ... PermissionDeniedSecp256r1InvalidSignatureAge ..."] });
    expect(err).toBeInstanceOf(SignatureFreshnessError);
  });
  it("returns null for unrecognized errors", () => {
    expect(mapPasskeyError({ logs: ["Program log: random failure"] })).toBeNull();
  });
});

describe("withPasskeyRetry", () => {
  it("retries once on OdometerRaceError, then succeeds", async () => {
    let calls = 0;
    const result = await withPasskeyRetry(async () => {
      calls++;
      if (calls === 1) throw new OdometerRaceError("simulated");
      return "ok";
    });
    expect(result).toBe("ok");
    expect(calls).toBe(2);
  });

  it("retries once on SignatureFreshnessError, then succeeds", async () => {
    let calls = 0;
    const result = await withPasskeyRetry(async () => {
      calls++;
      if (calls === 1) throw new SignatureFreshnessError("simulated");
      return "ok";
    });
    expect(result).toBe("ok");
    expect(calls).toBe(2);
  });

  it("propagates after one retry (no infinite loop)", async () => {
    let calls = 0;
    await expect(withPasskeyRetry(async () => {
      calls++;
      throw new OdometerRaceError("always");
    })).rejects.toThrow(/always/);
    expect(calls).toBe(2);
  });

  it("does not retry unknown errors", async () => {
    let calls = 0;
    await expect(withPasskeyRetry(async () => { calls++; throw new Error("boom"); })).rejects.toThrow("boom");
    expect(calls).toBe(1);
  });
});
```

- [ ] **Step 9.2 — Watch fail.**

- [ ] **Step 9.3 — Implement**

```ts
// src/passkey/errors.ts
export class OdometerRaceError extends Error { name = "OdometerRaceError"; }
export class SignatureFreshnessError extends Error { name = "SignatureFreshnessError"; }

const MATCHERS = [
  { pattern: /PermissionDeniedSecp256r1SignatureReused/i, ctor: OdometerRaceError },
  { pattern: /PermissionDeniedSecp256r1InvalidSignatureAge/i, ctor: SignatureFreshnessError },
];

export function mapPasskeyError(input: { logs?: string[] } | unknown): Error | null {
  const logs = (input as { logs?: string[] })?.logs ?? [];
  for (const log of logs) {
    for (const m of MATCHERS) {
      if (m.pattern.test(log)) return new m.ctor(log);
    }
  }
  return null;
}

export async function withPasskeyRetry<T>(fn: () => Promise<T>, opts: { max?: number } = {}): Promise<T> {
  const max = opts.max ?? 1;
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (e) {
      const retryable = e instanceof OdometerRaceError || e instanceof SignatureFreshnessError;
      if (!retryable || attempt >= max) throw e;
      attempt++;
    }
  }
}
```

Add to `src/passkey/index.ts`:
```ts
export { mapPasskeyError, withPasskeyRetry, OdometerRaceError, SignatureFreshnessError } from "./errors";
```

- [ ] **Step 9.4 — Watch pass.**
- [ ] **Step 9.5 — Commit:** `feat(passkey): typed errors and odometer-race retry helper`.

---

### Task 10 — Devnet integration test

**Files:**
- Create: `src/__tests__/passkey/integration.devnet.test.ts`

Gated test that runs end-to-end against devnet using a Node-side WebAuthn fixture (`@simplewebauthn/server`).

This is also where we VERIFY the actual swig error log strings used in Task 9. If the strings differ from what we matched, fix Task 9's matchers and re-run.

- [ ] **Step 10.1 — Write the failing test**

```ts
import { describe, it, expect } from "bun:test";

const RUN = !!process.env.DEVNET_RPC && !!process.env.SPONSOR_ENDPOINT;
const maybe = RUN ? describe : describe.skip;

maybe("passkey devnet integration", () => {
  it("creates wallet → signs SOL transfer → sponsor lands tx", async () => {
    // Use @simplewebauthn/server in Node mode to mint a stable credential and signer.
    const { credential, signer } = makeNodeWebauthnSigner({ rpId: "test.local" });
    const { walletAddress, walletId } = await createPasskeyWalletAndConfirm({ /* ... */ });

    const tx = await buildPasskeySignedTransaction({
      wallet: walletAddress, signer, sponsorshipRpc, solanaRpc,
      innerInstructions: [transferSolIx(walletAddress, recipient, 1_000n)],
    });
    const { signature } = await sponsorTransaction(sponsorshipRpc, tx);
    const status = await waitForConfirmation(solanaRpc, signature);
    expect(status.err).toBeNull();
  }, 60_000);

  it("triggers odometer race on rapid duplicate sign and produces OdometerRaceError", async () => {
    // Sign the same logical action twice without re-fetching odometer, expect the second to fail.
    // Verifies our error mapping vs the real on-chain log string.
  });
});
```

- [ ] **Step 10.2 — Run with envs set**
```bash
DEVNET_RPC=https://api.devnet.solana.com SPONSOR_ENDPOINT=http://localhost:8080/devnet bun test src/__tests__/passkey/integration.devnet.test.ts
```
Expected: FAIL initially with whatever real-world friction surfaces (CU limit too low, log-string mismatch, account-version mismatch, etc.). Fix until green.

- [ ] **Step 10.3 — Capture measurements** for CU, tx size, latency in a comment block at the top of the test file. Update Task 9's matchers if log strings differ.

- [ ] **Step 10.4 — Commit:** `test(passkey): devnet integration (gated) + verify error log strings`.

---

### Task 11 — README + example

**Files:**
- Modify: `README.md` (add "Passkey smart accounts" section)
- Create: `examples/sponsorship-with-passkey.ts`

- [ ] **Step 11.1 — Write the example** that mirrors `examples/sponsorship-with-privy.ts` shape but uses `@simplewebauthn/server` to mint a credential, then exercises `buildCreatePasskeyWalletTx` → `buildPasskeySignedTransaction` → `sponsorTransaction`.
- [ ] **Step 11.2 — Run it** against devnet to confirm it actually works: `bun run examples/sponsorship-with-passkey.ts`.
- [ ] **Step 11.3 — Add a README section** parallel to Privy/Dynamic with: install, minimal browser snippet, error patterns (`OdometerRaceError`/`SignatureFreshnessError`), session-key snippet, note that root authority is always session-capable (`MAX_SESSION_SLOTS` cap).
- [ ] **Step 11.4 — Commit:** `docs(passkey): README section and runnable example`.

---

### Task 12 — Mainnet smoke test

- [ ] **Step 12.1 — Switch the example's RPC to mainnet-beta** (swig program ID is the same across clusters).
- [ ] **Step 12.2 — Set sponsor-server `MAINNET_RPC`** env, run the example with a small lamport amount.
- [ ] **Step 12.3 — Capture measurements** (CU, tx size, fee).
- [ ] **Step 12.4 — Tag** `v0.1.0-passkey-preview` from the resulting commit. No code change required if the example passes — only a tag.

---

### Self-Review Checklist

Before declaring the plan done, run through:

- [ ] Every task has a failing-test step before any implementation step.
- [ ] Every task ends with a commit step using a Conventional-commit prefix.
- [ ] No "TBD", "implement later", "add tests" without test code, or "similar to Task N" placeholders.
- [ ] Type names used in later tasks (`PasskeySigner.publicKeyBytes`, `SessionKey.expiresAtSlot`, `OdometerRaceError`, `SignatureFreshnessError`) match Task 1 / Task 9 declarations.
- [ ] All `@swig-wallet/kit`/`lib` symbol names verified against installed `1.9.1` (`getCreateSwigInstruction`, `getSignInstructions`, `getAddAuthorityInstructions`, `getRemoveAuthorityInstructions`, `getCreateSessionInstructions`, `fetchSwig`, `findSwigPda`, `Actions`, `createSecp256r1SessionAuthorityInfo`, `createSecp256r1AuthorityInfo`, `createEd25519AuthorityInfo`, `signWithSecp256r1Webauthn`).
- [ ] Wallet creation always uses `createSecp256r1SessionAuthorityInfo` (session-capable root), not `createSecp256r1AuthorityInfo`.
- [ ] Every file in the "Touched files" list is created or modified by some task.
- [ ] The sponsor-server is not touched by any task (load-bearing constraint from §4 / §10).

### Deferred / out-of-scope for v1

- ❌ React Native / mobile passkey support (requires wallet-mobile-adapter work).
- ❌ Lazorkit provider parity. Revisit when a customer asks.
- ❌ Fork-and-redeploy of the swig program. Not needed.
- ❌ Changes to `solana-sponsor-server`. The server stays dumb; all smart-wallet logic is client-side.
- ❌ Spending limits / per-session permission scoping surfaced in our SDK. Swig supports these natively but we don't need to expose them for v1 UX.

---

## 9. Open Questions / Reconsideration Triggers

- **If a customer says "we need MIT for the program":** pivot to Lazor (Option B). Don't fight the license fight.
- **If Phase 0 POC surfaces an odometer-race issue that makes concurrent tx UX untenable:** investigate whether swig roadmap addresses it; if not, Lazor's `payer`-in-challenge design may have different concurrency characteristics worth re-evaluating.
- **If CU cost in Phase 0 exceeds 200k and requires complex CU-limit management:** same — worth benchmarking Lazor's published 9,441 CU against our measured swig numbers.
- **If Para publishes a ZeroDev-adjacent integration pattern:** steal their work instead of ours.
- **If we ship v1 and someone asks for sub-accounts or spending-limit sessions:** swig supports both natively, just extend the SDK surface.

---

## 10. Appendix — Why not change the sponsor-server?

A reasonable alternative shape: have the server understand passkey transactions (know about swig's SignV2, validate the precompile, etc.). Rejected because:

1. It couples server deploys to smart-wallet-program changes. Any swig upgrade or Lazor addition would require a server release.
2. The value-add is zero — the server already validates "I am fee payer, blockhash is fresh, tx is well-formed". It doesn't need to know what the user's half of the tx does.
3. Client-side SDK complexity is cheaper and more testable than server-side protocol changes.

The sponsor-server stays a dumb fee-payer relayer. This is an explicit, load-bearing architectural choice.

---

## 11. References

- Swig wallet program: https://github.com/anagrambuild/swig-wallet
- Swig TS SDK: https://github.com/anagrambuild/swig-ts
- Swig docs: https://build.onswig.com
- Lazorkit program-v2: https://github.com/lazor-kit/program-v2
- Lazorkit docs: https://docs.lazorkit.com
- SIMD-0075 (secp256r1 native program): https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0048-native-program-for-secp256r1-sigverify.md
- Para + Swig integration: https://blog.getpara.com/solana-smart-accounts/
- Accretion audit reports: https://github.com/accretion-xyz/audit-reports
