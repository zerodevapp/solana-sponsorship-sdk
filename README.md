# Solana Sponsorship SDK

A TypeScript SDK for handling Solana transaction sponsorship, built with Bun.

## Installation

```bash
bun add @solana/kit @solana-program/system @zerodev/solana-sponsorship-sdk
```

## Quick Start

```typescript
import {
  createTransactionMessage,
  pipe,
  setTransactionMessageLifetimeUsingBlockhash,
  address,
  blockhash,
  lamports,
  createSolanaRpc,
  devnet,
  generateKeyPairSigner,
  partiallySignTransactionMessageWithSigners,
  appendTransactionMessageInstructions,
  setTransactionMessageFeePayerSigner,
  createNoopSigner,
} from "@solana/kit";
import { getTransferSolInstruction } from "@solana-program/system";
import { sponsorTransaction, createSponsorshipRpc } from "@zerodev/solana-sponsorship-sdk";

async function main() {
  // Create RPC clients
  const sponsorshipRpc = createSponsorshipRpc({
    endpoint: `https://rpc.zerodev.app/api/v3/svm/${PROJECT_ID}/chain/9034109931`,
  });
  const solanaRpc = createSolanaRpc(devnet("https://api.devnet.solana.com"));

  // Get a recent blockhash
  const { value: { blockhash: recentBlockhash, lastValidBlockHeight } } = 
    await solanaRpc.getLatestBlockhash({ commitment: "finalized" }).send();

  // Generate test keypairs
  const fromKeypair = await generateKeyPairSigner();
  const toKeypair = await generateKeyPairSigner();

  // Create transfer instruction
  const transferInstruction = getTransferSolInstruction({
    source: fromKeypair,
    destination: toKeypair.address,
    amount: lamports(0n),
  });

  // Get fee payer from sponsorship server
  const feePayer = await sponsorshipRpc.getFeePayer().send();

  // Create and sponsor the transaction
  const sponsoredMessage = await pipe(
    createTransactionMessage({ version: "legacy" }),
    (message) => setTransactionMessageFeePayerSigner(
      createNoopSigner(address(feePayer)),
      message
    ),
    (message) => appendTransactionMessageInstructions(
      [transferInstruction],
      message
    ),
    (message) => setTransactionMessageLifetimeUsingBlockhash(
      {
        blockhash: blockhash(recentBlockhash),
        lastValidBlockHeight,
      },
      message
    )
  );

  // Sign and sponsor the transaction
  const signedMessage = await partiallySignTransactionMessageWithSigners(sponsoredMessage);
  const response = await sponsorTransaction(sponsorshipRpc, signedMessage);
  console.log(
    `Sponsored and broadcast by server: https://explorer.solana.com/tx/${response.signature}?cluster=devnet`
  );
}
```

## Usage with Privy

With Privy, the wallet is managed for you. Instead of `partiallySignTransactionMessageWithSigners`, compile the transaction to bytes and use Privy's `signTransaction`:

```typescript
import { compileTransaction, getTransactionEncoder, getTransactionDecoder } from "@solana/kit";
import { useSignTransaction } from "@privy-io/react-auth/solana";

// Inside your React component:
const { signTransaction } = useSignTransaction();

// Build the transaction message with pipe() as in Quick Start, then:
const unsignedTx = compileTransaction(message);
const encoded = new Uint8Array(getTransactionEncoder().encode(unsignedTx));

// Sign with Privy, then decode and sponsor
const { signedTransaction } = await signTransaction({ transaction: encoded, wallet });
const decoded = getTransactionDecoder().decode(signedTransaction);
const result = await sponsorTransaction(sponsorshipRpc, decoded);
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

## License

MIT License
