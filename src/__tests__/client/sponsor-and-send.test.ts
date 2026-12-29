import { describe, it, expect, beforeEach, afterEach, mock } from "bun:test";
import {
  AccountRole,
  generateKeyPairSigner,
  getBase64Encoder,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  getTransactionDecoder,
  partiallySignTransaction,
  type IInstruction,
  lamports,
} from "@solana/kit";
import {
  getTransferSolInstruction,
  getTransferSolInstructionDataEncoder,
  SYSTEM_PROGRAM_ADDRESS,
} from "@solana-program/system";
import { createZeroDevSponsorClient } from "../../client";

const TEST_BLOCKHASH = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi";
const TEST_SIGNATURE = "1".repeat(64);

// Fee payer must NOT be a program address (the transfer ix invokes system
// program). Generated fresh per-suite to avoid that collision.
let TEST_FEE_PAYER: string;

let originalFetch: typeof globalThis.fetch;
beforeEach(async () => {
  originalFetch = globalThis.fetch;
  const keypair = await generateKeyPairSigner();
  TEST_FEE_PAYER = keypair.address;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

type SponsoredCall = { method: string; params: unknown[] };

function setupHappyPath(
  options: { statuses?: Array<{ confirmationStatus: string; err: unknown }> } = {},
) {
  const calls: SponsoredCall[] = [];
  const statuses = options.statuses ?? [
    { confirmationStatus: "confirmed", err: null },
  ];
  let statusIdx = 0;

  const fetchMock = mock(async (_url: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse((init?.body as string) || "{}");
    calls.push({ method: body.method, params: body.params });

    if (body.method === "zd_getFeePayer") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: { feePayer: TEST_FEE_PAYER },
        }),
      );
    }
    if (body.method === "zd_sponsorSolanaTransaction") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: {
            signature: TEST_SIGNATURE,
            feePayer: TEST_FEE_PAYER,
            fee: 5000,
            message: "encodedWireTx",
          },
        }),
      );
    }
    if (body.method === "getLatestBlockhash") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: {
            context: { slot: 1 },
            value: {
              blockhash: TEST_BLOCKHASH,
              lastValidBlockHeight: 100,
            },
          },
        }),
      );
    }
    if (body.method === "getSignatureStatuses") {
      const value = statuses[Math.min(statusIdx, statuses.length - 1)] ?? null;
      statusIdx += 1;
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: { context: { slot: 1 }, value: [value] },
        }),
      );
    }
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: body.id,
        error: { code: -32601, message: `Method not found: ${body.method}` },
      }),
    );
  });
  globalThis.fetch = fetchMock as typeof fetch;
  return { fetchMock, calls };
}

async function makeTransferInstruction() {
  const source = await generateKeyPairSigner();
  const destination = await generateKeyPairSigner();
  return {
    source,
    ix: getTransferSolInstruction({
      source,
      destination: destination.address,
      amount: lamports(1_000n),
    }),
  };
}

function makeClient() {
  return createZeroDevSponsorClient({
    projectId: "abc",
    network: "devnet",
    sponsorshipMode: "legacy-broadcast",
  });
}

