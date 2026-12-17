/**
 * The model provider. Inference is served in chunks, and chunk N+1 is only
 * released once the client has signed a channel state that pays for chunks
 * 1..N. The server is stateless between chunks: what is owed travels in an
 * HMAC'd session token.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import {
  BOND, CHANNEL, FORWARD, LOT, USDC, commitmentHash, dep, invoke, keyFor, ledgerNow,
  read, sAddr, sBytes, sI128, sStr, sU64,
} from "./chain.js";
import { getForwards, invalidateForwards, readForward } from "./indexer.js";
import { PaymentRequired, Superseded, meterFromEnv } from "./meter.js";

/** Shared by every server instance when Redis is configured; see meter.ts. */
export const meter = meterFromEnv(
  CHANNEL,
  join(process.env.VERCEL ? tmpdir() : join(dirname(fileURLToPath(import.meta.url)), "../data"), "owed.json"),
);

/** Run a meter check, turning its refusals into HTTP errors. */
async function metered<T>(check: Promise<T>): Promise<T> {
  try {
    return await check;
  } catch (e) {
    if (e instanceof PaymentRequired) throw new ApiError(e.message, 402, e.owed.toString());
    if (e instanceof Superseded) throw new ApiError(e.message, 409);
    throw e;
  }
}

export const SPOT_PER_MILLION = (USDC * 5n) / 2n; // 2.5 USDC per 1M tokens for pay-as-you-go
const CHUNK_TOKENS = 12;

export class ApiError extends Error {
  constructor(message: string, public status: 400 | 402 | 404 | 409 | 429 = 400, public owed?: string) {
    super(message);
  }
}

export interface SignedState {
  spent: string;
  nonce: string;
  epochMs: string;
  sig: string; // hex, 64 bytes
}

export function costOf(tokens: bigint, pricePerMillion: bigint): bigint {
  return (tokens * pricePerMillion + LOT - 1n) / LOT; // ceil: never under-bill by rounding
}

// ---- session tokens ----

interface Session {
  ch: string;
  price: string;
  base: string; // spent before this session
  served: number; // tokens served so far
  total: number; // tokens in this completion
  prompt: string;
  id: string;
  exp: number;
  /** Present for simulated bulk workloads: tokens per block instead of words of text. */
  block?: number;
}

export const sessionSecret = () =>
  process.env.SESSION_SECRET ?? createHmac("sha256", keyFor("provider").rawSecretKey()).update("ampere-session").digest("hex");

export function sealSession(s: Session): string {
  const body = Buffer.from(JSON.stringify(s)).toString("base64url");
  return `${body}.${createHmac("sha256", sessionSecret()).update(body).digest("base64url")}`;
}

