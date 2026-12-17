# Ampere: status and what is left

Updated 2026-12-17. Hackathon deadline: **2026-12-29 12:00 UTC-8**.

## Done and verified

- **Contracts** (`contracts/`): 98 tests pass (channel 34, bond 28, forward 24, integration 12), clippy clean.
  - Hardened on Dec 17:
    - Forwards have a dispute window of 1 minute to 24 hours after delivery.
    - A buyer's slash payout is capped at what it paid, and the excess is burned.
    - Scores need 0.1 USDC of spend, and a provider cannot score itself.
    - The channel contract has a keeper bounty (`claim_for`, at most 5%).
  - Released as `contracts-v1.0.0`:
    - Built and attested by GitHub Actions (`gh attestation verify` passes).
    - A local rebuild is byte-identical.
    - Deployed to testnet from that release, with a 1% keeper bounty.
- **Backend** (`indexer/`), 32 unit tests:
  - provider API with an optional real LLM (`LLM_API_KEY`)
  - atomic meter (Upstash or Vercel KV via Lua, or a file)
  - keeper loop: claims, settles forwards, expires unsold listings
  - x402 (`@x402/stellar`) and MPP (`@stellar/mpp`, in `indexer/mpp`) endpoints
  - `/api/verify` and `/api/standards`
  - event indexer and faucet
- **Web app** (`web/`):
  - Terminal: a one-click whole demo.
  - Market: countdowns and dispute windows.
  - Provider: a dispute window picker.
  - Explorer: a verified-build panel and a slash and payout filter.
  - Checked in a browser at desktop and 375px.
- **Testnet proof** (`npm --prefix indexer run verify [-- --live]`), all 8 sections passed on Dec 17 against the new deployment:
  - stream and claim
  - forged, overdrawn and replayed claims rejected
  - a stranger's keeper earns the bounty
  - stock x402 and MPP clients pay
- **Live deployment** (https://ampere-black.vercel.app): serves `openai/gpt-oss-120b` on Groq, with the meter and keeper on Upstash Redis. On Dec 17 the full `verify:live` run against Vercel passed all 45 checks, including the keeper bounty and the stock x402 and MPP clients. The keeper runs every 10 minutes from `.github/workflows/keeper.yml` and daily from the Vercel cron.

## What only the owner can do

Done on Dec 17: `LLM_API_KEY` (Groq) and Upstash Redis are set in Vercel.

Also done on Dec 17: `docs/demo/ampere-demo.mp4` was re-recorded on the live site with a voiceover (2:47).

Also done on Dec 17: the walkthrough is on YouTube at https://youtu.be/k_WtxlCISS0, linked from the README and `docs/SUBMISSION.md`.

1. Submit on DoraHacks using `docs/SUBMISSION.md`.

## Known gaps (all stated in the README)

- A self-hosted copy without a KV store keeps the meter and keeper claims per serverless instance.
- A provider can still praise itself through a second funded account.
- MPP buyers pay their own network fee: stellar-sdk 15 can't sponsor fees on current testnet.
- No Stellar Registry entry: CLI 30 has no `registry` command. The build is verified through the GitHub attestation instead.

## Notes

- **If testnet is reset:**
  1. Run `bash scripts/deploy-testnet.sh`. It downloads the release and checks `SHA256SUMS`.
  2. Fund `ampere-faucet` with the demo USDC again.
  3. Push to redeploy Vercel.
- **Identities:** `ampere-deployer`, `ampere-issuer`, `ampere-provider`, `ampere-agent` and `ampere-faucet` live in the Stellar CLI keystore on this machine only.
- **Windows build quirks:**
  - Always run `stellar contract build` before `cargo test --workspace`, because the integration tests import the built WASM.
  - Without the MSVC tools, use `RUSTUP_TOOLCHAIN=stable-x86_64-pc-windows-gnu`.
