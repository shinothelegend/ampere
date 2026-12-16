# Ampere: the Inference Exchange

A market for AI inference on **Stellar testnet**.

- **Stream.** Agents pay per token over a payment channel. Every few tokens the client signs a new running total, and the provider only releases the next chunk if the signature covers what it has served. A whole conversation settles in one transaction.
- **Forward.** Providers sell million-token lots at a fixed price for later delivery, and lock 110% of that price as stake.
- **Slash-guarded.** If the delivery date passes short, anyone can settle the forward and the buyer is paid from the stake, in proportion to the shortfall.

Demo video: [`docs/demo/ampere-demo.mp4`](docs/demo/ampere-demo.mp4)

## Deployed on Stellar testnet

| | Contract | Explorer |
|---|---|---|
| channel | `CCG7H3MLT4GHOCDJIJCCD53CQZHPY5EKBDIEMILFEAA6CS445IZXXGDQ` | [open](https://stellar.expert/explorer/testnet/contract/CCG7H3MLT4GHOCDJIJCCD53CQZHPY5EKBDIEMILFEAA6CS445IZXXGDQ) |
| bond | `CAOK6V7YZHQJQKMC52UE5SBG5524USXQHU5JOZ5ANKMFOVYEFBW4CQ2U` | [open](https://stellar.expert/explorer/testnet/contract/CAOK6V7YZHQJQKMC52UE5SBG5524USXQHU5JOZ5ANKMFOVYEFBW4CQ2U) |
| forward | `CDWSW3HKLHWR4B5H3JKG6JTBCHVADANQK3QBWDG6XXYLSJUULSEYI7JW` | [open](https://stellar.expert/explorer/testnet/contract/CDWSW3HKLHWR4B5H3JKG6JTBCHVADANQK3QBWDG6XXYLSJUULSEYI7JW) |
| demo USDC (SAC) | `CC6LWA3JKUDCXZNJRHYZDQDMNERXM3AZH7GGC73UJFC2OC6HGC4TE67N` | [open](https://stellar.expert/explorer/testnet/contract/CC6LWA3JKUDCXZNJRHYZDQDMNERXM3AZH7GGC73UJFC2OC6HGC4TE67N) |

Machine-readable, including WASM SHA-256s: [`deployments/testnet.json`](deployments/testnet.json). The web app and backend read their contract IDs from that file.

**Check it yourself:** [`docs/VERIFY.md`](docs/VERIFY.md) shows how to confirm all of this on the public chain, by hand or with `npm --prefix indexer run verify` (add `-- --live` to pay a real stream as a brand-new account and read the result back from the contracts).

The "USDC" is a test asset named `USDC`, issued by the Ampere issuer account and wrapped as a Stellar Asset Contract. **It is not Circle's USDC** and has no value.

## Try it in three minutes

With the app running (see [Run it](#run-it)):

1. **Connect → Use a demo account.** A keypair is made in your browser, funded by friendbot and given 100 demo USDC.
2. **Market →** ask the demo provider for the *2M tokens, 1 hour* listing, then **Buy for 3.60 USDC**.
3. **Draw tokens in the terminal → Run.** Watch the meter and the signed states. Press **Try to underpay** to see the provider refuse with a 402.
4. **Draw everything left → Settle 3.60 USDC.** One claim pays the provider and proves 2,000,000 tokens delivered. The transaction links open on stellar.expert.
5. **Settle the forward.** It becomes `Settled` and the provider's stake is released.
6. To see a slash: buy the *4 minutes* listing, **Draw 40%**, settle the claim, wait for the date to pass, then **Settle the forward**. You are paid from the stake and can **Reclaim** the unused deposit.

## Architecture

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

- **`channel`**: one contract, many one-way payment channels. The funder signs cumulative states with an ed25519 key stored in the channel; the recipient claims the highest one and is paid the delta. The signed hash binds the contract, channel, spend, nonce and timestamp.
- **`forward`**: buying a forward opens a channel whose deposit is the full price, so **that deposit is the escrow** and whose deadline is the delivery date. Delivered tokens are computed from the channel's own recorded claim (`spent × 1e6 / strike`), so there is no receipt parameter to forge.
- **`bond`**: holds provider stake. Only the forward contract can release or slash stake locked behind a forward. Buyers can also score a provider, weighted by what they paid it.

### Slash rules, as implemented

| Outcome | Result |
|---|---|
| Delivered in full | Stake released, forward `Settled` |
| Short after the delivery date | Buyer receives `50% × fraction undelivered` of the stake; the rest is released |
| Nothing delivered | Buyer receives 50% of the stake |
| Never sold | `expire_forward` or `cancel_forward` frees the stake |
| Spend-weighted buyer score below 60 for a day | 20% of the provider's bond, capped at free bond **and at what the unhappy buyers paid**, split among them |

The brief's 100% slash for a fraud-provable receipt is **not implemented**: receipts are read from the channel and cannot be forged, so there is no case that would trigger it.

## Run it

Prerequisites: Node 24. For the contracts: Rust, the `wasm32v1-none` target and `stellar-cli` 30.x.

```bash
npm run setup     # installs indexer/ and web/
npm run build     # builds the web app
npm start         # API + web app on http://localhost:8787
```

The backend needs two testnet keys, one for the demo provider and one holding demo USDC for the faucet. It reads `PROVIDER_SECRET` and `FAUCET_SECRET` from the environment, or falls back to Stellar CLI identities named `ampere-provider` and `ampere-faucet`. See [`.env.example`](.env.example). No secrets are stored in this repo.

To run against **your own** deployment:

```bash
for n in deployer issuer provider agent faucet; do
  stellar keys generate ampere-$n --network testnet --fund
done
(cd contracts && stellar contract build)
bash scripts/deploy-testnet.sh
```

Then give `ampere-faucet` a trustline to your USDC and pay it some from `ampere-issuer`.

A real model can replace the reference generator: set `LLM_API_KEY` (and optionally `LLM_BASE_URL`, `LLM_MODEL`) for any OpenAI-compatible endpoint. That path is implemented but was **not tested against a live model**.

### Deploy to Vercel

[`vercel.json`](vercel.json) serves `web/dist` as the site and the API as one serverless function. Import the repo, set `PROVIDER_SECRET`, `FAUCET_SECRET` and `SESSION_SECRET`, deploy.

## Tests

| What | Command | Result |
|---|---|---|
| Contract unit tests | `cd contracts && stellar contract build && cargo test --workspace` | channel 29, bond 24, forward 22 |
| Contract integration tests, real compiled WASM of all three | same | 9 |
| Lints | `cd contracts && cargo clippy --workspace --all-targets -- -D warnings` | clean |
| Provider signature, session and metering checks | `npm --prefix indexer test` | 16 |
| End to end against live testnet | `npm start`, then `cd indexer && npx tsx src/e2e.ts` | list, buy, stream, underpay refused, signature replay refused, claim, receipt |
| Deployment is on testnet and matches this code | `npm --prefix indexer run verify` | network passphrase, WASM hashes equal the local build, demo USDC, recent events on Horizon |
| A brand-new account pays a stream, checked on-chain | `npm start`, then `npm --prefix indexer run verify -- --live` | friendbot, trustline, faucet, open, stream, claim; balances and events read back; forged, overdrawn and replayed claims rejected by the contract |

The browser flow above was also run end to end on testnet, both endings, and is what the demo video shows. `provider-agent/` contains the earlier command-line clients for the same flows.

## What is real vs simulated

| Real | Simulated |
|---|---|
| Every transaction, balance, stake lock, claim, refund and slash, on testnet | **The model.** By default, text comes from a deterministic reference generator, not an LLM |
| Every per-chunk ed25519 signature, made in the browser and verified by the provider | **Bulk delivery.** "Draw 40%" and "Draw everything left" sign real payments for token counts with no text generated behind them |
| Settlement and slash math, in the contracts | **The USDC**, which is a demo asset |
| Events and state shown in the app, read from Stellar RPC and the contracts | **The provider's identity.** There is one demo provider run by the backend; the contracts themselves are permissionless |

## Honest limits

- **Delivery is acknowledged by the buyer's signatures.** A buyer who buys a forward and then refuses to sign for any usage makes the provider look short and collects the slash. This is inherent to buyer-metered channels and is not solved here. Provider-signed service receipts plus a dispute window would be the next step.
- **The provider has to claim before the delivery date.** The channel rejects claims after its deadline. The demo provider claims when the client presses Settle; a production provider would hold the signed states itself and claim automatically.
- **The provider keeps a meter per channel.** A signature only pays for new tokens because the backend remembers what each channel has already been served (`indexer/src/meter.ts`, persisted to disk). On serverless hosting that record is per instance, so a production deployment needs a shared store, otherwise an old signature could be replayed against a fresh instance until the channel is claimed.
- **Scores can be gamed upward.** A provider can pay itself through its own channels and score itself highly. The payout cap stops the opposite attack (paying a provider dust to drain its bond with a bad score), but not fake praise.
- **No millisecond on-chain time.** Soroban's ledger timestamp is whole seconds. `epoch_ms` is carried in each signed state as evidence, not used as a clock.
- **Not interoperable with `@stellar/mpp` or `mppx`.** The design is MPP-style, but Ampere uses one multi-channel contract (so `forward` can read claims) and its own commitment byte layout.
- **RPC keeps events for about a week.** The indexer persists what it has seen; on a fresh serverless instance older events come only from the snapshot in `indexer/data/`. Balances and forward state are unaffected.
- Contracts are unaudited testnet code. The faucet and listing endpoints are open and only lightly rate limited.

## Layout

```
contracts/       Soroban contracts (Rust, soroban-sdk 30)
indexer/         Backend: provider API, event indexer, faucet (TypeScript, Hono)
web/             Frontend (Vite, React, Tailwind, Framer Motion)
api/             Vercel function entry for the backend
provider-agent/  Command-line provider and agent clients
deployments/     Testnet addresses
scripts/         Deploy script
```

Built for Stellar Hacks: Full Orbit.
