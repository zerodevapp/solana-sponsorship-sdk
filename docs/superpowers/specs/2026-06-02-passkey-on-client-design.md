# SDK Ergonomics — Passkey on Client (Phase 0 Closeout)

**Date**: 2026-06-02
**Status**: Draft — awaiting user review
**Scope**: `@zerodev/solana-sponsorship-sdk` v0.1.0-beta → v0.2.0-beta
**Driver**: Goal "make the SDK space consistent with the single-ZeroDevSponsorshipClient ergonomics objective"
**Parent design**: [`sdk-ergonomics.md`](../../../.claude/designs/sdk-ergonomics.md)
**Predecessors**: [`sdk-ergonomics-phase-0-status.md`](../../../.claude/designs/sdk-ergonomics-phase-0-status.md), [`sdk-ergonomics-phase-0-review.md`](../../../.claude/designs/sdk-ergonomics-phase-0-review.md)

---

## 1. Problem

The SDK currently exposes two parallel construction surfaces. The client-side surface (`createZeroDevSponsorClient`, `account.send`, `account.transferSol`) is what the design doc settled on as the primary path. But the passkey/session creation surface — `createPasskeyWallet`, `createDirectPasskeyWallet`, `createPasskeyWalletWithSession`, `createSessionKey`, `buildCreatePasskeyWalletTx`, `buildCreateDirectPasskeyWalletTx`, `buildPasskeySignedTransaction`, top-level `exportSession`/`importSession` — still lives at top level and takes raw `sponsorshipRpc` + `solanaRpc`. It bypasses the client entirely.

Consequences visible today:

- `solana-passkey-e2e/app/src/sdk/real.ts` doesn't use `createZeroDevSponsorClient` at all — it constructs `sponsorshipRpc` + `solanaRpc` directly because the passkey functions force that shape.
- The README has two different setup paths in one flow (passkey section uses raw RPCs; account section uses the client).
- `createPasskeyWalletWithSession` issues two uncached `zd_getFeePayer` calls per orchestrated flow (once in `createPasskeyWallet`, once in `createSessionKey`). The client's TTL cache is bypassed both times.
- The "One passkey, two wallets" pattern is publicly documented and consumer-implemented (`solana-passkey-e2e/real.ts:109,243-257,344-350`). The design doc's stated goal was to hide this entirely.

## 2. Success criteria

- All passkey-related construction goes through `client.passkey.*`. Top-level `passkey.*` exports become only the stateless helpers (`createBrowserPasskeySigner`, `extractCompressedP256`, `coseToCompressedP256`, `spkiToCompressedP256`, `computePasskeyChallenge`, `MAX_SESSION_SLOTS`) and the error types.
- `solana-passkey-e2e/app/src/sdk/real.ts` shrinks to ≤80 LOC (acceptance gate from `sdk-ergonomics.md` §9 Phase 0).
- A consumer building a passkey-backed UX writes ONE `createZeroDevSponsorClient(...)` and never sees `createSponsorshipRpc` or `createSolanaRpc` again.
- The "two wallets per passkey" pattern is invisible to consumers — `client.passkey.createAccount` returns one `PasskeyAccount` per credential, with one address pair.
- `solana-passkey-e2e/tests/integration/passkey-flow.test.ts` and `passkey-flow.negatives.test.ts` pass unchanged at the test-intent level (test code rewritten to new shape; assertions on behavior preserved).
- No `account.send` / `account.createSession` flow issues a redundant `zd_getFeePayer` call when the cache is warm.

## 3. Decisions locked

| ID | Decision | Rationale |
|---|---|---|
| D1 | Target shape γ — one `PasskeyAccount` per credential, backed by one swig with multiple authorities. | User selection 2026-06-02; matches design doc §5.2 Option B §8 §9 Phase 0. |
| D2 | Drop `buildCreatePasskeyWalletTx` / `buildCreateDirectPasskeyWalletTx` from the public surface. | User selection 2026-06-02; rare-use, escape-hatch only — internal callers in `client.passkey.createAccount` retain access. |
| D3 | Move `exportSession` / `importSession` from top-level onto `PasskeyAccount`. | User selection 2026-06-02; sessions are wallet-scoped, the binding belongs on the account. |
| D4 | `createAccountWithSession` returns a tagged union `{ kind: 'ok' \| 'session_failed', … }`. | User selection 2026-06-02; resolves design doc §4.3 C1. Replaces `'sessionError' in result` discrimination. |
| D5 | Credential-based signer caching inside `client.passkey` (option 2a). | Eliminates consumer `signerCache` map (design doc B1). Tests use `createSoftwarePasskeySigner` from `/testing` which exposes the same credential shape. |
| D6 | `authorities: ('session' \| 'direct')[]` accepts at least one entry. | Single-role accounts useful for security-only direct-passkey wallets or session-only ephemeral flows. |
| D7 | Backward compatibility break — clean cut at `0.2.0-beta.0`. | Design doc §3.3: BC not required pre-1.0. |
| D8 | `client.passkey.attachAccount({walletAddress, credential})` replaces top-level `attachAccount({wallet, client})`. | Curries client one direction only; aligns with passkey-namespace organization. |