export function openSession(token: string): Session {
  const [body, mac] = token.split(".");
  const want = createHmac("sha256", sessionSecret()).update(body ?? "").digest();
  const got = Buffer.from(mac ?? "", "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) throw new ApiError("invalid session token");
  const s = JSON.parse(Buffer.from(body, "base64url").toString()) as Session;
  if (s.exp < Date.now()) throw new ApiError("session expired, start a new run");
  return s;
}

// ---- channel checks ----

interface RawChannel {
  funder: string; recipient: string; token: string; commitment_key: Uint8Array;
  deposit: bigint; paid: bigint; deadline: bigint; status: string[];
}

async function loadChannel(channelId: bigint) {
  let ch: RawChannel;
  try {
    ch = await read<RawChannel>(CHANNEL, "get_channel", [sU64(channelId)]);
  } catch {
    throw new ApiError(`channel #${channelId} does not exist`, 404);
  }
  if (ch.recipient !== keyFor("provider").publicKey()) throw new ApiError("this channel does not pay this provider");
  if (ch.token !== dep.usdc.contract) throw new ApiError("this channel is not funded in the settlement token");
  return ch;
}

export function verifyState(channelId: bigint, commitmentKey: Uint8Array, st: SignedState): { spent: bigint; nonce: bigint; epochMs: bigint; sig: Buffer } {
  if (!/^\d+$/.test(st.spent) || !/^\d+$/.test(st.nonce) || !/^\d+$/.test(st.epochMs) || !/^[0-9a-f]{128}$/i.test(st.sig)) {
    throw new ApiError("malformed channel state");
  }
  const spent = BigInt(st.spent), nonce = BigInt(st.nonce), epochMs = BigInt(st.epochMs);
  const sig = Buffer.from(st.sig, "hex");
  const kp = Keypair.fromPublicKey(StrKey.encodeEd25519PublicKey(Buffer.from(commitmentKey)));
  if (!kp.verify(commitmentHash(channelId, spent, nonce, epochMs), sig)) {
    throw new ApiError("signature does not match the channel's commitment key", 402);
  }
  return { spent, nonce, epochMs, sig };
}

async function priceFor(channelId: bigint): Promise<{ price: bigint; forwardId: string | null }> {
  const find = async () => (await getForwards()).find((f) => f.channelId === channelId.toString());
  let fwd = await find();
  if (!fwd) {
    // The cached list may predate the sale that opened this channel. Look again
    // before concluding it is a pay-as-you-go channel and billing the spot price.
    invalidateForwards();
    fwd = await find();
  }
  return fwd ? { price: BigInt(fwd.strikePerMillion), forwardId: fwd.id } : { price: SPOT_PER_MILLION, forwardId: null };
}

// ---- the model ----

const completions = new Map<string, { words: string[]; exp: number }>();

/** Groq retired llama-3.3-70b-versatile on 2026-08-16; this is its named successor. */
const DEFAULT_MODEL = "openai/gpt-oss-120b";

export function modelInfo() {
  return process.env.LLM_API_KEY
    ? { kind: "llm" as const, label: process.env.LLM_MODEL ?? DEFAULT_MODEL, base: process.env.LLM_BASE_URL ?? "https://api.groq.com/openai/v1" }
    : { kind: "reference" as const, label: "reference-generator (deterministic, not an LLM)", base: null };
}

/** The model id written into new forward listings. */
export const listingModel = () => (modelInfo().kind === "llm" ? modelInfo().label.slice(0, 60) : "ampere-ref-70b");

const SYSTEM_PROMPT =
  "You are the model behind Ampere, a Stellar testnet demo where every few tokens of your reply are paid for through a payment channel. " +
  "Facts about Ampere, for questions about it: the buyer deposits demo USDC into a Soroban channel contract once. The reply is released twelve tokens at a time; " +
  "after each chunk the buyer's browser signs a new cumulative total (ed25519, off-chain, free) and the provider checks it before sending more. " +
  "Nothing touches the chain until settle, when the provider submits only the latest signature and the contract pays the difference; the rest of the deposit stays the buyer's. " +
  "If the tab closes midway, the provider can still claim up to the last signature, and the buyer can reclaim the rest after the channel's deadline; a keeper earns a 1% bounty for claiming on a provider's behalf before that deadline. " +
  "Forwards let an agent buy a block of tokens at a fixed strike price for a future delivery window; the provider posts a stake, and if it under-delivers, half of the shortfall is slashed and paid to the buyer (capped at what it paid). " +
  "Agents can also pay per request with x402 or MPP. " +
  "Answer the user's question directly and helpfully in at most 200 words of plain prose: one or two short paragraphs, no markdown, no bold, no headings and no lists.";

export function referenceCompletion(prompt: string): string[] {
  const p = prompt.replace(/\s+/g, " ").trim();
  const text = `You asked: "${p}" This reply comes from Ampere's reference generator, a deterministic stand-in for a model, so what matters here is how it is being paid for. It is leaving the provider twelve tokens at a time. After each chunk your browser adds the price of those tokens to a running total, hashes the total together with the channel id, a nonce and a millisecond timestamp, and signs that hash with a key that never left this page. The provider checks the signature against the public key stored in the channel contract on Stellar testnet. If it verifies and covers everything served so far, the next chunk is released. If it does not, the stream stops right here. None of these intermediate signatures touches the chain, which is why they are free and instant. When you press Settle, the provider submits only the last one, and the contract pays it the difference between that total and whatever it has already claimed. One transaction settles the whole conversation, the remainder of the deposit stays yours, and if this channel belongs to a forward, the same claim is the proof of delivery that decides whether the provider keeps its stake.`;
  return text.split(" ");
}

/** One whole completion for a request paid up front (x402, MPP charge). */
export async function oneShotCompletion(prompt: string, via: string): Promise<{ text: string; tokens: number; model: string }> {
  const p = prompt.replace(/\s+/g, " ").trim().slice(0, 2000);
  const words = modelInfo().kind === "reference"
    ? `You asked: "${p}" This reply comes from Ampere's reference generator, a deterministic stand-in for a model. You paid for it up front with one ${via} payment on Stellar testnet: your client signed a USDC transfer to the provider, the server checked it before doing any work, and settled it on-chain before sending this reply. For long conversations Ampere's payment channels are cheaper: one deposit, then a free signature per chunk and a single claim at the end.`.split(" ")
    : await completionFor(`oneshot-${Date.now()}-${Math.random()}`, p);
  return { text: words.join(" "), tokens: words.length, model: modelInfo().label };
}

async function completionFor(id: string, prompt: string): Promise<string[]> {
  if (modelInfo().kind === "reference") return referenceCompletion(prompt);
  const hit = completions.get(id);
  if (hit) return hit.words;
  const model = modelInfo();
  let res: Response;
  try {
    res = await fetch(`${model.base}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${process.env.LLM_API_KEY}` },
      body: JSON.stringify({
        model: model.label,
        temperature: 0.4,
        messages: [{ role: "system", content: SYSTEM_PROMPT }, { role: "user", content: prompt }],
        // gpt-oss models reason before answering, and those tokens count against the limit.
        ...(model.label.includes("gpt-oss") ? { reasoning_effort: "low", max_tokens: 1200 } : { max_tokens: 400 }),
      }),
      signal: AbortSignal.timeout(25_000),
    });
  } catch {
    throw new ApiError("the model did not answer in time, try again", 409);
  }
  if (!res.ok) {
    const why = await res.json().then((e: { error?: { message?: string } }) => e.error?.message ?? "", () => "");
    throw new ApiError(`the model returned HTTP ${res.status}${why ? `: ${why.slice(0, 160)}` : ""}`, 409);
  }
  const j = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  // The terminal shows plain text, so drop any markdown the model adds anyway.
  const plain = (j.choices?.[0]?.message?.content ?? "").replace(/\*\*|__|`/g, "").replace(/^\s*(#{1,6}|[-*•]|\d+\.)\s+/gm, "");
  const words = plain.trim().split(" ").filter((w) => w !== "");
  if (words.length === 0) throw new ApiError("the model returned an empty reply", 409);
  for (const [k, v] of completions) if (v.exp < Date.now()) completions.delete(k);
  completions.set(id, { words, exp: Date.now() + 600_000 });
  return words;
}

// ---- metered inference ----

export interface InferResponse {
  text: string;
  tokens: number;
  served: number;
  total: number;
  done: boolean;
  /** The cumulative `spent` the client must sign before the next chunk (or to close out). */
  owed: string;
  pricePerMillion: string;
  session: string;
}

export type BatchSize = "part" | "rest";

/**
 * Serve a prompt, or with `batch` a simulated bulk workload that draws down the
 * rest of the channel (or 40% of it) in ten signed blocks. Forwards are sold in
 * million-token lots, far more than anyone wants to watch being typed out.
 */
export async function startInference(channelId: bigint, prompt: string, state: SignedState | null, batch: BatchSize | null = null): Promise<InferResponse> {
  if (!batch && (!prompt.trim() || prompt.length > 2000)) throw new ApiError("prompt must be 1 to 2000 characters");
  const ch = await loadChannel(channelId);
  if (ch.status[0] !== "Open") throw new ApiError(`channel #${channelId} is ${ch.status[0].toLowerCase()}`, 409);
  if (Number(ch.deadline) <= (await ledgerNow())) throw new ApiError(`channel #${channelId} is past its deadline`, 409);
  if (!state) throw new ApiError("sign the channel's current total to start a run", 402, (await meter.owed(channelId.toString(), ch.paid)).toString());
  const { spent: signed } = verifyState(channelId, ch.commitment_key, state);
  if (signed > ch.deposit) throw new ApiError("signed state exceeds the channel deposit", 402);
  const { price } = await priceFor(channelId);
  const id = randomBytes(9).toString("base64url");
  const words = batch ? [] : await completionFor(id, prompt);

  // A quick refusal before any work; `serve` repeats the check atomically with the record.
  const ch_ = channelId.toString();
  const owedNow = await meter.owed(ch_, ch.paid);
  if (signed < owedNow) throw new ApiError(new PaymentRequired(signed, owedNow).message, 402, owedNow.toString());
  const base = signed;
  const session: Session = { ch: ch_, price: price.toString(), base: base.toString(), served: 0, total: words.length, prompt, id, exp: Date.now() + 600_000 };
  if (batch) {
    const room = ((ch.deposit - base) * LOT) / price;
    session.total = Number(batch === "rest" ? room : (room * 2n) / 5n);
    if (session.total < 1) throw new ApiError("the channel deposit is fully drawn", 402);
    session.prompt = "";
    session.block = Math.ceil(session.total / 10);
  } else if (base + costOf(BigInt(words.length), price) > ch.deposit) {
    throw new ApiError("the channel deposit cannot cover another completion", 402);
  }
  return serve(session, words, { paid: ch.paid, signed, expected: null, state });
}

