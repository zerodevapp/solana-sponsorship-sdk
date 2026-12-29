import { expect, it } from "bun:test";
import { address, createSolanaRpcFromTransport, getBase64Decoder } from "@solana/kit";
import { AccountState, getTokenEncoder, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { prepareRecipientAta } from "../../client/associated-token-preparation.js";

const system = address("11111111111111111111111111111111");
const payer = address("7dYf3erZggzRtvxXuWkqSuXibDp23yioPt5e2rKGV4kC");
const owner = address("GskjmEDFy3QaMSXrZY3LFQ6evJouKKZmevSv3D3j1uJy");
const mint = address("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const bytes = getTokenEncoder().encode({
  mint, owner, amount: 0n, delegate: null, state: AccountState.Initialized,
  isNative: null, delegatedAmount: 0n, closeAuthority: null,
});

function rpc(account: null | { owner: string; lamports: number; data: [string, "base64"]; executable: boolean }) {
  const methods: string[] = [];
  const rpc = createSolanaRpcFromTransport(async <T>({ payload }: { payload: unknown }) => {
    const { id, method } = payload as { id: string; method: string };
    methods.push(method);
    const result = method === "getMinimumBalanceForRentExemption"
      ? 2_039_280
      : { context: { slot: 9 }, value: account };
    return { jsonrpc: "2.0", id, result } as T;
  });
  return { rpc, methods };
}

it("leaves an existing validated recipient account alone without querying rent", async () => {
  const fixture = rpc({ owner: TOKEN_PROGRAM_ADDRESS, lamports: 2_039_280,
    data: [getBase64Decoder().decode(bytes), "base64"], executable: false });
  const result = await prepareRecipientAta(fixture.rpc, { payer, owner, mint });
  expect(result).toMatchObject({ instruction: null, expectedDeposit: 0n, maximumDeposit: 0n });
  expect(fixture.methods).toEqual(["getAccountInfo"]);
});

it("assigns the wallet as payer and separates actual top-up from maximum rent", async () => {
  const fixture = rpc({ owner: system, lamports: 890_880, data: ["", "base64"], executable: false });
  const result = await prepareRecipientAta(fixture.rpc, { payer, owner, mint });
  expect(result.expectedDeposit).toBe(1_148_400n);
  expect(result.maximumDeposit).toBe(2_039_280n);
  expect(result.instruction?.accounts[0].address).toBe(payer);
});

it("refuses an account controlled by another program", async () => {
  const fixture = rpc({ owner: mint, lamports: 3_000_000, data: ["", "base64"], executable: false });
  await expect(prepareRecipientAta(fixture.rpc, { payer, owner, mint })).rejects.toThrow("recipient token account");
});