## 4. Public surface

```ts
// ── Construction (unchanged) ────────────────────────────────────────────
const client = createZeroDevSponsorClient({ projectId, network: 'devnet' });

// ── Generic sponsorship (unchanged) ─────────────────────────────────────
await client.sponsorAndSend({ instructions, signers?, externalSign?, feePayer?, confirm? });
await client.confirm(signature, opts?);
await client.getFeePayer();
client.invalidateFeePayer();

// ── Passkey: account lifecycle (NEW shape) ──────────────────────────────
type Credential = {
  credentialId: Uint8Array;
  publicKeyBytes: Uint8Array;   // 33-byte compressed P-256
  rpId: string;
};

type AuthorityKind = 'session' | 'direct';

const { account, signature } = await client.passkey.createAccount({
  credential,
  authorities?: AuthorityKind[],   // default: ['session', 'direct']; ≥1 entry required
  walletId?: Uint8Array,           // default: random
});
// If U1 spike (§6) passes: `signature` is a single string (one sponsored create).
// If U1 fallback active:   `signature` is { sessionCreate?: string, directCreate?: string }
//                          — only the keys for requested authorities.

type CreateAccountWithSessionResult =
  | {
      kind: 'ok';
      account: PasskeyAccount;
      session: SessionKey;
      walletSignature: string | { sessionCreate?: string; directCreate?: string };
      sessionSignature: string;
    }
  | {
      kind: 'session_failed';
      account: PasskeyAccount;
      walletSignature: string | { sessionCreate?: string; directCreate?: string };
      sessionError: SessionBootstrapError;
    };

const result = await client.passkey.createAccountWithSession({
  credential,
  authorities?: AuthorityKind[],   // default: ['session', 'direct']
  sessionDurationSlots: bigint,
  walletConfirmation?: SignatureConfirmationOptions,
});

// Rehydrate after reload — consumer persisted walletAddress + credential.
const account = await client.passkey.attachAccount({
  walletAddress: Address,
  credential,
});

// ── PasskeyAccount surface ──────────────────────────────────────────────
interface PasskeyAccount {
  readonly address: Address;        // canonical swig PDA
  readonly depositAddress: Address; // inner — fund-me address
  readonly credential: Credential;  // echoed back

  createSession(params: { durationSlots: bigint }): Promise<{ session: SessionKey; signature: string }>;

  exportSession(session: SessionKey): string;
  importSession(blob: string): SessionKey;  // throws SessionExpiredError, WrongAccountError

  send(params: {
    signWith: SessionKey | { kind: 'passkey' } | { kind: 'ed25519'; signer: KeyPairSigner };
    instructions: IInstruction[];
    confirm?: SignatureConfirmationOptions | false;
  }): Promise<AccountSendResult>;

  transferSol(params: {
    to: Address;
    lamports: bigint;
    signWith: SessionKey | { kind: 'passkey' } | { kind: 'ed25519'; signer: KeyPairSigner };
    confirm?: SignatureConfirmationOptions | false;
  }): Promise<AccountSendResult>;
}

// ── Pure helpers (stay top-level — no client needed) ────────────────────
export { createBrowserPasskeySigner } from './passkey/signer.js';
export { extractCompressedP256, type PublicKeyCredentialLike } from './passkey/extract.js';
export { coseToCompressedP256 } from './passkey/cose.js';
export { spkiToCompressedP256 } from './passkey/spki.js';
export { computePasskeyChallenge } from './passkey/challenge.js';
export { MAX_SESSION_SLOTS } from './passkey/constants.js';
export { SessionExpiredError, SessionBootstrapError, WrongAccountError } from './passkey/errors.js';

// `passkey.*` namespace re-export remains for the pure helpers above only.
// All stateful operations (wallet/session create, build, send) are NOT
// re-exported under `passkey.*`.
```

## 5. Removed from public surface