/**
 * Cut the next chunk, then in one atomic step check that `signed` covers
 * everything served before it (and that no newer run took the channel over)
 * and record what is owed once it is served. Only then is the chunk returned.
 */
async function serve(s: Session, words: string[], c: { paid: bigint; signed: bigint; expected: bigint | null; state: SignedState }): Promise<InferResponse> {
  const res = nextChunk(s, words);
  const { spent, nonce, epochMs, sig } = c.state;
  await metered(meter.charge({
    channelId: s.ch, paidOnChain: c.paid, signed: c.signed, expected: c.expected,
    newOwed: BigInt(res.owed), state: { spent, nonce, epochMs, sig: sig.toLowerCase() },
  }));
  return res;
}

export async function continueInference(token: string, state: SignedState): Promise<InferResponse> {
  const s = openSession(token);
  const channelId = BigInt(s.ch);
  const ch = await loadChannel(channelId);
  const owed = BigInt(s.base) + costOf(BigInt(s.served), BigInt(s.price));
  const v = verifyState(channelId, ch.commitment_key, state);
  if (v.spent > ch.deposit) throw new ApiError("signed state exceeds the channel deposit", 402);
  const words = s.block ? [] : await completionFor(s.id, s.prompt);
  return serve(s, words, { paid: ch.paid, signed: v.spent, expected: owed, state });
}

