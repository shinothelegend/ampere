/**
 * A stock x402 client buying one Ampere completion. Nothing here is Ampere
 * code except the account setup: payment is handled entirely by `@x402/fetch`
 * and `@x402/stellar`, the same packages any x402 agent uses.
 *
 *   API=https://ampere-black.vercel.app/api npm --prefix indexer run x402-agent -- "What is a payment channel?"
 *
 * Set BUYER_SECRET to pay from an existing testnet account that holds demo USDC.
 */
import { x402Client, wrapFetchWithPayment, decodePaymentResponseHeader } from "@x402/fetch";
import { createEd25519Signer } from "@x402/stellar";
import { ExactStellarScheme } from "@x402/stellar/exact/client";
import { dep } from "./chain.js";
import { freshBuyer } from "./agent-setup.js";

const API = (process.env.API ?? "http://localhost:8787/api").replace(/\/$/, "");
const prompt = process.argv.slice(2).join(" ") || "In one paragraph, why pay for inference per request?";

const buyer = await freshBuyer(API);
console.log(`buyer ${buyer.publicKey()}`);

const unpaid = await fetch(`${API}/x402/complete`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt }) });
console.log(`without payment: HTTP ${unpaid.status}, PAYMENT-REQUIRED header ${unpaid.headers.get("payment-required") ? "present" : "missing"}`);

const client = new x402Client()
  .register("stellar:*", new ExactStellarScheme(createEd25519Signer(buyer.secret(), "stellar:testnet"), { url: dep.rpc }))
  // x402 clients pay only well-known assets by default. Opt in to the demo USDC, and cap each payment at 0.05 of it.
  .setSpendControls({ allowedAssets: [{ network: "stellar:testnet", asset: dep.usdc.contract, maxAmountPerPayment: "500000" }] });
const pay = wrapFetchWithPayment(fetch, client);
const res = await pay(`${API}/x402/complete`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt }) });
const body = (await res.json()) as { text?: string; tokens?: number; error?: string };
console.log(`with payment: HTTP ${res.status}`);
const receipt = res.headers.get("payment-response");
if (receipt) {
  const s = decodePaymentResponseHeader(receipt);
  console.log(`settled on ${s.network}: ${dep.explorer}/tx/${s.transaction}`);
}
console.log(body.text ? `\n${body.text}\n(${body.tokens} tokens)` : body);
process.exit(res.ok ? 0 : 1);