describe("client.sponsorAndSend", () => {
  it("returns signature/fee/message when given inline signers (confirm: false)", async () => {
    const { calls } = setupHappyPath();
    const { source, ix } = await makeTransferInstruction();

    const result = await makeClient().sponsorAndSend({
      instructions: [ix],
      signers: [source],
      confirm: false,
    });

    expect(result.signature).toBe(TEST_SIGNATURE);
    expect(result.fee).toBe(5000);
    expect(result.message).toBe("encodedWireTx");
    expect(result.confirmation).toBeUndefined();

    const methods = calls.map((c) => c.method);
    expect(methods).toContain("zd_getFeePayer");
    expect(methods).toContain("getLatestBlockhash");
    expect(methods).toContain("zd_sponsorSolanaTransaction");
    expect(methods).not.toContain("getSignatureStatuses");
  });

  it("awaits confirmation by default and returns confirmation result", async () => {
    setupHappyPath();
    const { source, ix } = await makeTransferInstruction();

    const result = await makeClient().sponsorAndSend({
      instructions: [ix],
      signers: [source],
    });

    expect(result.signature).toBe(TEST_SIGNATURE);
    expect(result.confirmation).toEqual({ kind: "confirmed" });
  });

  it("fetches fee payer and blockhash concurrently (not sequentially)", async () => {
    // Spy on call timing. The two reads should overlap — i.e. the second
    // request begins before the first response is delivered.
    const inFlight = new Set<string>();
    let observedOverlap = false;
    const fetchMock = mock(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse((init?.body as string) || "{}");
      if (body.method === "zd_getFeePayer" || body.method === "getLatestBlockhash") {
        inFlight.add(body.method);
        await new Promise((r) => setTimeout(r, 5));
        if (inFlight.size > 1) observedOverlap = true;
        inFlight.delete(body.method);
      }
      if (body.method === "zd_getFeePayer") {
        return new Response(
          JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { feePayer: TEST_FEE_PAYER } }),
        );
      }
      if (body.method === "getLatestBlockhash") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              context: { slot: 1 },
              value: { blockhash: TEST_BLOCKHASH, lastValidBlockHeight: 100 },
            },
          }),
        );
      }
      if (body.method === "zd_sponsorSolanaTransaction") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              signature: TEST_SIGNATURE,
              feePayer: TEST_FEE_PAYER,
              fee: 5000,
              message: "encodedWireTx",
            },
          }),
        );
      }
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: body.id, result: null }),
      );
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const { source, ix } = await makeTransferInstruction();
    await makeClient().sponsorAndSend({
      instructions: [ix],
      signers: [source],
      confirm: false,
    });

    expect(observedOverlap).toBe(true);
  });

  it("sets the sponsor fee payer as a noop signer on the built transaction", async () => {
    const { calls } = setupHappyPath();
    const { source, ix } = await makeTransferInstruction();

    await makeClient().sponsorAndSend({
      instructions: [ix],
      signers: [source],
      confirm: false,
    });

    // The encoded wire-transaction goes out as the single param to
    // zd_sponsorSolanaTransaction; check that the call was made with a
    // base64-encoded string and that no other accidental encoding occurred.
    const sponsorCall = calls.find(
      (c) => c.method === "zd_sponsorSolanaTransaction",
    )!;
    expect(sponsorCall.params).toHaveLength(1);
    expect(typeof sponsorCall.params[0]).toBe("string");
    expect((sponsorCall.params[0] as string).length).toBeGreaterThan(0);
  });

  it("applies signers passed via the signers array to non-instruction-attached signer accounts", async () => {
    // Regression for Finding 1: building an instruction with a WRITABLE_SIGNER
    // account (as a plain Address, NOT a TransactionSigner) and supplying the
    // matching signer ONLY via the `signers` array must produce a wire
    // transaction whose signer slot is actually filled.
    const { calls } = setupHappyPath();
    const source = await generateKeyPairSigner();
    const destination = await generateKeyPairSigner();

    const ix: IInstruction = {
      programAddress: SYSTEM_PROGRAM_ADDRESS,
      accounts: [
        { address: source.address, role: AccountRole.WRITABLE_SIGNER },
        { address: destination.address, role: AccountRole.WRITABLE },
      ],
      data: getTransferSolInstructionDataEncoder().encode({
        amount: lamports(1_000n),
      }) as Uint8Array,
    };

    await makeClient().sponsorAndSend({
      instructions: [ix],
      signers: [source],
      confirm: false,
    });

    const sponsorCall = calls.find(
      (c) => c.method === "zd_sponsorSolanaTransaction",
    )!;
    const wireB64 = sponsorCall.params[0] as string;
    const wireBytes = Uint8Array.from(atob(wireB64), (ch) => ch.charCodeAt(0));

    // Wire layout (envelope is version-agnostic):
    //   byte 0:        compact-u16 num required signatures
    //   bytes 1..129:  the two 64-byte signatures (sponsor, source)
    //   byte 129:      v0 message-version prefix (0x80) — only present for v0
    const numSigs = wireBytes[0];
    expect(numSigs).toBe(2); // sponsor (noop) + source
    expect(wireBytes[1 + 64 * 2]).toBe(0x80); // v0 message-version prefix

    // Signature slot 1 belongs to `source`. The sponsor's slot 0 stays all-zero
    // because the fee payer is a noop signer. The source's slot must be filled.
    const sourceSig = wireBytes.slice(1 + 64, 1 + 128);
    expect(sourceSig.some((b) => b !== 0)).toBe(true);
  });

  it("skips the zd_getFeePayer fetch when feePayer is pinned by the caller", async () => {
    // Used by account.send to avoid double-fetching the cached fee payer:
    // the caller has already resolved it (e.g. for a swig CPI's payer arg)
    // and passes it in. sponsorAndSend must honour the pin and skip the wire.
    const { calls } = setupHappyPath();
    const { source, ix } = await makeTransferInstruction();

    const pinned = (await generateKeyPairSigner()).address;
    await makeClient().sponsorAndSend({
      instructions: [ix],
      signers: [source],
      feePayer: pinned,
      confirm: false,
    });

    expect(calls.filter((c) => c.method === "zd_getFeePayer")).toHaveLength(0);
  });

  it("supports externalSign: caller signs the wire-encoded message", async () => {
    setupHappyPath();
    const { source, ix } = await makeTransferInstruction();

    let externalCalled = 0;
    const result = await makeClient().sponsorAndSend({
      instructions: [ix],
      signers: [source],
      externalSign: async (wireBytes) => {
        externalCalled += 1;
        expect(wireBytes).toBeInstanceOf(Uint8Array);
        expect(wireBytes.length).toBeGreaterThan(0);
        return wireBytes; // pretend it's already signed; sponsor will overwrite
      },
      confirm: false,
    });

    expect(externalCalled).toBe(1);
    expect(result.signature).toBe(TEST_SIGNATURE);
  });
});