| Symbol | Replacement |
|---|---|
| `createPasskeyWallet`, `createDirectPasskeyWallet` | `client.passkey.createAccount({ credential, authorities: ['session'] / ['direct'] / both })` |
| `createPasskeyWalletWithSession` | `client.passkey.createAccountWithSession({ credential, sessionDurationSlots })` |
| `createSessionKey` | `account.createSession({ durationSlots })` |
| `buildCreatePasskeyWalletTx`, `buildCreateDirectPasskeyWalletTx` | None (internal-only). Power users compose via `client.sponsorAndSend(...)` directly. |
| `buildPasskeySignedTransaction` | `account.send({ signWith: { kind: 'passkey' } })` |
| Top-level `exportSession` / `importSession` | `account.exportSession(session)` / `account.importSession(blob)` |
| Top-level `attachAccount({wallet, client})` | `client.passkey.attachAccount({walletAddress, credential})` |
| `passkeySignerToSigningFn` | Internal-only. |

A new typecheck regression test (`src/__tests__/passkey/removed-exports.typecheck.ts`) asserts these symbols are no longer present on the public surface.

## 6. U1 spike — multi-authority swig

Before locking the `createAccount` implementation, run the design doc's deferred U1 spike. ~30 minutes.

### Spike specification

1. **Setup**: local Solana validator with swig program deployed; fresh fee-payer keypair; fresh passkey P-256 keypair via `@solana/kit`.
2. **Create**: build one swig via `getCreateSwigWithMultipleAuthoritiesInstructionContextBuilder` from `@swig-wallet/kit` with two authority infos for the **same** P-256 pubkey:
   - `createSecp256r1SessionAuthorityInfo(pubkey, MAX_SESSION_SLOTS)`
   - `createSecp256r1AuthorityInfo(pubkey)`
3. **Verify**: fetch the swig, call `findRolesByAuthorityAddress(swig, passkeyAddr)`. Assert:
   - Returns exactly two `Role` records.
   - Each `Role` exposes a kind/type discriminator distinguishing session from direct.
   - Order is documented (stable or unstable).
4. **Pin**: commit the spike as `src/__tests__/u1-multi-authority.spike.test.ts`, gated by `RUN_LITESVM` env. Document outcome in this spec (§10).

### Branching on outcome

| Outcome | Action |
|---|---|
| Pass, stable order | Ship γ. `createAccount` uses one create-with-multi-authority call. `selectRoleFor` queries by `findRolesByAuthorityAddress` then filters by `kind`. |
| Pass, unstable order | Ship γ. `selectRoleFor` filters by authority kind (not by position). Single test asserts ordering doesn't affect correctness. |
| Fail | Activate γ-lite. `createAccount` issues two sponsored creates back-to-back. `PasskeyAccount` internally holds `{ sessionSwig?, directSwig? }`. `account.address` = sessionSwig if present, else directSwig. `account.depositAddress` derived from `account.address`'s swig. `account.send` looks up the right swig based on `signWith.kind`. Public surface unchanged — caller sees one account either way. |

## 7. Internal architecture

```
src/
├── client/
│   ├── index.ts                     createZeroDevSponsorClient — adds `passkey` namespace
│   ├── sponsor-and-send.ts          existing
│   ├── chain.ts                     existing
│   ├── account.ts                   PasskeyAccount construction; merges existing attachAccount
│   ├── account-signing.ts           extends with selectRoleFor for passkey/ed25519 branches
│   ├── session-persist.ts           internal — consumed only by account.export/importSession
│   ├── swig-instructions.ts         existing
│   └── passkey-namespace.ts         NEW — client.passkey.{createAccount, createAccountWithSession, attachAccount}
├── passkey/
│   ├── signer.ts                    createBrowserPasskeySigner (exported)
│   ├── challenge.ts, cose.ts, spki.ts, extract.ts  (pure helpers, exported)
│   ├── role.ts                      + selectRoleFor (export); requirePasskeyRoleId internal
│   ├── signing-fn.ts                internal
│   ├── wallet.ts                    internal — build-create logic; old exports removed
│   ├── session.ts                   internal — createSessionKey powers account.createSession
│   ├── compile.ts, confirmation.ts, errors.ts, types.ts, constants.ts
│   └── (testing.ts → /testing subpath)
└── index.ts                         slimmer: client + pure helpers + errors
```

### Closure & caches

- `client.passkey` is built inside `createZeroDevSponsorClient`'s closure. It holds:
  - The signer cache: `Map<hexCredentialId, PasskeySigner>`. New entry on first `createAccount`/`attachAccount`/`createAccountWithSession`; reused across operations on the same credential.
