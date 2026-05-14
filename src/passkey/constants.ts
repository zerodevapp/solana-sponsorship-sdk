// Solana ~400ms slots: 24h ≈ 216,000 slots. Cap the root authority's
// session window at 24h so sessions can never outlive the wallet's
// security model. Per-session durations passed to createSessionKey may
// be shorter but never longer.
export const MAX_SESSION_SLOTS = 216_000n;