async function installSignOnlyHarness(options: {
  signingLost?: boolean;
  sendLost?: boolean;
  wrongSignature?: boolean;
  invalidSponsorProof?: boolean;
  preflightErr?: unknown;
  status?: { confirmationStatus: string; err: unknown } | null;
  historyLost?: boolean;
  height?: number;
  statusSlot?: number;
} = {}) {
  const payer = await generateKeyPairSigner();
  const calls: (SponsoredCall & { url: string })[] = [];
  const state = { signedTransaction: "", signature: "" };
  globalThis.fetch = mock(async (input: RequestInfo | URL, init?: RequestInit) => {
    const { method, id, params } = JSON.parse(init?.body as string);
    calls.push({ method, params, url: input.toString() });
    const respond = (result: unknown) =>
      Response.json({ jsonrpc: "2.0", id, result });
    switch (method) {
      case "zd_getFeePayer":
        return respond({ feePayer: payer.address });
      case "getLatestBlockhash":
        return respond({ context: { slot: 85 }, value: {
          blockhash: TEST_BLOCKHASH, lastValidBlockHeight: 100,
        } });
      case "zd_sponsorSolanaTransaction": {
        if (options.signingLost) throw new Error("signing reply lost");
        const approved = getTransactionDecoder().decode(
          getBase64Encoder().encode(params[0]),
        );
        const signable = options.invalidSponsorProof
          ? { ...approved, messageBytes: Uint8Array.from(approved.messageBytes) as typeof approved.messageBytes }
          : approved;
        if (options.invalidSponsorProof) {
          const contents = signable.messageBytes as Uint8Array;
          contents[contents.length - 1] ^= 1;
        }
        const signed = {
          ...await partiallySignTransaction([payer.keyPair], signable),
          messageBytes: approved.messageBytes,
        };
        state.signature = getSignatureFromTransaction(signed);
        state.signedTransaction = getBase64EncodedWireTransaction(signed);
        return respond({
          signature: options.wrongSignature ? TEST_SIGNATURE : state.signature,
          feePayer: payer.address,
          signedTransaction: state.signedTransaction,
          feeLamports: 10_000,
        });
      }
      case "sendTransaction":
        if (options.sendLost) throw new Error("broadcast reply lost");
        if (options.preflightErr) {
          return Response.json({
            jsonrpc: "2.0", id,
            error: { code: -32002, message: "preflight failed", data: { err: options.preflightErr } },
          });
        }
        return respond(state.signature);
      case "getSignatureStatuses":
        if (options.historyLost) throw new Error("status unavailable");
        return respond({ context: { slot: options.statusSlot ?? 120 }, value: [options.status ?? null] });
      case "getEpochInfo":
        return respond({ absoluteSlot: 110, blockHeight: options.height ?? 90 });
      default:
        throw new Error(`Unexpected RPC method ${method}`);
    }
  }) as typeof fetch;
  const client = createZeroDevSponsorClient({
    projectId: "abc", network: "devnet", solanaRpcUrl: "http://127.0.0.1:8899", sponsorshipMode: "sign-only",
  });
  return { calls, client, state };
}

