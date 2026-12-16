# Ampere: status and what is left

Updated 2026-12-16. Hackathon deadline: **2026-12-29 12:00 UTC-8**.

## Done and verified

- **Contracts** (`contracts/`): 84 tests pass, clippy clean, deployed on testnet (`deployments/testnet.json`). Redeployed on Dec 16 after fixing a bond exploit (a dust payment plus a bad score could take 20% of a provider's bond; payout is now capped at what the unhappy buyers paid).
- **Backend** (`indexer/`): provider API, event indexer, demo faucet. 16 unit tests, plus `src/e2e.ts` against live testnet. Fixed on Dec 16 before publishing: one signed state could pay for multiple streams (now metered per channel in `src/meter.ts`).
- **Web app** (`web/`): Landing, Terminal, Market, Provider, Explorer. Checked in a browser at desktop and 390px.
- **Testnet proof** (`docs/VERIFY.md`, `npm --prefix indexer run verify [-- --live]`): on Dec 16 every check passed. The network is testnet, the on-chain WASM of all three contracts is byte-identical to the local build, and a fresh friendbot account paid a stream that was read back from the chain. The contracts rejected forged, overdrawn and replayed claims.
- **Full judge flow run in the browser on testnet**, both endings: delivered and settled; short, slashed, deposit reclaimed.
- **Deploy config**: `vercel.json` + `api/index.mjs`. The function bundle was run locally; it has **not** been deployed to Vercel yet.
- **README**, **DoraHacks text** (`docs/SUBMISSION.md`), **demo video** (`docs/demo/ampere-demo.mp4`, 2:56, recorded against testnet, captions, no voiceover).

## What is left (needs the owner's accounts)

The code is at https://github.com/shinothelegend/ampere. `.agents/` (third-party reference images) must never be published.

1. Import the repo into Vercel and set `PROVIDER_SECRET`, `FAUCET_SECRET`, `SESSION_SECRET`. Get the values locally with `stellar keys secret ampere-provider` and `stellar keys secret ampere-faucet`. Click through the README's "Try it in three minutes" on the deployed URL.
2. Upload the demo video and submit on DoraHacks using `docs/SUBMISSION.md`.

## Known gaps (all stated in the README)

- A buyer can refuse to sign and collect a slash (inherent to buyer-metered channels).
- The provider must claim before the channel deadline; the demo claims when the client presses Settle.
- The per-channel meter is per instance on serverless hosting; production needs a shared store.
- Self-scoring can inflate a provider's rating.
- Default model is a reference generator. The `LLM_API_KEY` path is untested against a live model.
- Not byte-compatible with `@stellar/mpp`.

## Notes

- Testnet is reset by the network from time to time. If the contracts vanish: `bash scripts/deploy-testnet.sh`, fund `ampere-faucet` with the demo USDC again, rebuild, redeploy.
- Identities `ampere-deployer`, `ampere-issuer`, `ampere-provider`, `ampere-agent`, `ampere-faucet` live in the Stellar CLI keystore on this machine only.
- Windows quirk: always `stellar contract build` before `cargo test --workspace` (integration tests import the built WASM).
