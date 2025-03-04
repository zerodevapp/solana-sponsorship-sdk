# Solana Sponsor SDK

A TypeScript SDK for handling Solana transaction sponsorship, built with Bun.

## Features

- 🚀 Modern, functional API design
- 📦 Tree-shakeable exports
- 💪 Full TypeScript support
- ⚡ Built with Bun
- 🔒 Secure transaction handling
- 🎯 Zero-dependency core

## Installation

```bash
bun add solana-sponsor-sdk
```

## Quick Start

```typescript
import { createSponsor, sponsorTransaction } from 'solana-sponsor-sdk'

// Create a sponsor instance
const sponsor = createSponsor({
  endpoint: 'https://api.mainnet-beta.solana.com',
  commitment: 'confirmed'
})

// Sponsor a transaction
const result = await sponsorTransaction({
  transaction: yourTransaction,
  sponsor,
  config: {
    maxFee: 0.01
  }
})
```

## Documentation

### Core Concepts

- **Sponsors**: Create and manage transaction sponsors
- **Actions**: Execute sponsored transactions
- **Utils**: Helper functions for common operations

For detailed documentation, visit [docs link].

## Contributing

Contributions are welcome! Please read our contributing guidelines before submitting PRs.

## License

MIT License 