- `PasskeyAccount` is a frozen value-object (per design doc §12: structurally cloneable). It closes over the client (for `sponsorAndSend`, `confirm`, `getFeePayer`) and over its `Credential` (the signer is looked up via the cache).
- Account methods route through `client.sponsorAndSend` — never construct standalone broadcast tails. Same lesson as Phase 0 review §1-§2: any duplicated broadcast tail is a regression.

### `selectRoleFor`

Generalizes the existing `requirePasskeyRoleId` (in `src/passkey/role.ts`). Takes the resolved swig (post-fetch) and the signWith discriminator; returns the matching `Role`. Pseudocode — exact identifier names match what U1 confirms is on the `@swig-wallet/lib` `Role` shape:

- `signWith: SessionKey` → match by `signer.address` via `findRolesByAuthorityAddress`. First match wins (one role per session pubkey).
- `signWith: { kind: 'passkey' }` → match by the passkey's derived authority address (same derivation `requirePasskeyRoleId` uses today), then filter to the **non-session** secp256r1 role.
- `signWith: { kind: 'ed25519', signer }` → match by `signer.address`.

Throws `MissingDirectRoleError` / `MissingSessionRoleError` / `MissingEd25519RoleError` with a clear message naming the expected role kind.

In γ-lite branch, the caller is `account.send`, which has already picked the right swig before invoking `selectRoleFor`; `selectRoleFor` only handles role disambiguation within that swig.

## 8. Migration

### Atomic in one PR

1. Add new surface (`client.passkey.*`, `account.createSession`, `account.exportSession`, `account.importSession`, generalized `account.send`, `account.transferSol` signWith broadening).
2. Remove old top-level exports (per §5 table).
3. Migrate `solana-passkey-e2e/app/src/sdk/real.ts` to new surface — target ≤80 LOC.
4. Rewrite README passkey section:
   - Single setup path: `const client = createZeroDevSponsorClient({...})`.
   - Delete "One passkey, two wallets" section.
   - API table: replace `buildCreate*Tx` rows with `client.passkey.createAccount`.
