/** JSON API for the Ampere web app: indexer reads, provider endpoints, demo faucet. */
import { Hono } from "hono";
import { cors } from "hono/cors";
import { StrKey } from "@stellar/stellar-sdk";
import { dep, keyFor, ledgerNow, payUsdc } from "./chain.js";
import { getEvents, getForwards, getProviders } from "./indexer.js";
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
app.post("/provider/list", async (c) => {
  const b = await c.req.json<Record<string, unknown>>();
  if (!isListingKind(b.kind)) throw new ApiError("kind must be flash, hour, day or month");
  return c.json(await createListing(b.kind));
});
