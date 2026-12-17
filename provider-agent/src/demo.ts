/**
 * Scripted provider + agent that drive REAL Ampere activity on Stellar testnet.
 *
 *   npm run demo -- full     list -> buy -> stream -> claim -> receipt -> settle (delivered)
 *   npm run demo -- slash    list -> buy -> stream 50% -> epoch and dispute window pass -> settle (slashed) -> refund
 *   npm run demo -- list     leave an open listing on the market
 *
 * What is real: every transaction, balance and signature below.
 * What is simulated: the "model". Text is produced by a deterministic generator
 * that counts tokens; it is not an LLM. The metering, signing and settlement
 * around it are the real protocol.
 */
import { Keypair } from "@stellar/stellar-sdk";
import {
  USDC, LOT, dep, providerKey, agentKey, send, read, commitmentHash, ledgerNow,
  waitUntilLedgerPast, sAddr, sI128, sU64, sStr, sBytes, fmtUsdc, explorerContract,
} from "./chain.js";

const STRIKE = 2n * USDC; // 2 USDC per 1M tokens
const LOTS = 2n; // 2M tokens
const TOKENS = LOTS * LOT;
const NOTIONAL = LOTS * STRIKE;
const TICK_TOKENS = 100_000n; // metering tick: the agent signs a state every 100k tokens
const TICK_COST = (TICK_TOKENS * STRIKE) / LOT; // exact: 0.2 USDC
const TICKS = Number(TOKENS / TICK_TOKENS);

const provider = providerKey();
const agent = agentKey();
const { channel, bond, forward } = dep.contracts;

async function ensureBond(min: bigint) {
  const free = await read<bigint>(bond, "free_of", [sAddr(provider.publicKey())]);
  if (free >= min) {
    console.log(`  bond ok: ${fmtUsdc(free)} free`);
    return;
  }
  const top = min - free + 20n * USDC;
  await send(provider, bond, "post_bond", [sAddr(provider.publicKey()), sI128(top)]);
}

/** Smallest dispute window the forward contract accepts, so the slash demo stays short. */
const DISPUTE_SECS = 60;

/** Lists a forward. `deadline` is when it can be settled short: the delivery epoch plus the dispute window. */
async function listForward(epochInSecs: number): Promise<{ id: bigint; epoch: number; deadline: number }> {
  const epoch = (await ledgerNow()) + epochInSecs;
  const r = await send<bigint>(provider, forward, "list_forward", [
    sAddr(provider.publicKey()), sStr("llama-3-70b"), sU64(TOKENS), sI128(STRIKE), sU64(epoch), sU64(DISPUTE_SECS),
  ]);
  return { id: r.value, epoch, deadline: epoch + DISPUTE_SECS };
}

/** The agent buys; the forward contract opens the channel whose deposit is the escrow. */
async function buy(id: bigint, commitKey: Keypair): Promise<bigint> {
  const r = await send<bigint>(agent, forward, "buy_forward", [
    sAddr(agent.publicKey()), sU64(id), sBytes(Buffer.from(commitKey.rawPublicKey())),
  ]);
  return r.value;
}

/** Deterministic stand-in for model output; one string per metering tick. */
const WORDS = "the grid carries current from every model to every agent and each token has a price at the meter".split(" ");
const chunk = (tick: number) => Array.from({ length: 4 }, (_, i) => WORDS[(tick * 4 + i) % WORDS.length]).join(" ");

/**
 * Stream `ticks` metering ticks. The agent signs a cumulative state per tick
 * (off-chain); the provider verifies it locally and keeps the highest, then
 * claims on-chain every `claimEvery` ticks and at the end.
 */
