<div align="center">

<img src="docs/images/hero.gif" alt="Thousands of purple tokens assemble into the word AMPERE above the headline: Every token has a price. Now it has a market." width="100%" />

# Ampere, the inference exchange

**Every token has a price. Now it has a market.**

Pay for AI inference one token at a time, as it streams. Buy tomorrow's tokens today at a fixed price.<br/>
If a provider fails to deliver, its stake pays you. All of it settles on **Stellar**.

[![Stellar testnet](https://img.shields.io/badge/Stellar-testnet-7424cf?style=for-the-badge)](https://stellar.expert/explorer/testnet/contract/CARSKD5EY7GJQHFZ4QEBYV34MFWBGFJY6XTVSN7LVWQAB2FXEJEDSEUB)
[![Soroban contracts](https://img.shields.io/badge/Soroban-3%20contracts-8b2fe6?style=for-the-badge)](contracts/)
[![Contract tests](https://img.shields.io/badge/contract%20tests-98%20passing-a855f7?style=for-the-badge)](#tests)
[![Verify it yourself](https://img.shields.io/badge/verify-on--chain-c084fc?style=for-the-badge)](docs/VERIFY.md)
[![Verified build](https://img.shields.io/badge/build-attested%20contracts--v1.0.0-6d28d9?style=for-the-badge)](https://github.com/shinothelegend/ampere/releases/tag/contracts-v1.0.0)
[![x402 and MPP](https://img.shields.io/badge/agents-x402%20%2B%20MPP-9333ea?style=for-the-badge)](#for-agents-x402-and-mpp)

[**Open the live app**](https://ampere-black.vercel.app) · [**Watch the 55-second promo**](docs/demo/ampere-promo.mp4) · [**Watch the 2-minute walkthrough**](docs/demo/ampere-demo.mp4) · [**Check it on-chain yourself**](docs/VERIFY.md) · [**Deploy your own**](#deploy-to-vercel)

</div>

---

## Why this exists

AI agents buy inference in tiny, continuous amounts from providers they have no reason to trust. Today they prepay a company for API credits and hope. Nobody can lock in a price for the capacity they know they will need next week, and a provider that fails to deliver loses nothing.

Ampere turns inference into something you can pay for **per token**, **in advance**, and **with a guarantee**:

<table>
<tr>
<td width="33%" valign="top"><img src="docs/images/chapter1.jpg" alt="A bolt made of particles beside the headline Pay per token, as it arrives" /><h3>Stream</h3>Open a payment channel once. Every 12 tokens your browser signs a new running total. The provider only releases the next chunk if that signature covers what it has already served. A whole conversation settles in <b>one</b> Stellar transaction.</td>
<td width="33%" valign="top"><img src="docs/images/chapter2.jpg" alt="An hourglass made of particles beside the headline Buy tomorrow's tokens today" /><h3>Forward</h3>Providers sell million-token lots at a fixed price with a delivery date. Your payment sits in a channel that only releases against tokens you sign for, so <b>the claims that pay the provider are also the proof that it delivered</b>.</td>
<td width="33%" valign="top"><img src="docs/images/chapter3.jpg" alt="A cracked shield made of particles beside the headline Miss delivery, lose the stake" /><h3>Slash</h3>Every listing is backed by <b>110%</b> of its price in locked USDC. If the delivery date and a dispute window pass short, anyone can settle: the provider loses stake in proportion to the shortfall, and the buyer is paid from it, up to what it paid.</td>
</tr>
</table>

## See it work

Everything below was recorded against **live Stellar testnet**: a brand-new account, a real channel and real settlement.

| Stream and sign | Settle in one transaction | Underpay, and get refused |
|---|---|---|
| ![The terminal streaming a reply while the meter counts tokens per second, USDC per second and signatures](docs/images/terminal-streamed.jpg) | ![The settlement panel after a claim was paid on-chain, with a link to the transaction](docs/images/terminal-settled.jpg) | ![The provider refusing to continue because the signed total was one stroop short](docs/images/terminal-refused.jpg) |
| 203 tokens in 17 chunks. Each chunk is released against an ed25519 signature over the running total. | The provider submits your last signature. The contract pays exactly that total and nothing more. | Sign even 1 stroop less than you owe and the stream stops with HTTP 402. |

| Market | Provider | Explorer |
|---|---|---|
| ![Forward listings and the demo provider panel](docs/images/market.jpg) | ![A provider's bond, locked stake, free balance and tokens proven](docs/images/provider.jpg) | ![Contract events newest first, each linked to its transaction](docs/images/explorer.jpg) |
| Million-token lots with a strike, a stake and a delivery date. | Bond, locked stake and tokens proven, read straight from the contracts. | Every open, claim, sale, delivery and slash, linked to stellar.expert. |

### Light mode, and an app for your phone

| Light mode | On a phone |
|---|---|
| ![The landing page in light mode: a pale lavender sky with white clouds](docs/images/hero-light.jpg) | ![Four phone screens: the landing in dark and light, the explorer and the market](docs/images/phone.jpg) |
| One tap on the sun icon. The sky, clouds, rain and particles all relight for daylight, and the choice is remembered. | Ampere installs as an app: open it on your phone and choose **Add to Home Screen**. It runs full screen with its own icon, and the app shell opens offline. |

## Don't trust us: verify it

The demo runs on the real Stellar testnet. **You can prove that without trusting this app or its backend:**

```bash
npm run verify        # read-only: no keys and no backend needed
npm start             # in a second terminal, for the live part
npm run verify:live   # pays a real stream as a brand-new account
```

The read-only check confirms that:

- **It's testnet:** RPC and Horizon both answer with the testnet passphrase.
- **The code is ours:** each contract's on-chain WASM is **byte-identical** to the [`contracts-v1.0.0`](https://github.com/shinothelegend/ampere/releases/tag/contracts-v1.0.0) release, which GitHub Actions built from the tagged source and signed a [build provenance attestation](https://github.com/shinothelegend/ampere/attestations) for. Rebuilding locally with the pinned toolchain gives the same bytes.
- **The money is demo USDC:** the token is the asset contract of our demo asset.
- **It's in use:** the contracts have recent events, and their transactions are on Horizon.

The live check goes further:

1. It creates a fresh account with friendbot and funds it with demo USDC.
2. It opens a channel, streams a reply while signing each chunk, and lets the provider claim.
3. It reads the channel, both balances and the events **back from the chain**, not from our API.
4. It asks the contract to accept a forged signature, an overdrawn claim and a replayed claim. **The contract rejects all three.**
5. A stranger's account acts as a keeper: it submits the provider's unclaimed signature with `claim_for` and **earns the 1% bounty**, while the provider receives the rest.
6. A stock **x402** client and a stock **MPP** client each buy a completion, and the check confirms both payments on-chain.

```text
5. Live: pay for a stream as a brand-new user
  PASS  friendbot (testnet only) created GBYSYSMI…
  PASS  opened channel 10 with 1 USDC: SUCCESS in ledger 6281651 (RPC and Horizon agree)
  PASS  streamed 203 tokens in 17 signed chunks, owing 5075 stroops
  PASS  the provider's on-chain USDC rose by exactly 5075 stroops
6. Live: the contract itself rejects cheating
  PASS  a claim signed by someone else's key fails on-chain
  PASS  claiming more than the deposit fails on-chain (Overdrawn)
  PASS  replaying the already-claimed signature fails on-chain (StaleNonce)
```

[`docs/VERIFY.md`](docs/VERIFY.md) also shows how to check it by hand, in a browser or with the Stellar CLI, and how to reproduce the build. The app's **Explorer** shows the same comparison live: each contract's on-chain WASM hash next to the attested release hash (`GET /api/verify`).

To check the release attestation yourself:

```bash
gh release download contracts-v1.0.0 -R shinothelegend/ampere -p '*.wasm'
gh attestation verify ampere-channel.wasm -R shinothelegend/ampere
```

### Deployed contracts (Stellar testnet)

| | Contract | Explorer |
|---|---|---|
| channel | `CARSKD5EY7GJQHFZ4QEBYV34MFWBGFJY6XTVSN7LVWQAB2FXEJEDSEUB` | [open](https://stellar.expert/explorer/testnet/contract/CARSKD5EY7GJQHFZ4QEBYV34MFWBGFJY6XTVSN7LVWQAB2FXEJEDSEUB) |
| bond | `CAVODJJHBDZKBFSSZZ56GDYGLKR7P675AOHGXU7IR4O5QEKMCJULWCIC` | [open](https://stellar.expert/explorer/testnet/contract/CAVODJJHBDZKBFSSZZ56GDYGLKR7P675AOHGXU7IR4O5QEKMCJULWCIC) |
| forward | `CD4TLZ3LPNFBWWV4OIWPBFKCLR32FMP2D2BYQ3AWP3ECX6ACOTXWJLB6` | [open](https://stellar.expert/explorer/testnet/contract/CD4TLZ3LPNFBWWV4OIWPBFKCLR32FMP2D2BYQ3AWP3ECX6ACOTXWJLB6) |
| demo USDC (SAC) | `CC6LWA3JKUDCXZNJRHYZDQDMNERXM3AZH7GGC73UJFC2OC6HGC4TE67N` | [open](https://stellar.expert/explorer/testnet/contract/CC6LWA3JKUDCXZNJRHYZDQDMNERXM3AZH7GGC73UJFC2OC6HGC4TE67N) |

These addresses, the WASM SHA-256 of each contract and the release they were deployed from are in [`deployments/testnet.json`](deployments/testnet.json), and the app reads its contract IDs from that file. [`scripts/deploy-testnet.sh`](scripts/deploy-testnet.sh) deploys only the released WASM, after checking it against the release's `SHA256SUMS`. The "USDC" is a test asset named `USDC` issued by the Ampere issuer account. **It is not Circle's USDC** and has no value.

## Judge's path: three minutes

Open the live app at **[ampere-black.vercel.app](https://ampere-black.vercel.app)**, or run it yourself (see [Run it](#run-it)).

**In a hurry?** Open the **Terminal** and press **Run the whole demo**. In about 40 seconds it funds a demo account, opens a 1 USDC channel, streams an answer while signing every chunk, and settles it in one transaction, with a link to it.

The full path:

1. **Connect → Use a demo account.** A keypair is made in your browser, funded by friendbot and given 100 demo USDC.
2. **Market →** ask the demo provider for the *2M tokens, 1 hour* listing, then **Buy for 3.60 USDC**.
3. **Draw tokens in the terminal → Run.** Watch the meter and the signed states. Press **Try to underpay** to see the provider refuse with a 402.
4. **Draw everything left → Settle 3.60 USDC.** One claim pays the provider and proves 2,000,000 tokens delivered. The transaction links open on stellar.expert.
5. **Settle the forward.** It becomes `Settled` and the provider's stake is released.
6. **To see a slash:** buy the *4 minutes* listing, **Draw 40%**, settle the claim and wait for the date and its 2-minute dispute window to pass. Then **Settle the forward**. You are paid from the stake and can **Reclaim** the unused deposit.
7. **Explorer → Slashes and payouts** lists every slash, quality payout and keeper bounty. The panel above it shows that each contract runs the attested release.

## How it works

```mermaid
flowchart LR
    subgraph Browser
        UI[React app]
        K[session key<br/>signs running totals]
    end
    subgraph Backend["Backend (Node, Hono)"]
        P[provider API<br/>metered inference]
        I[indexer<br/>events + state]
        F[demo USDC faucet]
    end
    subgraph Stellar["Stellar testnet (Soroban)"]
        C[channel]
        FW[forward]
        B[bond]
    end

    UI -- "buy_forward / open / attest<br/>(wallet-signed)" --> FW
    K -- "signed {spent, nonce, epoch_ms}<br/>off-chain, per chunk" --> P
    P -- "claim(last state)" --> C
    P -- "submit_delivery_receipt<br/>settle_forward" --> FW
    FW -- "open(deposit = price)<br/>get_claim" --> C
    FW -- "lock / release / slash stake" --> B
    B -- "get_channel (score weight)" --> C
    I -- "getEvents + reads" --> Stellar
    UI -- "/api" --> I
```

- **`channel`**: one contract, many one-way payment channels. The funder signs cumulative states with an ed25519 key stored in the channel. The recipient claims the highest one and is paid the difference. The signed hash binds the contract, channel, spend, nonce and timestamp.
- **`forward`**: buying a forward opens a channel whose deposit is the full price, so **the deposit is the escrow**, and whose deadline is the delivery date. Delivered tokens are computed from the channel's own recorded claim (`spent × 1e6 / strike`), so there is no receipt to forge.
- **`bond`**: holds provider stake. Only the forward contract can release or slash stake locked behind a forward. Buyers can also score a provider, weighted by what they paid it.
- **Keepers:** a provider that goes offline still gets paid. It opts into a bounty (here 1%, at most 5%) with `set_keeper_bounty`, and then **anyone** can submit its latest signed state with `claim_for` before the channel's deadline and earn the bounty. The backend runs a keeper pass every minute, a GitHub Actions schedule calls the live one every 10 minutes, and `npm --prefix indexer run keeper` runs an independent keeper with your own key. The same pass settles forwards once they are fully paid or past their dispute window, and expires unsold listings.
- **The meter** that stops a signature being replayed for free tokens is atomic: a Redis Lua script on Upstash or Vercel KV when one is configured, so every serverless instance shares it, and a file otherwise.

## For agents: x402 and MPP

Agents that already speak an HTTP payment standard can buy from Ampere without learning its channel protocol. `GET /api/standards` lists all three ways to pay:

| Endpoint | Standard | How it pays | Best for |
|---|---|---|---|
| `POST /api/x402/complete` | [x402](https://github.com/coinbase/x402) `exact` scheme on `stellar:testnet`, through `@x402/stellar` | One signed USDC transfer per request, checked before any work and settled before the reply | One-shot completions |
| `POST /api/mpp/complete` | [MPP](https://mpp.dev) `charge` intent with the reference [`@stellar/mpp`](https://www.npmjs.com/package/@stellar/mpp) server | One USDC payment per request, answered with an MPP receipt | One-shot completions |
| `POST /api/provider/infer` | Ampere channels | One deposit, then a free ed25519 signature per 12 tokens and one claim at the end | Long streams and forwards |

Both standard endpoints answer an unpaid request with HTTP 402 and a challenge that stock clients understand. The scripts below are stock clients with no Ampere code in the payment path; each creates a fresh testnet account, or uses `BUYER_SECRET`:

```bash
cd indexer
API=https://ampere-black.vercel.app/api npm run x402-agent -- "What is a forward?"
API=https://ampere-black.vercel.app/api npm run mpp-agent -- "What is a forward?"
```

**How Ampere channels relate to MPP channels.** They solve the same problem the same way: a buyer deposits once, signs cumulative off-chain commitments, and the seller redeems the latest one. Ampere's commitment is the ed25519-signed `{contract, channel, spent, nonce, epoch_ms}`, which is MPP's cumulative voucher. They differ in two ways, both on purpose:

- **One contract holds every channel**, so `forward` can read a channel's recorded claim as proof of delivery, and so `bond` can weight a score by what was really paid. MPP's Stellar channel deploys one contract per channel.
- **The byte layout of a commitment is Ampere's own.** An MPP channel client cannot pay an Ampere channel without a small adapter, which is why the one-shot standards above sit next to it rather than replacing it.

### Why Stellar

- **Low fees:** settling a few cents of inference is worth doing.
- **Stellar Asset Contracts:** USDC works as-is.
- **Native ed25519 verification in Soroban:** checks every channel signature on-chain.
- **Ledgers close in about five seconds:** a buyer watches settlement happen.

### Slash rules, as implemented

| Outcome | Result |
|---|---|
| Delivered in full | Stake released, forward `Settled` |
| Short after the delivery date **and** the dispute window | The provider loses `50% × fraction undelivered` of the stake. The buyer receives it **up to what it paid through the channel**; any excess is burned. The rest of the stake is released |
| Nothing delivered | The provider loses 50% of the stake; the buyer receives it up to what it paid |
| Never sold | `expire_forward` or `cancel_forward` frees the stake |
| Spend-weighted buyer score below 60 for a day | 20% of the provider's free bond, capped **at what the unhappy buyers paid**, split among them by spend |

The provider picks the dispute window when listing, from 1 minute to 24 hours. During it the provider can still land any signed state the buyer gave it, so a late claim is never counted as a missed delivery. Capping the buyer's share at what it paid means a buyer who refuses to sign gains nothing: it paid nothing, so it is owed nothing, while the provider still loses the stake for a real shortfall.

Scores are hardened the same way: a channel must have paid at least 0.1 USDC to score, the provider cannot score its own channels, and each channel scores once.

The brief's 100% slash for a fraud-provable receipt is **not implemented**. Receipts are read from the channel and cannot be forged, so nothing would trigger it.

## Run it

Prerequisites: Node 24. For the contracts: Rust, the `wasm32v1-none` target and `stellar-cli` 30.x.

```bash
npm run setup     # installs indexer/ and web/
npm run build     # builds the web app
npm start         # API + web app on http://localhost:8787
```

The backend needs two testnet keys: one for the demo provider, and one holding demo USDC for the faucet. It reads `PROVIDER_SECRET` and `FAUCET_SECRET` from the environment, or falls back to Stellar CLI identities named `ampere-provider` and `ampere-faucet`. See [`.env.example`](.env.example). **No secrets are stored in this repo.**

To run against **your own** deployment:

```bash
for n in deployer issuer provider agent faucet; do
  stellar keys generate ampere-$n --network testnet --fund
done
(cd contracts && stellar contract build)
bash scripts/deploy-testnet.sh
```

Then give `ampere-faucet` a trustline to your USDC and pay it some from `ampere-issuer`.

Optional settings, all from the environment:

| Variable | What it does |
|---|---|
| `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL` | Serve a real model instead of the reference generator, from any OpenAI-compatible endpoint. The default base URL is Groq's, which has a free tier. Streams, metering and settlement work the same either way |
| `KV_REST_API_URL` and `KV_REST_API_TOKEN`, or `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` | Share the meter and the keeper's signed states across serverless instances. Adding Upstash Redis or Vercel KV under a Vercel project's **Storage** tab sets these |
| `MPP_SECRET_KEY` | The MPP server's challenge key. Derived from `SESSION_SECRET` if unset |
| `KEEPER_SECRET`, `MIN_BOUNTY_STROOPS` | For `npm --prefix indexer run keeper`: the key that submits claims and earns bounties, and the smallest bounty worth a transaction |

### Deploy to Vercel

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fshinothelegend%2Fampere&project-name=ampere&env=PROVIDER_SECRET,FAUCET_SECRET,SESSION_SECRET&envDescription=Testnet-only%20keys%20for%20the%20demo%20provider%20and%20the%20demo-USDC%20faucet%2C%20plus%20any%20long%20random%20string%20for%20SESSION_SECRET&envLink=https%3A%2F%2Fgithub.com%2Fshinothelegend%2Fampere%2Fblob%2Fmain%2F.env.example)

[`vercel.json`](vercel.json) serves `web/dist` as the site and the API as one serverless function. The button asks for three values:

| Variable | Value |
|---|---|
| `PROVIDER_SECRET` | testnet secret of the demo provider (`stellar keys secret ampere-provider`) |
| `FAUCET_SECRET` | testnet secret of the account holding demo USDC (`stellar keys secret ampere-faucet`) |
| `SESSION_SECRET` | any long random string |

Then add the optional `LLM_API_KEY` and a KV store from the table above. [`vercel.json`](vercel.json) also schedules a daily keeper pass, and [`.github/workflows/keeper.yml`](.github/workflows/keeper.yml) runs one every 10 minutes.

Use testnet keys only. Never use a key that holds real funds.

## Tests

| What | Command | Result |
|---|---|---|
| Contract unit tests | `cd contracts && stellar contract build && cargo test --workspace` | channel 34, bond 28, forward 24 |
| Contract integration tests, real compiled WASM of all three | same | 12, including keeper claims, dispute windows and griefing by refusing to sign |
| Lints | `cd contracts && cargo clippy --workspace --all-targets -- -D warnings` | clean |
| Provider signatures, sessions, the meter on both stores (the Redis Lua scripts run in a Lua VM behind a fake Upstash server), keeper races | `npm --prefix indexer test` | 31 |
| End to end against live testnet | `npm start`, then `cd indexer && npx tsx src/e2e.ts` | list, buy, stream, underpay refused, signature replay refused, claim, receipt |
| The deployment is on testnet and matches this code | `npm run verify` | network passphrase, WASM hashes equal the local build, demo USDC, recent events on Horizon |
| A brand-new account pays a stream, checked on-chain | `npm start`, then `npm run verify:live` | friendbot, trustline, faucet, open, stream, claim; balances and events read back; forged, overdrawn and replayed claims rejected by the contract; a stranger's keeper earns the bounty; stock x402 and MPP clients pay |
| The release build is reproducible and attested | `gh attestation verify`, and a local rebuild | the hashes of the release, the local build and the on-chain WASM are equal |

The browser flow was also run end to end on testnet, with both endings, and the walkthrough video shows it. `provider-agent/` contains the earlier command-line clients for the same flows.

## What is real vs simulated

| Real | Simulated |
|---|---|
| Every transaction, balance, stake lock, claim, refund and slash, on testnet | **The model.** By default, text comes from a deterministic reference generator, not an LLM |
| Every per-chunk ed25519 signature, made in the browser and verified by the provider | **Bulk delivery.** "Draw 40%" and "Draw everything left" sign real payments for token counts with no text generated behind them |
| Settlement and slash math, in the contracts | **The USDC**, which is a demo asset |
| Events and state shown in the app, read from Stellar RPC and the contracts | **The provider's identity.** There is one demo provider run by the backend; the contracts themselves are permissionless |

## Honest limits

- **Delivery is acknowledged by the buyer's signatures.** A buyer can still refuse to sign and make a provider look short, but it no longer gains by it: its payout is capped at what it paid, and the dispute window gives the provider time to land what it holds. The provider can still lose stake to a buyer that takes tokens and never signs, so a provider should stop serving the moment a signature is missing, which the backend does.
- **Without a shared store, the meter is per instance.** With Upstash or Vercel KV configured, every instance shares one atomic meter. Without one, as on the live demo until a store is added, each serverless instance keeps its own: an old signature could be replayed against a fresh instance until the channel is claimed, and the keeper only claims channels its instance served. Settling forwards does not depend on it.
- **Scores can still be gamed upward with a second account.** A provider cannot score its own channels, and a score needs 0.1 USDC of real spend, but a provider that funds another account can pay itself and praise itself. The demo's own streams spend less than 0.1 USDC, so they cannot be scored.
- **The MPP endpoint's buyer pays its own network fee.** `@stellar/mpp` 0.7 needs stellar-sdk 15, which cannot read current testnet ledger headers when it sponsors fees, so MPP runs unsponsored in a separate package (`indexer/mpp`). x402 payments are fee-sponsored.
- **No Stellar Registry entry.** Stellar CLI 30 has no `registry` command. The verified build comes from the GitHub release attestation instead, and the app checks it against the chain.
- **No millisecond on-chain time.** Soroban's ledger timestamp is whole seconds. `epoch_ms` is carried in each signed state as evidence, not used as a clock.
- **Ampere channels are not MPP channels.** The one-shot x402 and MPP endpoints are standard; the streaming channel keeps its own commitment layout, as explained in [For agents](#for-agents-x402-and-mpp).
- **RPC keeps events for about a week.** The indexer persists what it has seen. On a fresh serverless instance, older events come only from the snapshot in `indexer/data/`. Balances and forward state are unaffected.
- **The contracts are unaudited testnet code.** The faucet, listing and keeper endpoints are open and only lightly rate limited.

## Layout

```
contracts/       Soroban contracts (Rust, soroban-sdk 30)
indexer/         Backend: provider API, x402 and MPP endpoints, keeper, event indexer, faucet, verify check (TypeScript, Hono)
web/             Frontend and installable app (Vite, React, Tailwind, Framer Motion, WebGL)
api/             Vercel function entry for the backend
provider-agent/  Command-line provider and agent clients
deployments/     Testnet addresses and WASM hashes
docs/            Verification guide, submission text, videos, screenshots
scripts/         Deploy script (deploys the attested release only)
.github/         CI, the attested contract release, the scheduled keeper
```

The sky, clouds, rain and lightning are WebGL shaders written for this app. The logo and the 3D icons were rendered with three.js. Nothing on screen is stock art.

Built for **Stellar Hacks: Full Orbit**.
