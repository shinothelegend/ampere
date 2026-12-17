/** One-line summary of a contract event, from its topic and data fields. */
import type { ChainEvent } from "./api";
import { tokens, usdc } from "./format";

const s = (v: unknown) => String(v ?? "0");

export function describe(e: ChainEvent): string {
  const d = e.data;
  switch (e.type) {
    case "channel_opened": return `Channel ${e.topic}: ${usdc(s(d.deposit))} USDC deposited`;
    case "channel_claimed": return `Channel ${e.topic}: ${usdc(s(d.paid_now))} USDC claimed at nonce ${s(d.nonce)}`;
    case "channel_closed": return `Channel ${e.topic} closed, ${usdc(s(d.refunded))} USDC returned`;
    case "channel_refunded": return `Channel ${e.topic}: ${usdc(s(d.refunded))} USDC refunded`;
    case "forward_listed": return `Forward ${e.topic}: ${tokens(s(d.tokens_committed))} tokens at ${usdc(s(d.strike_per_million))} USDC/1M`;
    case "forward_sold": return `Forward ${e.topic}: sold for ${usdc(s(d.escrow))} USDC`;
    case "delivery_submitted": return `Forward ${e.topic}: ${tokens(s(d.tokens_delivered))} tokens proven`;
    case "forward_settled": return `Forward ${e.topic}: delivered in full`;
    case "forward_closed": return `Forward ${e.topic}: ${s(d.reason)}`;
    case "stake_slashed": return `Forward ${e.topic}: short delivery, ${usdc(s(d.to_buyer))} USDC to the buyer${BigInt(s(d.burned)) > 0n ? `, ${usdc(s(d.burned))} burned` : ""}`;
    case "forward_stake_slashed": return `Forward ${e.topic}: stake split, ${usdc(s(d.to_buyer))} USDC to the buyer${BigInt(s(d.burned)) > 0n ? `, ${usdc(s(d.burned))} burned` : ""}`;
    case "stake_locked": return `Forward ${e.topic}: ${usdc(s(d.amount))} USDC locked`;
    case "stake_released": return `Forward ${e.topic}: ${usdc(s(d.amount))} USDC released`;
    case "bond_posted": return `${usdc(s(d.amount))} USDC bonded`;
    case "bond_withdrawn": return `${usdc(s(d.amount))} USDC withdrawn`;
    case "attested": return `Channel ${s(d.channel_id)} scored ${s(d.score)}/100`;
    case "bond_slashed": return `${usdc(s(d.slashed))} USDC slashed, average score ${s(d.average_score)}, shared by ${s(d.payees)} low scorer${s(d.payees) === "1" ? "" : "s"}`;
    case "quality_payout": return `Channel ${s(d.channel_id)}: ${usdc(s(d.amount))} USDC paid back for a low score`;
    case "keeper_paid": return `Channel ${e.topic}: keeper earned ${usdc(s(d.bounty))} USDC for claiming`;
    case "keeper_bounty_set": return `Keepers earn ${Number(s(d.bps)) / 100}% for claiming on this provider's behalf`;
    default: return e.contract.charAt(0).toUpperCase() + e.contract.slice(1);
  }
}