async function stream(channelId: bigint, commitKey: Keypair, ticks: number, claimEvery = 5) {
  let best: { spent: bigint; nonce: bigint; ms: bigint; sig: Buffer } | null = null;
  let claimed = 0n;
  for (let t = 1; t <= ticks; t++) {
    const spent = BigInt(t) * TICK_COST;
    const nonce = BigInt(t);
    const ms = BigInt(Date.now());
    const sig = Buffer.from(commitKey.sign(commitmentHash(channel, channelId, spent, nonce, ms))); // agent, off-chain
    const ok = Keypair.fromPublicKey(commitKey.publicKey()).verify(
      commitmentHash(channel, channelId, spent, nonce, ms), sig,
    ); // provider, off-chain
    if (!ok) throw new Error("agent signed a bad state");
    best = { spent, nonce, ms, sig };
    process.stdout.write(`\r  tick ${String(t).padStart(2)}/${ticks}  "${chunk(t)}"  spent ${fmtUsdc(spent)}   `);
    if (t % claimEvery === 0 || t === ticks) {
      process.stdout.write("\n");
      if (best.spent > claimed) {
        await send(provider, channel, "claim", [sU64(channelId), sI128(best.spent), sU64(best.nonce), sU64(best.ms), sBytes(best.sig)], "channel_claim");
        claimed = best.spent;
      }
    }
  }
}

async function checkLocalHashMatchesContract(channelId: bigint) {
  const local = commitmentHash(channel, channelId, 123n, 4n, 5n);
  const onchain = await read<Buffer>(channel, "commitment_hash", [sU64(channelId), sI128(123n), sU64(4n), sU64(5n)]);
  if (Buffer.compare(local, Buffer.from(onchain)) !== 0) throw new Error("client commitment hash != contract");
  console.log("  client commitment hash matches the contract's");
}

async function full() {
  console.log(`\nFULL DELIVERY  ${TOKENS} tokens @ ${fmtUsdc(STRIKE)}/1M  notional ${fmtUsdc(NOTIONAL)}`);
  await ensureBond((NOTIONAL * 11n) / 10n);
  const { id } = await listForward(420);
  const commitKey = Keypair.random();
  const ch = await buy(id, commitKey);
  console.log(`  forward #${id} -> channel #${ch}`);
  await checkLocalHashMatchesContract(ch);
  await stream(ch, commitKey, TICKS);
  const tokens = await send<bigint>(provider, forward, "submit_delivery_receipt", [sU64(id)]);
  console.log(`  receipt proves ${tokens.value} tokens`);
  await send(provider, forward, "settle_forward", [sU64(id)]);
  const f = await read<{ status: { tag?: string } | string[] }>(forward, "get_forward", [sU64(id)]);
  console.log("  final:", JSON.stringify(f.status, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
}

async function slash() {
  console.log(`\nSHORT DELIVERY (50%)  ${TOKENS} tokens committed`);
  await ensureBond((NOTIONAL * 11n) / 10n);
  const { id, deadline } = await listForward(150);
  const commitKey = Keypair.random();
  const ch = await buy(id, commitKey);
  console.log(`  forward #${id} -> channel #${ch}`);
  await stream(ch, commitKey, TICKS / 2);
  await waitUntilLedgerPast(deadline);
  process.stdout.write("\n");
  await send(provider, forward, "settle_forward", [sU64(id)]);
  const refund = await send<bigint>(agent, channel, "timeout_refund", [sU64(ch)]);
  console.log(`  buyer reclaimed unspent escrow: ${fmtUsdc(refund.value)}`);
}

async function listOnly() {
  console.log("\nOPEN LISTING");
  await ensureBond((NOTIONAL * 11n) / 10n);
  const { id } = await listForward(24 * 3600);
  console.log(`  listed forward #${id} (delivery in 24h): ${explorerContract(forward)}`);
}

const cmd = process.argv[2] ?? "full";
const run = { full, slash, list: listOnly }[cmd as "full" | "slash" | "list"];
if (!run) {
  console.error("usage: demo.ts full | slash | list");
  process.exit(2);
}
run().catch((e) => {
  console.error("\nFAILED:", e instanceof Error ? e.message : e);
  process.exit(1);
});
