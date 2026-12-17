/** JSON API for the Ampere web app: indexer reads, provider endpoints, demo faucet. */
import { Hono } from "hono";
import { cors } from "hono/cors";
import { StrKey } from "@stellar/stellar-sdk";
import { dep, keyFor, ledgerNow, payUsdc } from "./chain.js";
import { getEvents, getForwards, getProviders } from "./indexer.js";
import { x402Complete, X402_PRICE } from "./x402.js";
import { proof } from "./proof.js";
import { mppComplete } from "./mpp.js";
import { keeperBountyBps, keeperStatus, pendingClaims, runKeeper, type KeeperAction } from "./keeper.js";
import {
  ApiError, SPOT_PER_MILLION, claim, continueInference, createListing, isListingKind,
  modelInfo, settle, startInference, type SignedState,
} from "./provider.js";

export const app = new Hono().basePath("/api");
app.use("*", cors());

app.onError((err, c) => {
  if (err instanceof ApiError) return c.json({ error: err.message, owed: err.owed }, err.status);
  console.error(err);
  return c.json({ error: err instanceof Error ? err.message : "unexpected error" }, 500);
});

const channelId = (v: unknown): bigint => {
  if (typeof v !== "string" || !/^\d{1,18}$/.test(v)) throw new ApiError("channelId must be a numeric string");
  return BigInt(v);
};
const state = (v: unknown): SignedState => {
  const s = v as Partial<SignedState> | null;
  if (!s || typeof s.spent !== "string" || typeof s.nonce !== "string" || typeof s.epochMs !== "string" || typeof s.sig !== "string") {
    throw new ApiError("state must be { spent, nonce, epochMs, sig }");
  }
  return s as SignedState;
};

app.get("/config", (c) =>
  c.json({
    ...dep,
    provider: keyFor("provider").publicKey(),
    model: modelInfo(),
    spotPerMillion: SPOT_PER_MILLION.toString(),
  }),
);
app.get("/clock", async (c) => c.json({ ledgerSecs: await ledgerNow() }));
app.get("/events", async (c) => c.json({ events: (await getEvents()).slice(0, 300) }));
app.get("/forwards", async (c) => c.json({ forwards: await getForwards() }));
app.get("/providers", async (c) => c.json({ providers: await getProviders() }));

const lastDrip = new Map<string, number>();
app.post("/faucet", async (c) => {
  const { address } = await c.req.json<{ address?: string }>();
  if (!address || !StrKey.isValidEd25519PublicKey(address)) throw new ApiError("address must be a Stellar account (G...)");
  const prev = lastDrip.get(address) ?? 0;
  if (Date.now() - prev < 60_000) throw new ApiError("this account was funded less than a minute ago", 429);
  lastDrip.set(address, Date.now());
  try {
    return c.json({ tx: (await payUsdc(address, "100")).hash, amount: "100" });
  } catch (e) {
    lastDrip.delete(address);
    throw e;
  }
});

app.post("/provider/infer", async (c) => {
  const b = await c.req.json<Record<string, unknown>>();
  if (typeof b.session === "string") return c.json(await continueInference(b.session, state(b.state)));
  if (b.batch === "part" || b.batch === "rest") return c.json(await startInference(channelId(b.channelId), "", b.state ? state(b.state) : null, b.batch));
  if (typeof b.prompt !== "string") throw new ApiError("prompt is required");
  return c.json(await startInference(channelId(b.channelId), b.prompt, b.state ? state(b.state) : null));
});
app.post("/provider/claim", async (c) => {
  const b = await c.req.json<Record<string, unknown>>();
  return c.json(await claim(channelId(b.channelId), state(b.state)));
});
app.post("/provider/settle", async (c) => {
  const b = await c.req.json<Record<string, unknown>>();
  return c.json(await settle(channelId(b.forwardId)));
});
// ---- proof: what runs on-chain against what was released ----

app.get("/verify", async (c) => c.json(await proof()));

// ---- standards: x402 ----

app.get("/standards", (c) =>
  c.json({
    x402: { endpoint: "/api/x402/complete", method: "POST", scheme: "exact", network: "stellar:testnet", price: X402_PRICE, asset: dep.usdc.contract, payTo: dep.accounts.provider },
    mpp: { endpoint: "/api/mpp/complete", method: "POST", paymentMethod: "stellar", intent: "charge", price: "0.01", asset: dep.usdc.contract, recipient: dep.accounts.provider },
    channel: { endpoint: "/api/provider/infer", contract: dep.contracts.channel, keeper: "/api/keeper" },
  }),
);

// ---- standards: x402 ----

app.post("/x402/complete", (c) => x402Complete(c));

// ---- standards: MPP charge ----

app.post("/mpp/complete", (c) => mppComplete(c));

// ---- keeper ----

app.get("/keeper", async (c) =>
  c.json({ ...keeperStatus(), bountyBps: await keeperBountyBps(), channelContract: dep.contracts.channel, pending: await pendingClaims() }),
);

let lastPass: { at: number; actions: KeeperAction[] } | null = null;
const keeperRun = async (force: boolean) => {
  // Anyone may trigger a pass (it only does what the contracts allow), but not more than every 15 seconds.
  if (lastPass && Date.now() - lastPass.at < 15_000) return { ran: false, ...lastPass };
  const actions = await runKeeper(force);
  lastPass = { at: Date.now(), actions };
  return { ran: true, ...lastPass };
};
app.post("/keeper/run", async (c) => c.json(await keeperRun(c.req.query("force") === "1")));
app.get("/keeper/run", async (c) => c.json(await keeperRun(false))); // Vercel cron

app.post("/provider/list", async (c) => {
  const b = await c.req.json<Record<string, unknown>>();
  if (!isListingKind(b.kind)) throw new ApiError("kind must be flash, hour, day or month");
  return c.json(await createListing(b.kind));
});
