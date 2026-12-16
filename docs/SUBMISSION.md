# DoraHacks submission text

Copy into the BUIDL form. Add the live demo link once the app is deployed.

**Name:** Ampere

**Tagline:** Every token has a price. Now it has a market.

**GitHub:** https://github.com/shinothelegend/ampere

**Live demo:** _add after deploying_

**Demo video:** `docs/demo/ampere-demo.mp4`, a 2:10 walkthrough recorded live on testnet (upload to YouTube or attach)

**Promo video:** `docs/demo/ampere-promo.mp4`, 55 seconds

---

## What it is

Ampere is a market for AI inference on Stellar. An agent can pay for tokens as they stream, or buy tokens in advance at a fixed price from a provider that loses money if it doesn't deliver.

## The problem

AI agents buy inference in tiny, continuous amounts, from providers they have no reason to trust. Card payments and API credits are built for neither: you prepay a company and hope. And there is no way to lock in a price for capacity you know you will need next week.

## How it works

1. **Stream.** The agent opens a payment channel once. Every 12 tokens it signs a new running total off-chain. The provider verifies the signature before releasing the next chunk, and later claims the last total in a single Soroban transaction.
2. **Forward.** A provider lists a million-token lot at a fixed price and locks 110% of the price as stake. A buyer's payment goes into a channel that releases only against tokens the buyer signs for, so the claims that pay the provider are also the proof of delivery.
3. **Slash.** If the delivery date passes short, anyone can settle. The buyer is paid from the provider's stake in proportion to the shortfall and reclaims the unused deposit.

## Why Stellar

Fees small enough that settling a few cents of inference makes sense, Stellar Asset Contracts so USDC works as-is, native ed25519 verification in Soroban for the channel signatures, and ledgers that close in about five seconds, so a buyer sees settlement happen while they watch.

## What is built

- Three Soroban contracts (channel, forward, bond), deployed on testnet, with 84 passing tests including integration tests against the compiled WASM
- A provider backend that meters inference against signed channel states, plus an event indexer
- A web app: streaming terminal, forward market, provider dashboard, explorer
- Both endings verified on testnet from the browser: full delivery settles, short delivery is slashed
- A verification check anyone can run (`npm run verify`, add `:live` for the live part). It confirms the network is testnet and that the deployed WASM is byte-identical to the repo. Then a brand-new account pays a stream and the result is read back from the chain, and the contract rejects forged, overdrawn and replayed claims
- Dark and light themes, and the app installs on a phone from the browser (web app manifest and an offline app shell)

## What is simulated

The default model is a deterministic text generator rather than an LLM, bulk delivery of million-token lots signs real payments without generating text, and the USDC is a demo asset. The README lists the remaining limits, including the ones we have not solved.

## Contracts (Stellar testnet)

- channel: `CCG7H3MLT4GHOCDJIJCCD53CQZHPY5EKBDIEMILFEAA6CS445IZXXGDQ`
- forward: `CDWSW3HKLHWR4B5H3JKG6JTBCHVADANQK3QBWDG6XXYLSJUULSEYI7JW`
- bond: `CAOK6V7YZHQJQKMC52UE5SBG5524USXQHU5JOZ5ANKMFOVYEFBW4CQ2U`
