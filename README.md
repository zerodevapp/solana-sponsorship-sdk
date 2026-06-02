# Solana Sponsorship SDK

A TypeScript SDK for handling Solana transaction sponsorship, built with Bun.

## Installation

```bash
bun add @solana/kit @solana-program/system @zerodev/solana-sponsorship-sdk
```

## Quick Start

```typescript
import { generateKeyPairSigner, lamports } from "@solana/kit";
import { getTransferSolInstruction } from "@solana-program/system";
import { createZeroDevSponsorClient } from "@zerodev/solana-sponsorship-sdk";

async function main() {
  const client = createZeroDevSponsorClient({
    projectId: PROJECT_ID,
    network: "devnet",
  });

  const from = await generateKeyPairSigner();
  const to = await generateKeyPairSigner();

  // Standard `@solana-program/system` instruction — anything `IInstruction`
  // works here. 
  const transferIx = getTransferSolInstruction({
    source: from,
    destination: to.address,
    amount: lamports(0n),
  });
  const { signature, confirmation } = await client.sponsorAndSend({
    instructions: [transferIx],
    signers: [from],
  });

  console.log(
    `Sponsored & ${confirmation?.kind ?? "broadcast"}: ` +
      `https://explorer.solana.com/tx/${signature}?cluster=devnet`,
  );
}
```

## Usage with Privy

Privy manages the wallet for you and signs raw wire bytes. Pass an
`externalSign` hook to `client.sponsorAndSend` — the SDK builds the
transaction, hands Privy the wire-encoded bytes to sign, and ships the
result through the sponsor:

```typescript
import { createZeroDevSponsorClient } from "@zerodev/solana-sponsorship-sdk";
import { useSignTransaction } from "@privy-io/react-auth/solana";

const client = createZeroDevSponsorClient({
  projectId: PROJECT_ID,
  network: "devnet",
});

// Inside your React component:
const { signTransaction } = useSignTransaction();

const { signature, confirmation } = await client.sponsorAndSend({
  instructions: [transferIx],
  externalSign: async (transaction) => {
    const { signedTransaction } = await signTransaction({ transaction, wallet });
    return new Uint8Array(signedTransaction);
  },
});
```

See [`examples/sponsorship-with-privy.ts`](./examples/sponsorship-with-privy.ts) for a complete example.

## Usage with Dynamic

Dynamic's signer uses `@solana/web3.js` `VersionedTransaction` internally (already a transitive dependency of `@dynamic-labs/solana` — no extra install needed). Compile the transaction to bytes, deserialize for Dynamic's signer via dynamic import, then decode back for sponsorship:

```typescript
import { compileTransaction, getTransactionEncoder, getTransactionDecoder } from "@solana/kit";
import { isSolanaWallet } from "@dynamic-labs/solana";
import { useDynamicContext } from "@dynamic-labs/sdk-react-core";

const { primaryWallet } = useDynamicContext();
if (!primaryWallet || !isSolanaWallet(primaryWallet)) throw new Error("No Solana wallet");

// Build the transaction message with pipe() as in Quick Start, then:
const unsignedTx = compileTransaction(message);
const encoded = new Uint8Array(getTransactionEncoder().encode(unsignedTx));

