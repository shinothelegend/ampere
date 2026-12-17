/**
 * What each channel owes for tokens already served, and the latest state its
 * funder signed.
 *
 * A signed state is cumulative, so it only pays for new work if the provider
 * remembers how much work that channel has already had. Without this record
 * the same signature could be presented again for every new stream.
 *
 * The record has to be shared by every server instance, or an old signature
 * could be replayed against an instance that has not seen the channel. With
 * `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` (or Vercel KV's
 * `KV_REST_API_URL` / `KV_REST_API_TOKEN`, with or without a prefix) set, it lives in Redis and every
 * check-and-record is one atomic Lua script. Without them it lives in memory
 * and a local file, which is right for one process and is what `npm start` uses.
 *
 * The keeper reads the stored states to claim channels before their deadline.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export class PaymentRequired extends Error {
  constructor(public signed: bigint, public owed: bigint) {
    super(`payment required: signed ${signed}, owed ${owed} stroops`);
  }
}

export class Superseded extends Error {
  constructor() {
    super("another run has used this channel since this one started; start a new run");
  }
}

export interface StoredState {
  spent: string;
  nonce: string;
  epochMs: string;
  sig: string;
  /** Unix ms when the provider received it. */
  at: number;
}

export interface Charge {
  channelId: string;
  /** What the channel has paid on-chain: the floor of what it owes. */
  paidOnChain: bigint;
  /** The cumulative total the funder just signed. */
  signed: bigint;
  /** For a run in progress, what it owed before this chunk. A larger record means a newer run took over. */
  expected: bigint | null;
  /** What the channel owes once this chunk is served. */
  newOwed: bigint;
  state: Omit<StoredState, "at">;
}

export interface MeterStore {
  readonly kind: "redis" | "local";
  owed(channelId: string, paidOnChain: bigint): Promise<bigint>;
  /** Atomically: refuse if `signed` does not cover what is owed (or a newer run took over), else record `newOwed` and the state. */
  charge(c: Charge): Promise<void>;
  /** Channels with a signed state the keeper may still need to claim. */
  pending(): Promise<string[]>;
  state(channelId: string): Promise<StoredState | null>;
  /**
   * Stop tracking a channel's state, but only if the stored state still pays at
   * most `spent`: a newer state that arrived meanwhile stays pending.
   */
  forget(channelId: string, spent: string): Promise<void>;
}

// ---- local: memory plus an optional file ----

export class LocalMeter implements MeterStore {
  readonly kind = "local" as const;
  private owedBy = new Map<string, bigint>();
  private states = new Map<string, StoredState>();

  /** `scope` is the channel contract id, so records from an older deployment are ignored. */
  constructor(private scope: string, private file: string | null = null) {
    if (!file) return;
    try {
      const saved = JSON.parse(readFileSync(file, "utf8")) as { scope: string; owed: Record<string, string>; states?: Record<string, StoredState> };
      if (saved.scope !== scope) return;
      for (const [id, v] of Object.entries(saved.owed)) this.owedBy.set(id, BigInt(v));
      for (const [id, s] of Object.entries(saved.states ?? {})) this.states.set(id, s);
    } catch {
      /* nothing saved yet */
    }
  }

  async owed(channelId: string, paidOnChain: bigint): Promise<bigint> {
    const served = this.owedBy.get(channelId) ?? 0n;
    return served > paidOnChain ? served : paidOnChain;
  }

  async charge(c: Charge): Promise<void> {
    // No awaits in here: on one event loop this block is atomic.
    const served = this.owedBy.get(c.channelId) ?? 0n;
    const current = served > c.paidOnChain ? served : c.paidOnChain;
    if (c.signed < current) throw new PaymentRequired(c.signed, current);
    if (c.expected !== null && current > c.expected) throw new Superseded();
    if (c.newOwed > served) this.owedBy.set(c.channelId, c.newOwed);
    const prev = this.states.get(c.channelId);
    if (!prev || BigInt(prev.spent) < c.signed) this.states.set(c.channelId, { ...c.state, at: Date.now() });
    this.save();
  }

  async pending(): Promise<string[]> {
    return [...this.states.keys()];
  }

  async state(channelId: string): Promise<StoredState | null> {
    return this.states.get(channelId) ?? null;
  }

  async forget(channelId: string, spent: string): Promise<void> {
    const cur = this.states.get(channelId);
    if (cur && BigInt(cur.spent) <= BigInt(spent) && this.states.delete(channelId)) this.save();
  }

  private save() {
    if (!this.file) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const owed = Object.fromEntries([...this.owedBy].map(([id, v]) => [id, v.toString()]));
      const states = Object.fromEntries(this.states);
      writeFileSync(this.file + ".tmp", JSON.stringify({ scope: this.scope, owed, states }));
      renameSync(this.file + ".tmp", this.file);
    } catch (e) {
      console.warn("could not persist channel meter:", e);
    }
  }
}

