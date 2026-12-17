/**
 * A stock MPP client buying one Ampere completion with the `stellar` charge
 * method. Payment is handled entirely by `@stellar/mpp/charge/client` (see ../mpp), which
 * wraps fetch: it reads the 402 challenge, signs the USDC transfer and retries.
 *
 *   API=https://ampere-black.vercel.app/api npm --prefix indexer run mpp-agent -- "What is a forward?"
 *
 * Set BUYER_SECRET to pay from an existing testnet account that holds demo USDC.
 */
import { installMppFetch } from "../mpp/agent.js";
import { dep } from "./chain.js";
import { freshBuyer } from "./agent-setup.js";

const API = (process.env.API ?? "http://localhost:8787/api").replace(/\/$/, "");
const prompt = process.argv.slice(2).join(" ") || "In one paragraph, what does a machine payment protocol do?";

const buyer = await freshBuyer(API);
console.log(`buyer ${buyer.publicKey()}`);

const plain = globalThis.fetch;
const unpaid = await plain(`${API}/mpp/complete`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt }) });
console.log(`without payment: HTTP ${unpaid.status}, challenge: ${(unpaid.headers.get("www-authenticate") ?? "missing").slice(0, 60)}…`);

installMppFetch(buyer.secret(), dep.rpc, (step) => console.log(`  mpp: ${step}`));
const res = await fetch(`${API}/mpp/complete`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt }) });
console.log(`with payment: HTTP ${res.status}`);
const receipt = res.headers.get("payment-receipt");
if (receipt) {
  const r = JSON.parse(Buffer.from(receipt, "base64url").toString()) as { method: string; reference: string; status?: string };
  console.log(`receipt: ${r.method} ${r.status ?? ""} ${dep.explorer}/tx/${r.reference}`);
}
const body = (await res.json()) as { text?: string; tokens?: number };
console.log(body.text ? `\n${body.text}\n(${body.tokens} tokens)` : body);
process.exit(res.ok ? 0 : 1);
