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
- **Live deployment** (https://ampere-black.vercel.app): x402 and MPP were paid by the stock clients against Vercel on Dec 17. The keeper runs every 10 minutes from `.github/workflows/keeper.yml` and daily from the Vercel cron.

## What only the owner can do

1. **Vercel → Settings → Environment Variables:** add `LLM_API_KEY`, for example a free Groq key. The default base URL and model are Groq's. Then redeploy.
2. **Vercel → Storage:** add Upstash Redis or Vercel KV and connect it to the project. It sets `KV_REST_API_URL` and `KV_REST_API_TOKEN`. Then the meter and keeper are shared across serverless instances.
3. Upload the demo video to YouTube. The current video was recorded before the Dec 17 changes, but the flow it shows is unchanged. Then submit on DoraHacks using `docs/SUBMISSION.md`.

## Known gaps (all stated in the README)

- Without a KV store, the meter and keeper claims are per serverless instance.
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
