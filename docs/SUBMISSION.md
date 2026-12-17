# DoraHacks submission text

Copy into the BUIDL form.

**Name:** Ampere

**Tagline:** Every token has a price. Now it has a market.

**GitHub:** https://github.com/shinothelegend/ampere

**Live demo:** https://ampere-black.vercel.app

**Demo video:** https://youtu.be/k_WtxlCISS0, a 2:47 narrated walkthrough recorded on the live site against testnet: the one-click demo, a real model answering, the underpay refusal, the verified build and the slash and payout feed. The same file is in the repo at `docs/demo/ampere-demo.mp4`

**Promo video:** `docs/demo/ampere-promo.mp4`, 55 seconds

---

## What it is

Ampere is a market for AI inference on Stellar. An agent can pay for tokens as they stream, or buy tokens in advance at a fixed price from a provider that loses money if it doesn't deliver.

## The problem

AI agents buy inference in tiny, continuous amounts, from providers they have no reason to trust. Card payments and API credits are built for neither: you prepay a company and hope. And there is no way to lock in a price for capacity you know you will need next week.

## How it works

1. **Stream.** The agent opens a payment channel once. Every 12 tokens it signs a new running total off-chain. The provider verifies the signature before releasing the next chunk, and later claims the last total in a single Soroban transaction.
2. **Forward.** A provider lists a million-token lot at a fixed price and locks 110% of the price as stake. A buyer's payment goes into a channel that releases only against tokens the buyer signs for, so the claims that pay the provider are also the proof of delivery.
3. **Slash.** If the delivery date and a dispute window pass short, anyone can settle. The provider loses stake in proportion to the shortfall; the buyer is paid from it, up to what the buyer paid, and reclaims the unused deposit. A buyer that refuses to sign gains nothing.
4. **Keep.** A provider that goes offline still gets paid: anyone can submit its latest signed state and earn a 1% bounty.

Agents that already speak **x402** or **MPP** can buy one-shot completions through those standards on Stellar, with stock clients.

## Why Stellar

Fees small enough that settling a few cents of inference makes sense, Stellar Asset Contracts so USDC works as-is, native ed25519 verification in Soroban for the channel signatures, and ledgers that close in about five seconds, so a buyer sees settlement happen while they watch.

## What is built

- Three Soroban contracts (channel, forward, bond) with 98 passing tests, including integration tests against the compiled WASM. They are deployed on testnet from a release that GitHub Actions built from the tagged source and attested; a local rebuild gives the same bytes
- Griefing-resistant settlement: a dispute window after the delivery date, buyer payouts capped at what the buyer paid, and scores that need real spend and can't come from the provider itself
- A keeper bounty in the channel contract, with a keeper loop in the backend, a scheduled GitHub Action and a standalone keeper CLI
- A provider backend that meters inference against signed channel states with an atomic meter (Redis Lua when configured), an event indexer, a real LLM on the live site (`openai/gpt-oss-120b` on Groq, any OpenAI-compatible endpoint works), and x402 (`@x402/stellar`) and MPP (`@stellar/mpp`) endpoints. 32 backend tests
- A web app: streaming terminal with a one-click whole demo, forward market with countdowns and dispute windows, provider dashboard, and an explorer with a live verified-build panel and a slash and payout feed
- Both endings verified on testnet from the browser: full delivery settles, short delivery is slashed
- A verification check anyone can run (`npm run verify`, add `:live` for the live part). It confirms the network is testnet and that the deployed WASM is byte-identical to the attested release. Then a brand-new account pays a stream and the result is read back from the chain, the contract rejects forged, overdrawn and replayed claims, a stranger earns a keeper bounty, and stock x402 and MPP clients pay
- Dark and light themes, and the app installs on a phone from the browser (web app manifest and an offline app shell)

## What is simulated

The live site streams a real LLM; a self-hosted copy without an `LLM_API_KEY` falls back to a deterministic text generator. Bulk delivery of million-token lots signs real payments without generating text, and the USDC is a demo asset. The README lists the remaining limits, including the ones we have not solved.

## Contracts (Stellar testnet)

Release: https://github.com/shinothelegend/ampere/releases/tag/contracts-v1.0.0

- channel: `CARSKD5EY7GJQHFZ4QEBYV34MFWBGFJY6XTVSN7LVWQAB2FXEJEDSEUB`
- forward: `CD4TLZ3LPNFBWWV4OIWPBFKCLR32FMP2D2BYQ3AWP3ECX6ACOTXWJLB6`
- bond: `CAVODJJHBDZKBFSSZZ56GDYGLKR7P675AOHGXU7IR4O5QEKMCJULWCIC`
