import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import {
  address,
  createKeyPairSignerFromPrivateKeyBytes,
  createSolanaRpc,
  getTransactionCodec,
  partiallySignTransaction,
} from "@solana/kit";
import { findAssociatedTokenPda, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { createZeroDevSponsorClient } from "../../dist/index.js";

function loopback(key) {
  const url = new URL(process.env[key]);
  assert.equal(url.protocol, "http:");
  assert.equal(url.hostname, "127.0.0.1");
  return url.href;
}

const fixture = JSON.parse(await readFile(process.env.SDK_WALLET_KEY_FILE, "utf8"));
const route = JSON.parse(await readFile(process.env.ROUTE_SNAPSHOT, "utf8"));
const wallet = await createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(fixture.seed));
const mint = address("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const wsol = address("So11111111111111111111111111111111111111112");
const sponsor = address(process.env.SPONSOR_PAYER);
const rent = 2_039_280n;
const delivery = 1_000_000n;
const input = 180_000n;
let quotes = 0;
let approvals = 0;
let mode;
let broadcastAttempts = 0;
let hiddenSignature;
let quoteResponse = route;

async function proxy(upstream, service) {
  const server = createServer(async (request, response) => {
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      const { method } = JSON.parse(body);
      const broadcasting = service === "rpc" && method === "sendTransaction";
      if (broadcasting) broadcastAttempts++;
      if (broadcasting && mode === "before-broadcast") {
        mode = undefined;
        response.destroy();
        return;
      }
      const upstreamResponse = await fetch(upstream, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        signal: AbortSignal.timeout(15_000),
      });
      const json = await upstreamResponse.text();
      if ((broadcasting && mode === "after-broadcast") ||
        (service === "provider" && method === "zd_sponsorSolanaTransaction" && mode === "lost-signature")) {
        assert.equal(upstreamResponse.status, 200);
        const reply = JSON.parse(json);
        hiddenSignature = broadcasting ? reply.result : reply.result.signature;
        assert.equal(typeof hiddenSignature, "string");
        mode = undefined;
        response.destroy();
        return;
      }
      response.writeHead(upstreamResponse.status, { "content-type": "application/json" }).end(json);
    } catch (error) {
      response.destroy(error);
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

const chainRpc = loopback("SOLANA_RPC_URL");
const providerProxy = await proxy(loopback("PROVIDER_URL"), "provider");
const rpcProxy = await proxy(chainRpc, "rpc");
const client = createZeroDevSponsorClient({
  projectId: process.env.PROJECT_ID,
  sponsorshipMode: "sign-only",
  chainId: Number(process.env.SOLANA_ATOMIC_CHAIN_ID),
  solanaRpcUrl: rpcProxy.url,
  sponsorshipRpcUrl: providerProxy.url,
  async getNativeSwap(request) {
    assert.equal(request.wallet, wallet.address);
    quotes++;
    return quoteResponse;
  },
});

const rpc = createSolanaRpc(chainRpc);
const codec = getTransactionCodec();
const ata = async (owner, tokenMint = mint) =>
  (await findAssociatedTokenPda({ owner, mint: tokenMint, tokenProgram: TOKEN_PROGRAM_ADDRESS }))[0];
const [source, fundedAta, nativeAta, walletWsol] = await Promise.all([
  ata(wallet.address), ata(address(fixture.recipient)), ata(address(fixture.nativeRecipient)), ata(wallet.address, wsol),
]);
const observed = async (keys) => (
  await rpc.getMultipleAccounts(keys, { encoding: "base64", commitment: "confirmed" }).send()
).value;
const quantity = (account) => Buffer.from(account.data[0], "base64").readBigUInt64LE(64);
const [payerBefore, walletBefore, sourceBefore] = await observed([sponsor, wallet.address, source]);
assert.equal(walletBefore.lamports, rent);
assert.equal(quantity(sourceBefore), 2n * delivery + input);
const approve = (funding) => async (wire, summary) => {
  approvals++;
  assert.equal(summary.transfer.amount, delivery);
  assert.equal(summary.expectedDeposit, rent);
  assert.equal(summary.maximumDeposit, rent);
  assert.equal(summary.sponsoredNetworkFee, 10_000n);
  if (funding) {
    assert.equal(summary.funding.maximumDebit, input);
    assert.equal(summary.expectedResidualSol, 991_203n);
  } else {
    assert.equal(summary.funding, undefined);
  }
  return codec.encode(await partiallySignTransaction([wallet.keyPair], codec.decode(wire)));
};
const fundedParams = {
  wallet: wallet.address, to: address(fixture.recipient), mint, amount: delivery, confirm: false,
};
const nativeParams = {
  ...fundedParams, to: address(fixture.nativeRecipient), payment: { source, mint, rawAmount: input },
};
const confirm = ({ signature, lastValidBlockHeight }) => client.confirm(signature, {
  lastValidBlockHeight, maxAttempts: 30, intervalMs: 100,
});
const status = async (signature) => (await rpc.getSignatureStatuses([signature]).send()).value[0];

try {
  await assert.rejects(client.transferToken({
    ...fundedParams,
    approve: async (wire) => {
      wire[wire.length - 1] ^= 1;
      return wire;
    },
  }), /approval changed transaction message/i);
  assert.equal(broadcastAttempts, 0);
  mode = "lost-signature";
  await assert.rejects(client.transferToken({ ...fundedParams, approve: approve(false) }), { name: "SponsorshipUnavailable" });
  assert.equal(broadcastAttempts, 0);
  assert.equal(await status(hiddenSignature), null);

  mode = "before-broadcast";
  const funded = await client.transferToken({ ...fundedParams, approve: approve(false) });
  assert.equal(funded.submission, "unknown");
  assert.equal(await status(funded.signature), null);
  assert.equal((await observed([sponsor]))[0].lamports, payerBefore.lamports);
  await rpc.sendTransaction(funded.signedTransaction, {
    encoding: "base64", skipPreflight: false, preflightCommitment: "confirmed",
  }).send();
  await confirm(funded);
  assert.equal(quotes, 0);
  const [walletAfterFunded, fundedTarget] = await observed([wallet.address, fundedAta]);
  assert.equal(walletAfterFunded, null);
  assert.equal(quantity(fundedTarget), delivery);

  quoteResponse = { ...route, transactionVersion: 1 };
  await assert.rejects(client.transferToken({ ...nativeParams, approve: approve(true) }), {
    name: "UnsupportedNativeFundingRoute",
  });
  quoteResponse = route;
  await assert.rejects(client.transferToken({
    ...nativeParams, payment: { ...nativeParams.payment, rawAmount: input - 1n }, approve: approve(true),
  }), { name: "UnsupportedNativeFundingRoute" });
  assert.equal(approvals, 2);
  assert.equal(broadcastAttempts, 1);

  mode = "after-broadcast";
  const native = await client.transferToken({ ...nativeParams, approve: approve(true) });
  assert.equal(native.submission, "unknown");
  assert.equal(native.signature, hiddenSignature);
  await confirm(native);
  await Promise.allSettled([1, 2].map(() => rpc.sendTransaction(native.signedTransaction, {
    encoding: "base64", skipPreflight: false, preflightCommitment: "confirmed",
  }).send()));
  assert.equal(quotes, 3);
  assert.equal(approvals, 3);
  assert.equal(broadcastAttempts, 2);
  const receipts = await Promise.all([funded, native].map(({ signature }) =>
    rpc.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).send()));
  const [payerAfter, walletAfter, sourceAfter, nativeTarget, wsolAccount] =
    await observed([sponsor, wallet.address, source, nativeAta, walletWsol]);
  for (const receipt of receipts) {
    assert.equal(receipt.meta.err, null);
    assert.equal(receipt.meta.fee, 10_000n);
  }
  assert.equal(payerBefore.lamports - payerAfter.lamports, receipts[0].meta.fee + receipts[1].meta.fee);
  assert.equal(walletAfter.lamports, 991_203n);
  assert.equal(quantity(sourceAfter), 0n);
  assert.equal(quantity(nativeTarget), delivery);
  assert.equal(nativeTarget.owner, TOKEN_PROGRAM_ADDRESS);
  assert.equal(nativeTarget.lamports, rent);
  assert.equal(wsolAccount, null);
  console.log("Funded and zero-SOL transactions landed once after dropped acknowledgements. Unapproved variants never broadcast.");
} finally {
  for (const { server } of [rpcProxy, providerProxy]) {
    server.close();
    server.closeAllConnections();
  }
}
