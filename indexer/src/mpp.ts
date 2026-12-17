/**
 * MPP (Machine Payments Protocol) on Stellar: the `stellar` method's `charge`
 * intent, served with the reference SDK `@stellar/mpp`.
 *
 * `POST /api/mpp/complete {prompt}` answers 402 with a `WWW-Authenticate:
 * Payment` challenge for 0.01 demo USDC to the provider. A stock MPP client
 * (`@stellar/mpp/charge/client`) signs the SEP-41 transfer's auth entry and
 * retries with an `Authorization: Payment` credential; the server checks and
 * submits the transfer and replies with a `Payment-Receipt` header. The buyer
 * pays the network fee itself (see ../mpp/server.ts for why).
 *
 * MPP's `channel` intent is the same idea as Ampere's channel contract (a
 * deposit, then signed cumulative commitments, then one on-chain close), but
 * it targets the one-way-channel contract with one channel per contract
 * instance. Ampere keeps many channels in one contract and adds keeper claims,
 * forwards and slashing, so it uses its own channel API; README maps the two.
 */
import { createHash } from "node:crypto";
import type { Context } from "hono";
import { mppCharge } from "../mpp/server.js";
import { dep } from "./chain.js";
import { ApiError, oneShotCompletion, sessionSecret } from "./provider.js";

export const MPP_PRICE = "0.01";

let charge: ReturnType<typeof mppCharge> | null = null;

function create() {
  return mppCharge({
    secretKey: process.env.MPP_SECRET_KEY ?? createHash("sha256").update(`ampere-mpp:${sessionSecret()}`).digest("hex"),
    recipient: dep.accounts.provider,
    currency: dep.usdc.contract,
    rpcUrl: dep.rpc,
  });
}

export async function mppComplete(c: Context) {
  const body = (await c.req.json().catch(() => ({}))) as { prompt?: unknown };
  if (typeof body.prompt !== "string" || body.prompt.trim() === "") throw new ApiError("prompt is required");
  charge ??= create();
  const request = new Request(c.req.url, { method: "POST", headers: c.req.raw.headers, body: JSON.stringify(body) });
  const result = await charge(request, MPP_PRICE, "One completion from the Ampere provider");
  if (result.status === 402) return result.challenge;
  const out = await oneShotCompletion(body.prompt, "MPP charge");
  return result.withReceipt(Response.json({ ...out, paid: { amount: MPP_PRICE, asset: dep.usdc.contract, payTo: dep.accounts.provider } }));
}
