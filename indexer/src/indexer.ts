/** Watches the three contracts: events via Stellar RPC `getEvents`, state via contract reads. */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { scValToNative } from "@stellar/stellar-sdk";
import { BOND, CHANNEL, FORWARD, dep, read, sAddr, sU64, server } from "./chain.js";

export interface ChainEvent {
  id: string;
  ledger: number;
  at: string;
  tx: string;
  contract: "channel" | "bond" | "forward";
  type: string;
  topic: string | null;
  data: Record<string, unknown>;
}

const names: Record<string, ChainEvent["contract"]> = { [CHANNEL]: "channel", [BOND]: "bond", [FORWARD]: "forward" };

/** bigint and byte arrays are not JSON; render them as strings and hex. */
export function plain(v: unknown): unknown {
  if (typeof v === "bigint") return v.toString();
  if (v instanceof Uint8Array) return Buffer.from(v).toString("hex");
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  return v;
}

const here = dirname(fileURLToPath(import.meta.url));
const snapshotFile = join(here, "../data/events.json");
const cacheFile = process.env.VERCEL ? join(tmpdir(), "ampere-events.json") : snapshotFile;

let events = new Map<string, ChainEvent>();
let cursor: string | null = null;
let loaded = false;
let inflight: Promise<void> | null = null;
let lastSync = 0;

function load() {
  if (loaded) return;
  loaded = true;
  for (const f of [snapshotFile, cacheFile]) {
    try {
      const j = JSON.parse(readFileSync(f, "utf8")) as { channel: string; events: ChainEvent[] };
      if (j.channel !== CHANNEL) continue; // snapshot from an older deployment
      for (const e of j.events) events.set(e.id, e);
    } catch {
      /* no snapshot yet */
    }
  }
}

function persist() {
  try {
    mkdirSync(dirname(cacheFile), { recursive: true });
    writeFileSync(cacheFile + ".tmp", JSON.stringify({ channel: CHANNEL, events: [...events.values()] }, null, 1));
    renameSync(cacheFile + ".tmp", cacheFile);
  } catch (e) {
    console.warn("could not persist events:", e);
  }
}

async function pull() {
  load();
  const filters = [{ type: "contract" as const, contractIds: [CHANNEL, BOND, FORWARD] }];
  if (!cursor) {
    const health = await server.getHealth();
    const oldest = (health as { oldestLedger?: number }).oldestLedger;
    const latest = (await server.getLatestLedger()).sequence;
    const known = Math.max(0, ...[...events.values()].map((e) => e.ledger));
    const floor = Math.max((oldest ?? latest - 17_000) + 10, latest - 110_000);
    const startLedger = Math.max(known || floor, floor);
    const first = await server.getEvents({ startLedger, filters, limit: 200 });
    ingest(first.events);
    cursor = first.cursor;
  }
  // RPC scans a bounded ledger range per call, so walk the cursor until it stops moving.
  for (let i = 0; i < 40; i++) {
    const page = await server.getEvents({ cursor: cursor!, filters, limit: 200 });
    ingest(page.events);
    if (page.cursor === cursor) break;
    cursor = page.cursor;
  }
}

function ingest(raw: Awaited<ReturnType<typeof server.getEvents>>["events"]) {
  let added = 0;
  for (const e of raw) {
    const contract = names[e.contractId?.toString() ?? ""];
    if (!contract || events.has(e.id)) continue;
    const [name, key] = e.topic.map((t) => scValToNative(t));
    events.set(e.id, {
      id: e.id,
      ledger: e.ledger,
      at: e.ledgerClosedAt,
      tx: e.txHash,
      contract,
      type: String(name),
      topic: key === undefined ? null : String(key),
      data: plain(scValToNative(e.value)) as Record<string, unknown>,
    });
    added++;
  }
  if (added) persist();
}

export async function getEvents(): Promise<ChainEvent[]> {
  load();
  if (Date.now() - lastSync > 4000) {
    inflight ??= pull()
      .then(() => {
        lastSync = Date.now();
      })
      .catch((e) => {
        cursor = null;
        console.warn("event sync failed:", e instanceof Error ? e.message : e);
      })
      .finally(() => {
        inflight = null;
      });
    // Serve what we have if the chain is slow; block only on a cold start.
    if (events.size === 0) await inflight;
  }
  return [...events.values()].sort((a, b) => (a.id < b.id ? 1 : -1));
}

