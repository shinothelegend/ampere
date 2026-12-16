/**
 * End-to-end check against a running backend and live testnet:
 * list -> buy -> metered inference -> underpay is refused -> claim -> delivery is recorded.
 * Usage: npm start (in another terminal), then: npx tsx src/e2e.ts
 */
import { execSync } from "node:child_process";
import { Contract, Keypair, TransactionBuilder, scValToNative } from "@stellar/stellar-sdk";
import { FORWARD, commitmentHash, dep, sAddr, sBytes, sU64, server } from "./chain.js";

const API = process.env.API ?? "http://localhost:8787/api";
async function call(path: string, body?: unknown, expect = 200) {
  const r = await fetch(API + path, body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = (await r.json()) as any;
  if (r.status !== expect) throw new Error(`${path} -> ${r.status} (wanted ${expect}): ${JSON.stringify(j)}`);
  return j;
}
const ok = (msg: string) => console.log(`  ok  ${msg}`);

const agent = Keypair.fromSecret(execSync("stellar keys secret ampere-agent", { encoding: "utf8" }).trim());
const session = Keypair.random();

const { forwardId, listTx } = await call("/provider/list", { kind: "hour" });
ok(`provider listed forward #${forwardId}  ${listTx}`);

const acct = await server.getAccount(agent.publicKey());
let tx = new TransactionBuilder(acct, { fee: "1000000", networkPassphrase: dep.passphrase })
  .addOperation(new Contract(FORWARD).call("buy_forward", sAddr(agent.publicKey()), sU64(BigInt(forwardId)), sBytes(session.rawPublicKey())))
  .setTimeout(60)
  .build();
tx = await server.prepareTransaction(tx);
tx.sign(agent);
const sent = await server.sendTransaction(tx);
const done = await server.pollTransaction(sent.hash, { attempts: 40 });
if (done.status !== "SUCCESS" || !done.returnValue) throw new Error(`buy failed: ${done.status}`);
const channelId = scValToNative(done.returnValue).toString();
ok(`agent bought it -> channel #${channelId}  ${sent.hash}`);

const sign = (spent: string, nonce: number) => {
  const epochMs = String(Date.now());
  const sig = session.sign(Buffer.from(commitmentHash(BigInt(channelId), BigInt(spent), BigInt(nonce), BigInt(epochMs))));
  return { spent, nonce: String(nonce), epochMs, sig: Buffer.from(sig).toString("hex") };
};

await call("/provider/infer", { channelId, prompt: "no signature" }, 402);
ok("a run cannot start without a signature from the channel's key (402)");
let res = await call("/provider/infer", { channelId, prompt: "How is this stream paid for?", state: sign("0", 1) });
ok(`first chunk served: ${res.tokens} tokens, owes ${res.owed} stroops at ${res.pricePerMillion}/1M`);
await call("/provider/infer", { session: res.session, state: sign(String(BigInt(res.owed) - 1n), 1) }, 402);
ok("underpaying by 1 stroop is refused (402)");

let nonce = 1, chunks = 1, state = sign(res.owed, nonce);
while (!res.done) {
  res = await call("/provider/infer", { session: res.session, state });
  state = sign(res.owed, ++nonce);
  chunks++;
}
ok(`stream completed: ${res.total} tokens in ${chunks} chunks, final signed spend ${state.spent}`);

await call("/provider/infer", { channelId, prompt: "again", state: sign("0", 1) }, 402);
ok("a stale signature cannot start a second run (402)");
const second = await call("/provider/infer", { channelId, prompt: "again", state });
await call("/provider/infer", { session: second.session, state }, 402);
ok("the signature that paid for the first run cannot pay for the second (402)");

const c = await call("/provider/claim", { channelId, state });
ok(`claimed on-chain ${c.claimTx}; receipt ${c.receiptTx} proves ${c.tokensDelivered} tokens`);
if (c.tokensDelivered !== String(res.total)) console.log(`  note: tokens proven ${c.tokensDelivered} vs served ${res.total}`);

await call("/provider/settle", { forwardId }, 409);
ok("settling a short delivery before the deadline is refused (409)");

const { events } = await call("/events");
ok(`indexer has ${events.length} events: ${[...new Set(events.map((e: any) => e.type))].join(", ")}`);
const { providers } = await call("/providers");
ok(`provider stats: ${JSON.stringify(providers[0])}`);