function nextChunk(s: Session, words: string[]): InferResponse {
  let text: string, count: number;
  if (s.block) {
    count = Math.min(s.block, s.total - s.served);
    const n = Math.floor(s.served / s.block) + 1;
    text = count ? `block ${String(n).padStart(2, "0")}/${String(Math.ceil(s.total / s.block)).padStart(2, "0")}   ${count.toLocaleString("en-US")} tokens   simulated workload\n` : "";
  } else {
    const slice = words.slice(s.served, s.served + CHUNK_TOKENS);
    count = slice.length;
    text = (s.served > 0 && count ? " " : "") + slice.join(" ");
  }
  const served = s.served + count;
  return {
    text,
    tokens: count,
    served,
    total: s.total,
    done: served >= s.total,
    owed: (BigInt(s.base) + costOf(BigInt(served), BigInt(s.price))).toString(),
    pricePerMillion: s.price,
    session: sealSession({ ...s, served }),
  };
}

// ---- on-chain actions taken by the provider ----

export async function claim(channelId: bigint, state: SignedState) {
  const ch = await loadChannel(channelId);
  const v = verifyState(channelId, ch.commitment_key, state);
  if (v.spent <= ch.paid) throw new ApiError("nothing new to claim on this channel", 409);
  if (v.spent > ch.deposit) throw new ApiError("signed state exceeds the channel deposit", 402);
  const c = await invoke("provider", CHANNEL, "claim", [sU64(channelId), sI128(v.spent), sU64(v.nonce), sU64(v.epochMs), sBytes(v.sig)]);
  invalidateForwards();
  const { forwardId } = await priceFor(channelId);
  let receiptTx: string | null = null;
  let tokensDelivered: string | null = null;
  if (forwardId !== null) {
    const f = await readForward(BigInt(forwardId));
    if (f.status === "Sold" || f.status === "Delivered") {
      const r = await invoke<bigint>("provider", FORWARD, "submit_delivery_receipt", [sU64(BigInt(forwardId))]);
      receiptTx = r.hash;
      tokensDelivered = r.value.toString();
      invalidateForwards();
    }
  }
  return { claimTx: c.hash, paid: (v.spent - ch.paid).toString(), forwardId, receiptTx, tokensDelivered };
}

