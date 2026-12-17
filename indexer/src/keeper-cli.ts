/**
 * A third-party keeper. Anyone can run it with their own testnet key:
 *
 *   KEEPER_SECRET=S... API=https://ampere-black.vercel.app/api npm --prefix indexer run keeper
 *
 * It reads the provider's published signed states from `GET /api/keeper` and
 * lands each one with `channel.claim_for`. The contract checks the funder's
 * signature itself, pays the provider, and pays this key the bounty the
 * provider set (`keeper_bounty`). The API is only a mailbox: a wrong or stale
 * state just fails on-chain. Without KEEPER_SECRET it uses the Stellar CLI
 * identity `ampere-keeper` (`stellar keys generate ampere-keeper --fund`).
 */
import { CHANNEL, invoke, keyFor, sAddr, sBytes, sI128, sU64 } from "./chain.js";

const API = (process.env.API ?? "http://localhost:8787/api").replace(/\/$/, "");
const MIN_BOUNTY = BigInt(process.env.MIN_BOUNTY_STROOPS ?? "1");

interface Pending { channelId: string; spent: string; nonce: string; epochMs: string; sig: string; unclaimed: string; deadline: number }

const me = keyFor("keeper").publicKey();
const info = (await (await fetch(`${API}/keeper`)).json()) as { bountyBps: number; channelContract: string; pending: Pending[] };
if (info.channelContract !== CHANNEL) throw new Error(`the API serves channel contract ${info.channelContract}, this checkout knows ${CHANNEL}`);
console.log(`keeper ${me}: ${info.pending.length} signed state(s) waiting, bounty ${info.bountyBps / 100}%`);

let earned = 0n;
for (const p of info.pending) {
  const bounty = (BigInt(p.unclaimed) * BigInt(info.bountyBps)) / 10_000n;
  if (bounty < MIN_BOUNTY) {
    console.log(`  #${p.channelId}: bounty ${bounty} stroops is below MIN_BOUNTY_STROOPS, skipped`);
    continue;
  }
  try {
    const r = await invoke("keeper", CHANNEL, "claim_for", [
      sAddr(me), sU64(BigInt(p.channelId)), sI128(BigInt(p.spent)), sU64(BigInt(p.nonce)), sU64(BigInt(p.epochMs)),
      sBytes(Buffer.from(p.sig, "hex")),
    ]);
    earned += bounty;
    console.log(`  #${p.channelId}: claimed ${p.unclaimed} stroops for the provider, earned ${bounty} (tx ${r.hash})`);
  } catch (e) {
    console.log(`  #${p.channelId}: ${e instanceof Error ? e.message.split("\n")[0] : e}`);
  }
}
console.log(`done, earned ${earned} stroops (${Number(earned) / 1e7} USDC)`);