// Sign with Dynamic, then decode and sponsor.
// The `as any` casts are needed because Dynamic's signer types may differ
// from the @solana/web3.js VersionedTransaction import.
const { VersionedTransaction } = await import("@solana/web3.js");
const signer = await primaryWallet.getSigner();
const versionedTx = VersionedTransaction.deserialize(encoded);
const signedTx = await signer.signTransaction(versionedTx as any);
const decoded = getTransactionDecoder().decode((signedTx as any).serialize());
const result = await sponsorTransaction(sponsorshipRpc, decoded);
```

See [`examples/sponsorship-with-dynamic.ts`](./examples/sponsorship-with-dynamic.ts) for a complete example.

## Passkeys & Session Keys

The SDK ships a complete browser-passkey flow on top of a sponsored [swig wallet](https://swig.zerodev.app/). You get:

- **Passkey-controlled wallets** — a swig wallet whose root authority is a Secp256r1 (P-256) WebAuthn credential. The user holds the only private key; you never see it.
- **Session keys** — a short-lived plain Ed25519 keypair that the passkey delegates to, so most transactions go through without a WebAuthn prompt. Useful for high-frequency UX (gameplay, in-app trades, batched ops).
- **Sponsored every step** — wallet creation, session creation, session-signed sends, and direct passkey-signed sends are all paid by the sponsor server.

All snippets below run in a browser. For Node / CI use, see [Testing without a browser](#testing-without-a-browser).

### Concepts

| Term | What it is |
| --- | --- |
| **`PasskeySigner`** | Wraps a registered WebAuthn credential (`credentialId`, 33-byte compressed P-256 pubkey, `rpId`) and exposes `sign(challenge)`. Built with `createBrowserPasskeySigner`. |
| **Passkey wallet** | A swig PDA whose root authority is the passkey. Created via `createPasskeyWallet` (session-backed) or `createDirectPasskeyWallet` (plain). |
| **Session key** | Plain `KeyPairSigner` minted by the SDK and registered on the wallet as a delegate authority that expires at a fixed slot. Created via `createSessionKey`. |
| **`MAX_SESSION_SLOTS`** | Swig's hard cap on session duration (`216_000` ≈ 24h at 400 ms/slot). `createSessionKey` rejects anything larger. |

### Step 1 — Register a passkey

The SDK doesn't dictate which passkey server you use; it just needs the `credentialId`, the 33-byte compressed P-256 pubkey, and the `rpId` you registered against. To pull the compressed pubkey out of a WebAuthn registration response:

```typescript
import { extractCompressedP256 } from "@zerodev/solana-sponsorship-sdk";

const cred = (await navigator.credentials.create({ publicKey: createOptions })) as PublicKeyCredential;
const publicKeyBytes = extractCompressedP256(cred); // 33-byte compressed P-256

const credential = {
  credentialId: new Uint8Array(cred.rawId),
  publicKeyBytes,
  rpId: createOptions.rp.id ?? "localhost",
};
```

`extractCompressedP256` enforces ES256 (`alg = -7`) — the only curve the on-chain swig verifier accepts.

### Step 2 — Build a `PasskeySigner`

```typescript
import { passkey } from "@zerodev/solana-sponsorship-sdk";

const signer = passkey.createBrowserPasskeySigner({
  credentialId: credential.credentialId,
  publicKeyBytes: credential.publicKeyBytes,
  rpId: credential.rpId,
});
```

The signer holds no state — cache it per credential rather than rebuilding per-tx.

### Step 3 — Create a wallet + session in one shot

The most common shape: one sponsored swig create, one sponsored session-create, one signer the rest of the session can use without WebAuthn prompts.

```typescript
import { createSolanaRpc } from "@solana/kit";
import { createSponsorshipRpc, passkey } from "@zerodev/solana-sponsorship-sdk";

const sponsorshipRpc = createSponsorshipRpc({ endpoint: SPONSOR_RPC_URL });
const solanaRpc = createSolanaRpc(SOLANA_RPC_URL);

const result = await passkey.createPasskeyWalletWithSession({
  sponsorshipRpc,
  solanaRpc,
  credentialId: credential.credentialId,
  publicKeyBytes: credential.publicKeyBytes,
  passkeySigner: signer,
  sessionDurationSlots: 5_000n, // ~33 min on mainnet (400 ms/slot)
});

if ("sessionError" in result) {
  // Wallet was created successfully but session bootstrap failed.
  // `result.wallet` is usable; retry session creation later via createSessionKey.
  throw result.sessionError;
}

const { wallet, walletSignature, session, sessionSignature } = result;
```

Or do the two steps separately if you want more control over confirmation between them:

```typescript
const { wallet, signature: createSig } = await passkey.createPasskeyWallet({
  sponsorshipRpc,
  solanaRpc,
  credentialId: credential.credentialId,
  publicKeyBytes: credential.publicKeyBytes,
});
// await your own confirmation here...

