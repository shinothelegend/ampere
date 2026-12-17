/**
 * The provider's keeper: the chores that used to wait for someone to press a
 * button.
 *
 * - Claim every channel whose latest signed state has not been claimed yet,
 *   once the stream has gone quiet or the channel deadline is near, so the
 *   provider is paid even if the buyer never presses Settle.
 * - Settle forwards that are fully delivered, or whose delivery epoch and
 *   dispute window have passed (anyone may; the contract decides the outcome).
 * - Expire listings nobody bought, which frees the provider's stake.
 *
 * It runs every minute inside `npm start`, from a GitHub Actions schedule
 * against the live deployment, and on demand at `POST /api/keeper/run`.
 * Third parties can do the claiming part too: `GET /api/keeper` lists the
 * signed states, and `channel.claim_for` pays them the provider's bounty.
 */
import { CHANNEL, FORWARD, dep, invoke, keyFor, ledgerNow, read, sAddr, sU64 } from "./chain.js";
import { getForwards, invalidateForwards } from "./indexer.js";
import { claim, meter } from "./provider.js";

/** Claim once a stream has been quiet this long... */
const IDLE_MS = 90_000;
/** ...or once the channel deadline is this close, whatever happens. */
const DEADLINE_MARGIN_SECS = 15 * 60;

interface RawChannel { funder: string; recipient: string; deposit: bigint; paid: bigint; deadline: bigint; status: string[] }

export interface KeeperAction {
  kind: "claim" | "settle" | "expire" | "forget";
  id: string;
  tx?: string;
  detail: string;
}

export interface PendingClaim {
  channelId: string;
  spent: string;
  nonce: string;
  epochMs: string;
  sig: string;
  unclaimed: string;
  deadline: number;
  receivedAt: number;
}

/** Signed states the provider holds that would still pay it something. */
export async function pendingClaims(): Promise<PendingClaim[]> {
  const out: PendingClaim[] = [];
  for (const id of await meter.pending()) {
    const st = await meter.state(id);
    if (!st) continue;
    const ch = await read<RawChannel>(CHANNEL, "get_channel", [sU64(BigInt(id))]).catch(() => null);
    if (!ch || ch.status[0] !== "Open" || BigInt(st.spent) <= ch.paid) continue;
    out.push({
      channelId: id, spent: st.spent, nonce: st.nonce, epochMs: st.epochMs, sig: st.sig,
      unclaimed: (BigInt(st.spent) - ch.paid).toString(), deadline: Number(ch.deadline), receivedAt: st.at,
    });
  }
  return out;
}

let running: Promise<KeeperAction[]> | null = null;
let lastRun = 0;

/** One pass. Concurrent calls share the pass in progress; `force` claims every pending state now. */
export function runKeeper(force = false): Promise<KeeperAction[]> {
  running ??= pass(force).finally(() => {
    running = null;
    lastRun = Date.now();
  });
  return running;
}

export const keeperStatus = () => ({ lastRun: lastRun || null, store: meter.kind, provider: keyFor("provider").publicKey() });

async function pass(force: boolean): Promise<KeeperAction[]> {
  const actions: KeeperAction[] = [];
  const now = await ledgerNow();

  // 1. claims
  for (const id of await meter.pending()) {
    const st = await meter.state(id);
    if (!st) continue;
    let ch: RawChannel;
    try {
      ch = await read<RawChannel>(CHANNEL, "get_channel", [sU64(BigInt(id))]);
    } catch {
      await meter.forget(id, st.spent);
      actions.push({ kind: "forget", id, detail: "channel not found" });
      continue;
    }
    const spent = BigInt(st.spent);
    const closed = ch.status[0] !== "Open" || now > Number(ch.deadline);
    if (closed || spent <= ch.paid) {
      await meter.forget(id, st.spent);
      actions.push({ kind: "forget", id, detail: closed ? "channel closed or past its deadline" : "already claimed" });
      continue;
    }
    const nearDeadline = Number(ch.deadline) - now < DEADLINE_MARGIN_SECS;
    const quiet = Date.now() - st.at > IDLE_MS;
    if (!force && !nearDeadline && !quiet) continue;
    try {
      const r = await claim(BigInt(id), st);
      actions.push({ kind: "claim", id, tx: r.claimTx, detail: `claimed ${r.paid} stroops${nearDeadline ? " before the deadline" : ""}` });
    } catch (e) {
      actions.push({ kind: "claim", id, detail: `failed: ${e instanceof Error ? e.message : e}` });
    }
  }

  // 2. forwards
  invalidateForwards();
  for (const f of await getForwards()) {
    try {
      if ((f.status === "Sold" || f.status === "Delivered") && f.provider === dep.accounts.provider) {
        const full = BigInt(f.paid) >= BigInt(f.notional);
        if (full || now > f.deliveryEpoch + f.disputeSecs) {
          const r = await invoke("provider", FORWARD, "settle_forward", [sU64(BigInt(f.id))]);
          actions.push({ kind: "settle", id: f.id, tx: r.hash, detail: full ? "fully delivered" : "dispute window over" });
        }
      } else if (f.status === "Listed" && f.provider === dep.accounts.provider && now > f.deliveryEpoch) {
        const r = await invoke("provider", FORWARD, "expire_forward", [sU64(BigInt(f.id))]);
        actions.push({ kind: "expire", id: f.id, tx: r.hash, detail: "unsold past its delivery date" });
      }
    } catch (e) {
      actions.push({ kind: f.status === "Listed" ? "expire" : "settle", id: f.id, detail: `failed: ${e instanceof Error ? e.message : e}` });
    }
  }
  if (actions.some((a) => a.tx)) invalidateForwards();
  return actions;
}

/** The bounty a third-party keeper earns, in basis points of each claim. */
export async function keeperBountyBps(): Promise<number> {
  return Number(await read<number>(CHANNEL, "keeper_bounty", [sAddr(keyFor("provider").publicKey())]));
}
