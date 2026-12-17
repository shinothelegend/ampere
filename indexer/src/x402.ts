/**
 * x402 on Stellar: pay per request with one signed USDC transfer.
 *
 * `POST /api/x402/complete {prompt}` is a standard x402 v2 resource. Without a
 * payment it answers 402 with a `PAYMENT-REQUIRED` header describing the
 * `exact` scheme on `stellar:testnet`: 0.01 demo USDC to the provider. A stock
 * x402 client (`@x402/fetch` with `@x402/stellar`) signs the Soroban auth entry
 * for that transfer and retries with `PAYMENT-SIGNATURE`. The server verifies
 * the payment, produces the completion, settles the transfer on-chain and only
 * then returns the reply, with the settlement in `PAYMENT-RESPONSE`.
 *
 * The facilitator runs in-process: the demo faucet account submits the
 * transaction and pays its fee, so the buyer needs no XLM beyond its reserve.
 * Channels remain the better fit for streams (one deposit, free signatures per
 * chunk, one claim); x402 is the better fit for a single call.
 */
import type { Context } from "hono";
import { x402Facilitator } from "@x402/core/facilitator";
import { x402HTTPResourceServer, x402ResourceServer, type FacilitatorClient, type HTTPAdapter, type HTTPResponseInstructions } from "@x402/core/server";
import { createEd25519Signer } from "@x402/stellar";
import { ExactStellarScheme as FacilitatorScheme } from "@x402/stellar/exact/facilitator";
import { ExactStellarScheme as ServerScheme } from "@x402/stellar/exact/server";
import { dep, keyFor, serialized } from "./chain.js";
import { ApiError, oneShotCompletion } from "./provider.js";

export const X402_NETWORK = "stellar:testnet" as const;
/** 0.01 demo USDC, in stroops. */
export const X402_PRICE = "100000";

let ready: Promise<x402HTTPResourceServer> | null = null;

function build(): Promise<x402HTTPResourceServer> {
  const sponsor = keyFor("faucet");
  const facilitator = new x402Facilitator().register(
    X402_NETWORK,
    new FacilitatorScheme([createEd25519Signer(sponsor.secret(), X402_NETWORK)], { rpcConfig: { url: dep.rpc, horizonUrl: dep.horizon } }),
  );
  const local: FacilitatorClient = {
    verify: (p, r) => facilitator.verify(p, r),
    // the sponsor also pays faucet drips: never let two of its transactions race for a sequence number
    settle: (p, r) => serialized(sponsor.publicKey(), () => facilitator.settle(p, r)),
    getSupported: async () => facilitator.getSupported() as Awaited<ReturnType<FacilitatorClient["getSupported"]>>,
  };
  const resource = new x402ResourceServer(local).register(X402_NETWORK, new ServerScheme());
  const http = new x402HTTPResourceServer(resource, {
    accepts: {
      scheme: "exact",
      network: X402_NETWORK,
      payTo: dep.accounts.provider,
      price: { asset: dep.usdc.contract, amount: X402_PRICE, extra: { name: "USDC (Ampere demo asset)", decimals: 7 } },
      maxTimeoutSeconds: 60,
    },
    description: "One completion from the Ampere provider, paid with a single USDC transfer on Stellar testnet",
    mimeType: "application/json",
    serviceName: "Ampere",
  });
  return http.initialize().then(() => http);
}

const reply = (c: Context, r: HTTPResponseInstructions) =>
  r.isHtml ? c.html(String(r.body ?? ""), r.status as 402, r.headers) : c.json(r.body ?? {}, r.status as 402, r.headers);

export async function x402Complete(c: Context) {
  ready ??= build().catch((e) => {
    ready = null;
    throw e;
  });
  const http = await ready;
  const url = new URL(c.req.url);
  const adapter: HTTPAdapter = {
    getHeader: (n) => c.req.header(n),
    getMethod: () => c.req.method,
    getPath: () => url.pathname,
    getUrl: () => c.req.url,
    getAcceptHeader: () => c.req.header("accept") ?? "",
    getUserAgent: () => c.req.header("user-agent") ?? "",
  };
  // Nothing is charged for a request that cannot be served.
  const body = (await c.req.json().catch(() => ({}))) as { prompt?: unknown };
  if (typeof body.prompt !== "string" || body.prompt.trim() === "") throw new ApiError("prompt is required");

  const paymentHeader = c.req.header("payment-signature") ?? c.req.header("x-payment");
  const verdict = await http.processHTTPRequest({ adapter, path: url.pathname, method: c.req.method, paymentHeader });
  if (verdict.type === "payment-error") return reply(c, verdict.response);
  if (verdict.type === "no-payment-required") throw new ApiError("payment configuration error", 409);

  let out: Awaited<ReturnType<typeof oneShotCompletion>>;
  try {
    out = await oneShotCompletion(body.prompt, "x402");
  } catch (error) {
    // the transfer was only verified, never submitted: the buyer keeps its USDC
    await verdict.cancellationDispatcher.cancel({ reason: "handler_threw", error }).catch(() => undefined);
    throw error;
  }
  const settled = await http.processSettlement(verdict.paymentPayload, verdict.paymentRequirements, verdict.declaredExtensions);
  if (!settled.success) return reply(c, settled.response);
  return c.json({ ...out, paid: { amount: X402_PRICE, asset: dep.usdc.contract, payTo: dep.accounts.provider, tx: settled.transaction, payer: settled.payer } }, 200, settled.headers);
}