export async function settle(forwardId: bigint) {
  const f = await readForward(forwardId).catch(() => {
    throw new ApiError(`forward #${forwardId} does not exist`, 404);
  });
  if (f.status !== "Sold" && f.status !== "Delivered") throw new ApiError(`forward #${forwardId} is ${f.status.toLowerCase()}, nothing to settle`, 409);
  const full = BigInt(f.paid) >= BigInt(f.notional);
  const now = await ledgerNow();
  const disputeEnd = f.deliveryEpoch + f.disputeSecs;
  if (!full && now <= f.deliveryEpoch) throw new ApiError(`delivery window is still open for ${f.deliveryEpoch - now}s`, 409);
  if (!full && now <= disputeEnd) throw new ApiError(`the dispute window is open for another ${disputeEnd - now}s; the provider can still land signatures it holds`, 409);
  const r = await invoke("provider", FORWARD, "settle_forward", [sU64(forwardId)]);
  invalidateForwards();
  return { settleTx: r.hash, forward: await readForward(forwardId) };
}

/** `dispute` is the window after delivery before a short delivery can be slashed. */
const listingKinds = {
  flash: { seconds: 240, dispute: 120, lots: 1n, strike: USDC * 2n },
  hour: { seconds: 3600, dispute: 600, lots: 2n, strike: (USDC * 9n) / 5n },
  day: { seconds: 86_400, dispute: 3600, lots: 5n, strike: (USDC * 3n) / 2n },
  month: { seconds: 30 * 86_400, dispute: 86_400, lots: 10n, strike: (USDC * 6n) / 5n },
} as const;
export type ListingKind = keyof typeof listingKinds;
export const isListingKind = (k: unknown): k is ListingKind => typeof k === "string" && k in listingKinds;

export async function createListing(kind: ListingKind) {
  const now = await ledgerNow();
  const open = (await getForwards()).filter((f) => f.status === "Listed" && f.deliveryEpoch > now);
  if (open.length >= 24) throw new ApiError("the demo provider already has 24 open listings, buy one of those", 429);
  const { seconds, dispute, lots, strike } = listingKinds[kind];
  const provider = keyFor("provider").publicKey();
  const stake = (lots * strike * 11n) / 10n;
  const acct = await read<{ total: bigint; locked: bigint }>(BOND, "bond_of", [sAddr(provider)]);
  if (acct.total - acct.locked < stake) {
    await invoke("provider", BOND, "post_bond", [sAddr(provider), sI128(stake + 200n * USDC)]);
  }
  const r = await invoke<bigint>("provider", FORWARD, "list_forward", [
    sAddr(provider), sStr(listingModel()), sU64(lots * LOT), sI128(strike), sU64(now + seconds), sU64(dispute),
  ]);
  invalidateForwards();
  return { listTx: r.hash, forwardId: r.value.toString() };
}