const { session, signature: sessionSig } = await passkey.createSessionKey({
  wallet: wallet.address,
  passkeySigner: signer,
  durationSlots: 5_000n,
  sponsorshipRpc,
  solanaRpc,
});
```

### Step 4 — Send session-signed transactions

The session signer pays no SOL and prompts no WebAuthn UI. The sponsor server still pays fees and broadcasts.

```typescript
import {
  attachAccount,
  createZeroDevSponsorClient,
} from "@zerodev/solana-sponsorship-sdk";

const client = createZeroDevSponsorClient({
  projectId: PROJECT_ID,
  network: "devnet",
  solanaRpcUrl: SOLANA_RPC_URL,
});
const account = await attachAccount({ wallet, client });

const { signature } = await account.send({
  signWith: session,                // from createSessionKey
  instructions: [transferIx],       // your app's swig-authorized instructions
});
```

`account.send` throws `SessionExpiredError` if the current slot is past `session.expiresAtSlot` — catch it and prompt the user to re-authorise via `createSessionKey`.

`account.send` wraps instructions that are authorized by the swig role plus the sponsor fee payer. It does not accept arbitrary additional non-swig transaction signers yet; use `client.sponsorAndSend` directly for transactions that need extra signer composition.

### Direct passkey signing (no session)

For high-value or admin operations you may want every tx to go through a WebAuthn prompt. That requires a **direct** passkey wallet — its root authority is `createSecp256r1AuthorityInfo` (plain), not `createSecp256r1SessionAuthorityInfo`. Only the direct flavour supports swig's `signV1` path.

```typescript
const { wallet: directWallet } = await passkey.createDirectPasskeyWallet({
  sponsorshipRpc,
  solanaRpc,
  credentialId: credential.credentialId,
  publicKeyBytes: credential.publicKeyBytes,
});

const directAccount = await attachAccount({ wallet: directWallet, client });

const { signature } = await directAccount.send({
  // `kind: 'passkey'` triggers a WebAuthn prompt and signs via swig's signV1 path.
  signWith: { kind: "passkey", signer },
  instructions: [transferIx],
});
```

### One passkey, two wallets

If your app needs **both** session-signed UX and direct passkey signing for the same user, mint both wallet types from the same credential at registration time:

```typescript
const sessionBacked = await passkey.createPasskeyWallet({ ...common });
const direct       = await passkey.createDirectPasskeyWallet({ ...common });
```

This is the pattern the [`solana-passkey-e2e`](https://github.com/zerodevapp/solana-passkey-e2e) demo uses. Two wallets is the simplest way to support both signing paths — each wallet has exactly one passkey role, which keeps the SDK's "exactly one passkey role" invariant satisfied.

### Testing without a browser

`@zerodev/solana-sponsorship-sdk/testing` exports a software passkey signer that signs with a held-in-memory P-256 keypair, no WebAuthn ceremony required. Use it from Node, Vitest, Playwright fixtures, or anywhere `navigator.credentials` is not available:

```typescript
import { createSoftwarePasskeySigner } from "@zerodev/solana-sponsorship-sdk/testing";

const signer = await createSoftwarePasskeySigner({ rpId: "localhost" });