// ---- shared: Redis over Upstash's REST API ----

/**
 * KEYS: owed, state, pending set. ARGV: paid, signed, expected (-1 = none),
 * newOwed, state JSON, channel id. Amounts are stroops; Lua numbers are exact
 * up to 2^53, about 900 million USDC.
 */
const CHARGE_LUA = `
local served = tonumber(redis.call('GET', KEYS[1]) or '0')
local current = math.max(served, tonumber(ARGV[1]))
local signed = tonumber(ARGV[2])
if signed < current then return {'402', string.format('%.0f', current)} end
local expected = tonumber(ARGV[3])
if expected >= 0 and current > expected then return {'409', string.format('%.0f', current)} end
local newOwed = tonumber(ARGV[4])
if newOwed > served then redis.call('SET', KEYS[1], ARGV[4]) end
local prev = redis.call('GET', KEYS[2])
if (not prev) or tonumber(cjson.decode(prev).spent) < signed then
  redis.call('SET', KEYS[2], ARGV[5])
  redis.call('SADD', KEYS[3], ARGV[6])
end
return {'ok', string.format('%.0f', current)}
`;

/** KEYS: state, pending set. ARGV: spent, channel id. */
const FORGET_LUA = `
local cur = redis.call('GET', KEYS[1])
if (not cur) or tonumber(cjson.decode(cur).spent) <= tonumber(ARGV[1]) then
  redis.call('SREM', KEYS[2], ARGV[2])
  return 1
end
return 0
`;

export class RedisMeter implements MeterStore {
  readonly kind = "redis" as const;
  private prefix: string;

  constructor(scope: string, private url: string, private token: string) {
    this.prefix = `ampere:${scope}`;
  }

  private async cmd<T>(...args: (string | number)[]): Promise<T> {
    const r = await fetch(this.url, {
      method: "POST",
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json" },
      body: JSON.stringify(args.map(String)),
    });
    const j = (await r.json().catch(() => ({}))) as { result?: T; error?: string };
    if (!r.ok || j.error) throw new Error(`meter store: ${j.error ?? r.status}`);
    return j.result as T;
  }

  private k = (what: string, id?: string) => (id === undefined ? `${this.prefix}:${what}` : `${this.prefix}:${what}:${id}`);

  async owed(channelId: string, paidOnChain: bigint): Promise<bigint> {
    const v = await this.cmd<string | null>("GET", this.k("owed", channelId));
    const served = v ? BigInt(v) : 0n;
    return served > paidOnChain ? served : paidOnChain;
  }

  async charge(c: Charge): Promise<void> {
    const state = JSON.stringify({ ...c.state, at: Date.now() });
    const [status, current] = await this.cmd<[string, string]>(
      "EVAL", CHARGE_LUA, 3,
      this.k("owed", c.channelId), this.k("state", c.channelId), this.k("pending"),
      c.paidOnChain.toString(), c.signed.toString(), (c.expected ?? -1n).toString(), c.newOwed.toString(), state, c.channelId,
    );
    if (status === "402") throw new PaymentRequired(c.signed, BigInt(current));
    if (status === "409") throw new Superseded();
  }

  async pending(): Promise<string[]> {
    return this.cmd<string[]>("SMEMBERS", this.k("pending"));
  }

  async state(channelId: string): Promise<StoredState | null> {
    const v = await this.cmd<string | null>("GET", this.k("state", channelId));
    return v ? (JSON.parse(v) as StoredState) : null;
  }

  async forget(channelId: string, spent: string): Promise<void> {
    await this.cmd("EVAL", FORGET_LUA, 2, this.k("state", channelId), this.k("pending"), spent, channelId);
  }
}

/**
 * The Redis REST URL and token, if any are set. Vercel's Upstash integration
 * can put a custom prefix on the names (`STORAGE_KV_REST_API_URL`), so a
 * prefixed pair counts too; the unprefixed names win when both exist.
 */
export function redisEnv(env: NodeJS.ProcessEnv = process.env): { url: string; token: string } | null {
  const bases = ["UPSTASH_REDIS_REST", "KV_REST_API"];
  const names = [
    ...bases,
    ...Object.keys(env)
      .filter((k) => bases.some((b) => k.endsWith(`_${b}_URL`)))
      .sort()
      .map((k) => k.slice(0, -"_URL".length)),
  ];
  for (const n of names) {
    const url = env[`${n}_URL`];
    const token = env[`${n}_TOKEN`];
    if (url && token) return { url: url.replace(/\/$/, ""), token };
  }
  return null;
}

export function meterFromEnv(scope: string, file: string | null): MeterStore {
  const redis = redisEnv();
  if (redis) return new RedisMeter(scope, redis.url, redis.token);
  return new LocalMeter(scope, file);
}