export interface ForwardView {
  id: string;
  provider: string;
  buyer: string | null;
  modelId: string;
  tokensCommitted: string;
  tokensDelivered: string;
  strikePerMillion: string;
  deliveryEpoch: number;
  /** Seconds after the delivery epoch before a short delivery can be slashed. */
  disputeSecs: number;
  notional: string;
  stake: string;
  channelId: string | null;
  status: string;
  /** Cumulative stroops claimed on the bound channel (live, may be ahead of tokensDelivered). */
  paid: string;
}

interface RawForward {
  id: bigint; provider: string; buyer: string | null | undefined; model_id: string;
  tokens_committed: bigint; tokens_delivered: bigint; strike_per_million: bigint;
  delivery_epoch: bigint; dispute_secs: bigint; notional: bigint; stake: bigint; channel_id: bigint | null | undefined;
  status: string[];
}

export async function readForward(id: bigint | number): Promise<ForwardView> {
  const f = await read<RawForward>(FORWARD, "get_forward", [sU64(id)]);
  let paid = 0n;
  if (f.channel_id !== null && f.channel_id !== undefined) {
    const ch = await read<{ paid: bigint }>(CHANNEL, "get_channel", [sU64(f.channel_id)]);
    paid = ch.paid;
  }
  return {
    id: f.id.toString(),
    provider: f.provider,
    buyer: f.buyer ?? null,
    modelId: f.model_id,
    tokensCommitted: f.tokens_committed.toString(),
    tokensDelivered: f.tokens_delivered.toString(),
    strikePerMillion: f.strike_per_million.toString(),
    deliveryEpoch: Number(f.delivery_epoch),
    disputeSecs: Number(f.dispute_secs),
    notional: f.notional.toString(),
    stake: f.stake.toString(),
    channelId: f.channel_id === null || f.channel_id === undefined ? null : f.channel_id.toString(),
    status: f.status[0],
    paid: paid.toString(),
  };
}

const terminal = new Set(["Settled", "Slashed", "Expired", "Cancelled"]);
const finished = new Map<string, ForwardView>();
let fwdCache: { at: number; value: ForwardView[] } | null = null;

export function invalidateForwards() {
  fwdCache = null;
}

export async function getForwards(): Promise<ForwardView[]> {
  if (fwdCache && Date.now() - fwdCache.at < 4000) return fwdCache.value;
  const count = Number(await read<bigint>(FORWARD, "forward_count"));
  const ids = Array.from({ length: count }, (_, i) => i).slice(-80);
  const out: ForwardView[] = [];
  for (let i = 0; i < ids.length; i += 8) {
    out.push(
      ...(await Promise.all(
        ids.slice(i, i + 8).map(async (id) => {
          const done = finished.get(String(id));
          if (done) return done;
          const f = await readForward(id);
          // A slashed forward's channel can still be refunded, but its terms are final.
          if (terminal.has(f.status)) finished.set(f.id, f);
          return f;
        }),
      )),
    );
  }
  out.reverse();
  fwdCache = { at: Date.now(), value: out };
  return out;
}

export interface ProviderStats {
  address: string;
  bondTotal: string;
  bondLocked: string;
  listed: number;
  active: number;
  settled: number;
  slashed: number;
  tokensDelivered: string;
  attestations: { count: number; averageScore: number; epoch: number };
}

let statsCache: { at: number; value: ProviderStats[] } | null = null;

export async function getProviders(): Promise<ProviderStats[]> {
  if (statsCache && Date.now() - statsCache.at < 8000) return statsCache.value;
  const forwards = await getForwards();
  const addresses = [...new Set([dep.accounts.provider, ...forwards.map((f) => f.provider)])];
  const epoch = Number(await read<bigint>(BOND, "current_epoch"));
  const value = await Promise.all(
    addresses.map(async (address) => {
      const mine = forwards.filter((f) => f.provider === address);
      const [acct, summary] = await Promise.all([
        read<{ total: bigint; locked: bigint }>(BOND, "bond_of", [sAddr(address)]),
        read<{ count: number; average_score: number }>(BOND, "epoch_summary", [sAddr(address), sU64(epoch)]),
      ]);
      const count = (s: string) => mine.filter((f) => f.status === s).length;
      return {
        address,
        bondTotal: acct.total.toString(),
        bondLocked: acct.locked.toString(),
        listed: count("Listed"),
        active: count("Sold") + count("Delivered"),
        settled: count("Settled"),
        slashed: count("Slashed"),
        tokensDelivered: mine.reduce((s, f) => s + BigInt(f.tokensDelivered), 0n).toString(),
        attestations: { count: summary.count, averageScore: summary.average_score, epoch },
      };
    }),
  );
  statsCache = { at: Date.now(), value };
  return value;
}