// `signer` is a `PasskeySigner` — drop into createPasskeyWallet,
// createSessionKey, and account.send unchanged.
```

### Errors

| Error | Meaning |
| --- | --- |
| `SessionExpiredError` | `currentSlot >= session.expiresAtSlot` at build time. Re-create the session. |
| `SessionBootstrapError` | Returned by `createPasskeyWalletWithSession` when the wallet was created but session creation failed or timed out. `result.wallet` is still valid; retry `createSessionKey`. |
| `passkey-signed transaction requires unsupported non-sponsor signature(s)` | You called `account.send` with `signWith: { kind: 'passkey', signer }` against a session-backed wallet, or supplied instructions that require an extra non-sponsor transaction signature. Either pass `signWith: session` (session-key path), mint a direct wallet with `createDirectPasskeyWallet`, or compose the transaction manually with `client.sponsorAndSend`. |

### End-to-end reference

The full canonical flow — register → both wallets → session key → session-signed transfer → direct passkey-signed transfer — lives in [`solana-passkey-e2e`](https://github.com/zerodevapp/solana-passkey-e2e). The Playwright `real mode` spec drives the same code path against a local validator and a live passkey server, so it's the closest thing to a runnable production example.

## Documentation

### Core Concepts

- **Sponsorship RPC**: Create and manage transaction sponsorship
- **Fee Payer**: Get and set the sponsor's fee payer
- **Transaction Signing**: Handle transaction signing with sponsored fee payer
- **Utils**: Helper functions for common operations

### API Reference

#### `createSponsorshipRpc(config: SponsorshipConfig)`
Creates a sponsorship RPC client for interacting with the sponsorship server.

#### `sponsorTransaction(rpc, message)`
Sponsors a transaction and returns a `SponsorshipResponse`.
`response.signature` is the broadcast transaction signature, and `response.message` is the sponsored base64 wire transaction returned by the server.

#### `getFeePayer()`
Gets the sponsor's fee payer address from the sponsorship server.

### Passkey API (`passkey.*`)

All re-exported under both `import { passkey } from "..."` and as named top-level imports (`coseToCompressedP256`, `spkiToCompressedP256`, `extractCompressedP256`).

| Symbol | Purpose |
| --- | --- |
| `createBrowserPasskeySigner({ credentialId, publicKeyBytes, rpId })` | Build a `PasskeySigner` from a registered credential. |
| `createPasskeyWallet(params)` | Mint a session-backed swig wallet (use with `createSessionKey`). |
| `createDirectPasskeyWallet(params)` | Mint a direct-Secp256r1 swig wallet (use with `account.send({ signWith: { kind: 'passkey', signer } })`). |
| `createPasskeyWalletWithSession(params)` | Convenience: create the session-backed wallet **and** its first session key in one call. |
| `createSessionKey(params)` | Delegate a fresh `KeyPairSigner` as a time-bound authority on an existing wallet. |
| `buildCreatePasskeyWalletTx(params)` / `buildCreateDirectPasskeyWalletTx(params)` | Lower-level: return the unsigned `TransactionMessage` instead of sponsoring + broadcasting. |
| `computePasskeyChallenge(message)` | SHA-256 of the wire-message preimage used as the WebAuthn challenge. |
| `passkeySignerToSigningFn(signer)` | Adapter from `PasskeySigner` to `@swig-wallet/lib`'s `UpstreamSigningFn`. |
| `extractCompressedP256(cred)` | Pull a 33-byte compressed P-256 pubkey out of a WebAuthn `PublicKeyCredential`. |
| `coseToCompressedP256(cose)` / `spkiToCompressedP256(spki)` | Lower-level conversions for COSE and SPKI inputs. |
| `MAX_SESSION_SLOTS` | `216_000n` — swig's hard cap on session duration. |
| `SessionExpiredError`, `SessionBootstrapError` | Typed errors — see [Errors](#errors). |

### Account API

| Symbol | Purpose |
| --- | --- |
| `createZeroDevSponsorClient(params)` | High-level sponsor client with cached fee-payer lookup and `sponsorAndSend`. |
| `attachAccount({ wallet, client })` | Attach a `PasskeyWallet` and send swig-authorized instructions via `account.send` or `account.transferSol`. |

### Testing helpers (`@zerodev/solana-sponsorship-sdk/testing`)

| Symbol | Purpose |
| --- | --- |
| `createSoftwarePasskeySigner({ rpId })` | In-memory P-256 `PasskeySigner` for Node tests; no WebAuthn ceremony. |
| `buildClientDataJSON`, `buildAuthenticatorData` | Low-level helpers for constructing canonical WebAuthn assertion components in fixtures. |

## License

MIT License