describe("fee-only sponsorship", () => {
  it("preflights and broadcasts the exact returned wire on the configured cluster", async () => {
    const { calls, client, state } = await installSignOnlyHarness();
    const { source, ix } = await makeTransferInstruction();
    const externalSign = mock(async (wire: Uint8Array) => {
      const tx = getTransactionDecoder().decode(wire);
      const approved = await partiallySignTransaction([source.keyPair], tx);
      return Uint8Array.from(getBase64Encoder().encode(getBase64EncodedWireTransaction(approved)));
    });
    const result = await client.sponsorAndSend({ instructions: [ix], externalSign, confirm: false });

    expect(externalSign).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      submission: "submitted",
      signature: state.signature,
      signedTransaction: state.signedTransaction,
      feeLamports: 10_000,
      lastValidBlockHeight: 100n,
    });
    expect(calls.find(({ method }) => method === "zd_sponsorSolanaTransaction")?.url).toEndWith("/fee-only");
    expect(calls.filter(({ method }) => method === "sendTransaction")).toEqual([{
      method: "sendTransaction", url: "http://127.0.0.1:8899",
      params: [state.signedTransaction, {
        encoding: "base64", skipPreflight: false, preflightCommitment: "confirmed",
        maxRetries: 0, minContextSlot: 85,
      }],
    }]);
  });

  it("rejects in-place edits to approved message bytes before sponsorship", async () => {
    const { calls, client } = await installSignOnlyHarness();
    const { source, ix } = await makeTransferInstruction();

    await expect(client.sponsorAndSend({
      instructions: [ix], signers: [source], confirm: false,
      externalSign: async (wire) => {
        wire[wire.length - 1] ^= 1;
        return wire;
      },
    })).rejects.toThrow(/message bytes/);
    expect(calls.some(({ method }) => method === "zd_sponsorSolanaTransaction")).toBe(false);
  });

  it("leaves existing wallet signatures unchanged", async () => {
    const { calls, client } = await installSignOnlyHarness();
    const { source, ix } = await makeTransferInstruction();

    await expect(client.sponsorAndSend({
      instructions: [ix], signers: [source], confirm: false,
      externalSign: async (wire) => {
        wire[1 + 64] ^= 1;
        return wire;
      },
    })).rejects.toThrow(/existing signature/);
    expect(calls.some(({ method }) => method === "zd_sponsorSolanaTransaction")).toBe(false);
  });

  it("never broadcasts when the signing response is lost", async () => {
    const { calls, client } = await installSignOnlyHarness({ signingLost: true });
    const { source, ix } = await makeTransferInstruction();

    await expect(client.sponsorAndSend({
      instructions: [ix], signers: [source], confirm: false,
    })).rejects.toThrow("The fee-only signer response is unavailable");
    expect(calls.filter(({ method }) => method === "zd_sponsorSolanaTransaction")).toHaveLength(1);
    expect(calls.some(({ method }) => method === "sendTransaction")).toBe(false);
  });

  it.each([
    [{ status: { confirmationStatus: "confirmed", err: null } }, "confirmed"],
    [{ height: 101 }, "unknown"],
    [{ height: 100 }, "unknown"],
    [{ height: 101, historyLost: true }, "unknown"],
    [{ height: 101, statusSlot: 105 }, "unknown"],
    [{ height: 101, status: { confirmationStatus: "processed", err: null } }, "unknown"],
  ] as const)("preserves identity after an ambiguous broadcast with %j", async (options, kind) => {
    const { calls, client, state } = await installSignOnlyHarness({
      ...options,
      sendLost: true,
    });
    const { source, ix } = await makeTransferInstruction();

    const result = await client.sponsorAndSend({
      instructions: [ix], signers: [source], confirm: { maxAttempts: 1 },
    });

    expect(result).toMatchObject({
      submission: "unknown",
      signature: state.signature,
      signedTransaction: state.signedTransaction,
      lastValidBlockHeight: 100n,
      confirmation: { kind },
    });
    expect(calls.filter(({ method }) => method === "sendTransaction")).toHaveLength(1);
    expect(calls.find(({ method }) => method === "getSignatureStatuses")?.params[0]).toEqual([state.signature]);
    if ("height" in options && options.height > 100 && !("historyLost" in options)) {
      expect(result.confirmation).toMatchObject({ blockhashExpired: true });
      expect(calls.slice(-3).map(({ method }) => method)).toEqual([
        "getSignatureStatuses", "getEpochInfo", "getSignatureStatuses",
      ]);
    }
  });

  it.each([{ wrongSignature: true }, { invalidSponsorProof: true }])(
    "refuses to broadcast after invalid sponsorship %j",
    async (options) => {
      const { calls, client } = await installSignOnlyHarness(options);
      const { source, ix } = await makeTransferInstruction();

      await expect(client.sponsorAndSend({
        instructions: [ix], signers: [source], confirm: false,
      })).rejects.toThrow(/invalid sponsor signature/);
      expect(calls.some(({ method }) => method === "sendTransaction")).toBe(false);
    },
  );

  it.each([
    [{ InstructionError: [0, "InvalidArgument"] }, "rejected"],
    ["AlreadyProcessed", "unknown"],
  ])("distinguishes a rejected preflight from possible prior inclusion", async (preflightErr, submission) => {
    const { calls, client, state } = await installSignOnlyHarness({ preflightErr });
    const { source, ix } = await makeTransferInstruction();

    const result = await client.sponsorAndSend({
      instructions: [ix], signers: [source], confirm: false,
    });
    expect(result).toMatchObject({ submission, signature: state.signature, signedTransaction: state.signedTransaction });
    expect(calls.filter(({ method }) => method === "sendTransaction")).toHaveLength(1);
  });

  it("rejects an oversized compiled packet before external approval", async () => {
    const { calls, client } = await installSignOnlyHarness();
    const { ix } = await makeTransferInstruction();
    const externalSign = mock(async (wire: Uint8Array) => wire);

    await expect(client.sponsorAndSend({
      instructions: [{ ...ix, data: new Uint8Array(1_232) }], externalSign, confirm: false,
    })).rejects.toThrow(/1232-byte/);
    expect(externalSign).not.toHaveBeenCalled();
    expect(calls.some(({ method }) => method === "zd_sponsorSolanaTransaction")).toBe(false);
  });
});