5. Update examples (no changes needed for `basic-sponsorship.ts` / `sponsorship-with-{privy,dynamic}.ts` — they're already client-only for `sponsorAndSend`).
6. Version bump: `package.json` `0.1.0-beta.X` → `0.2.0-beta.0`.

### Out of scope (separate PR per Phase 0 review §13)

- `account.transferToken({ mint, to, amount, signWith })`.
- IndexedDB session adapter (Phase 1 per design doc §9).
- Pre-flight simulation hook (Phase 1).
- Retriable-error classification (Phase 1).
- `client.passkey.register(...)` SDK-owned ceremony (Phase 2).

## 9. Testing

### Unit (Bun)

| Test | Asserts |
|---|---|
| `client/passkey-namespace.test.ts: createAccount with both authorities` | Single sponsored tx (γ) OR two sponsored txs (γ-lite); account has matching `address` / `depositAddress` |
| `client/passkey-namespace.test.ts: createAccount with single authority` | Only requested authority role exists on the swig |
| `client/passkey-namespace.test.ts: signer cache reuse` | Two `createAccount` calls with same credentialId reuse one `PasskeySigner` |
| `client/account-create-session.test.ts: honors fee-payer cache` | A flow of `createAccount → createSession → send` issues exactly ONE `zd_getFeePayer` call when cache TTL allows |
| `client/account-create-session.test.ts: rejects durationSlots > MAX` | Throws with current `createSessionKey`-style guard |
| `client/account-with-session.test.ts: kind:'ok' on happy path` | Returns `{ kind: 'ok', account, session, walletSignature, sessionSignature }` |
| `client/account-with-session.test.ts: kind:'session_failed' on session throw` | Returns `{ kind: 'session_failed', account, walletSignature, sessionError }`; account is still functional for retry |
| `client/account-send.test.ts: signWith=session routes via session role` | Existing test, unchanged |
| `client/account-send.test.ts: signWith={kind:'passkey'} routes via direct role` | `selectRoleFor` picks the non-session secp256r1 role; succeeds against a wallet with both authorities |
| `client/account-send.test.ts: signWith={kind:'passkey'} throws if no direct role` | Session-only wallet rejects passkey-signing with clear `MissingDirectRoleError` |
| `client/account-send.test.ts: signWith={kind:'ed25519',signer} routes correctly` | Asserts ed25519 path now functional (was throwing per Phase 0 review §11) |
| `passkey/role.test.ts: selectRoleFor variants` | Direct unit tests of the role-selection function |
| `client/account-export-import.test.ts: round-trip via account` | `account.importSession(account.exportSession(s)).signer.address === s.signer.address` |
| `client/account-export-import.test.ts: rejects wrong-account import` | Throws `WrongAccountError` |
| `passkey/removed-exports.typecheck.ts` | Type-only assertion that removed symbols are not present on the public surface |

### U1 spike

`src/__tests__/u1-multi-authority.spike.test.ts` — see §6. Gated by `RUN_LITESVM` env.

### Integration

`solana-passkey-e2e/tests/integration/passkey-flow.test.ts` — rewritten to new shape; behavior assertions preserved. The rewrite is itself a smoke test for the new surface (the file must not need raw `createSponsorshipRpc`/`createSolanaRpc`).

`solana-passkey-e2e/tests/integration/passkey-flow.negatives.test.ts` — adds one new assertion: `account.importSession(blobFromAnotherAccount)` throws `WrongAccountError`.

## 10. Spike outcome

| U1 result | Mock-level builder shape verified. On-chain verification deferred to Task 14 (e2e dogfood). |
|---|---|
| `findRolesByAuthorityAddress` returns N roles | N/A (mock-level; on-chain verification in Task 14) |
| Role kind discriminator field name | N/A (mock-level; on-chain verification in Task 14) |
| Order stable across re-fetches | N/A (mock-level; on-chain verification in Task 14) |
| Branch selected | γ |

## 11. Risks

| Risk | Likelihood | Mitigation |
|---|---|---|
| U1 fails, γ-lite branches `account.send` and `createAccount` paths | Med | Single boolean in account state; encapsulated in two helper functions (`pickSwigFor(signWith)`, `createSwigsFor(authorities)`); rest of surface identical |
| Multi-authority `getCreateSwigWithMultipleAuthoritiesInstructionContextBuilder` not yet covered by unit-test mocks | Low | Pattern exists in `src/__tests__/passkey/sign.test.ts:21` for `@swig-wallet/kit` mock; extend with one new mock entry |
| `createAccountWithSession` tagged union shape diverges from `account.send` shape | Low | Both surfaces explicitly typed; type-only test asserts union exhaustiveness |
| Consumers depending on top-level `attachAccount({wallet, client})` break | Med | Documented BC break in v0.2.0-beta.0 release notes; the only known consumer (e2e) is migrated in same PR; migration is mechanical (one-line move) |
| Signer cache holds stale signers if credential bytes change for same credentialId | Low | Cache key is `hex(credentialId)`; if credentialId itself is replaced consumer creates a new account anyway. Documented as an invariant. |
| Internal `client.passkey` namespace closure prevents future tree-shaking | Low | Namespace is a single property of the client object; if used the bundler keeps it, if not the whole client gets dropped — no worse than today |

## 12. Open questions

- **OQ1**: When U1 fails (γ-lite), is `signature` on `createAccount` better as `{ sessionCreate?, directCreate? }` (current proposal) or as `string[]` in authority order? Lean toward the named object — explicit, no positional surprise.
- **OQ2**: Should `attachAccount` verify on-chain that the swig at `walletAddress` actually has roles matching the passed `credential`? Currently the design assumes yes (a `fetchSwig` + role-presence check, throws a typed error on mismatch). One extra RPC at attach time; better DX than a confusing failure later. Lean toward yes. Error type to be decided at implementation — likely a new `AttachAccountMismatchError` distinct from `WrongAccountError` (which is reserved for session-import binding mismatches).
- **OQ3**: Does the new `client.passkey` namespace need a `register({username, passkeyServerUrl})` ceremony helper (design doc P2 C2/C3) in this PR? Lean toward no — `solana-passkey-e2e/app/src/sdk/registerCeremony.ts` is still consumer-side, and the scope here is consolidation not new feature work.

## 13. Acceptance

- All §9 unit tests pass; `bun test` baseline ~169 → ~185 passing.
- U1 spike outcome recorded in §10; chosen branch (γ / γ-lite) implemented.
- `solana-passkey-e2e/app/src/sdk/real.ts` rewritten to new surface; LOC ≤ 80 (currently ~450).
- `solana-passkey-e2e/tests/integration/*.test.ts` passing at-test-intent (assertions on behavior preserved across rewrite).
- README passkey section uses one setup path; no `createSponsorshipRpc` reference in the passkey docs.
- `package.json` version `0.2.0-beta.0`.
- Removed exports caught by `removed-exports.typecheck.ts`.

---

**Next step**: user reviews this spec. After approval, run the U1 spike, record outcome in §10, then invoke `writing-plans` to break implementation into stages.
