# Check that Ampere really runs on Stellar testnet

You don't have to trust this app or its backend. Every check below reads the public Stellar testnet directly.

The addresses come from [`deployments/testnet.json`](../deployments/testnet.json):

| What | Address |
|---|---|
| Channel contract | `CARSKD5EY7GJQHFZ4QEBYV34MFWBGFJY6XTVSN7LVWQAB2FXEJEDSEUB` |
| Bond contract | `CAVODJJHBDZKBFSSZZ56GDYGLKR7P675AOHGXU7IR4O5QEKMCJULWCIC` |
| Forward contract | `CD4TLZ3LPNFBWWV4OIWPBFKCLR32FMP2D2BYQ3AWP3ECX6ACOTXWJLB6` |
| Demo USDC (asset contract) | `CC6LWA3JKUDCXZNJRHYZDQDMNERXM3AZH7GGC73UJFC2OC6HGC4TE67N` |
| Demo provider account | `GDN3VLHJF2ZXAWMLBVTQKCKHLYKSUK5JREPBGP2DA7OF7S3FU3SM4XZE` |

They were deployed on 2026-12-17 from the [`contracts-v1.0.0`](https://github.com/shinothelegend/ampere/releases/tag/contracts-v1.0.0) release. The app's **Explorer** page compares each contract's on-chain WASM with that release live.

## 1. In a browser, in two minutes

1. Open the channel contract on the public explorer:
   https://stellar.expert/explorer/testnet/contract/CARSKD5EY7GJQHFZ4QEBYV34MFWBGFJY6XTVSN7LVWQAB2FXEJEDSEUB
   The URL and the page header say **testnet**. The same address on the mainnet explorer shows nothing.
2. In the app, open **Terminal**, use a demo account, press **Run**, then **Settle**. Note the amount, for example *Paid 0.0005075 USDC*.
   Or press **Run the whole demo**, which does all of it in one click.
3. Open **Explorer** in the app. The panel at the top shows each contract's on-chain WASM hash next to the release hash. Below it, the top row is your claim. Click its transaction hash. It opens on stellar.expert, which is run by a third party, and shows the same channel, the same amount in stroops (0.0005075 USDC = 5075) and a ledger time from a few seconds ago.
4. On that transaction page, open the contract events. You will see `channel_claimed` emitted by the channel contract above.

## 2. With the Stellar CLI

```bash
# The network these addresses live on answers with the testnet passphrase.
curl -s https://horizon-testnet.stellar.org | grep network_passphrase

# Download the deployed contract code and hash it.
stellar contract fetch --id CARSKD5EY7GJQHFZ4QEBYV34MFWBGFJY6XTVSN7LVWQAB2FXEJEDSEUB --network testnet -o channel.wasm
sha256sum channel.wasm

# Download the release and check that GitHub Actions built it from this repository's tagged source.
gh release download contracts-v1.0.0 -R shinothelegend/ampere -p '*.wasm' -p SHA256SUMS
sha256sum -c SHA256SUMS
gh attestation verify ampere-channel.wasm -R shinothelegend/ampere

# Read a channel straight from the contract (no backend involved).
stellar contract invoke --id CARSKD5EY7GJQHFZ4QEBYV34MFWBGFJY6XTVSN7LVWQAB2FXEJEDSEUB --network testnet \
  --source-account GDN3VLHJF2ZXAWMLBVTQKCKHLYKSUK5JREPBGP2DA7OF7S3FU3SM4XZE --send=no -- get_channel --channel_id 10
```

Expected hashes, also recorded in `deployments/testnet.json`:

| Contract | SHA-256 of the WASM |
|---|---|
| channel | `2bb1187ba9138ba1b18912377f36554b0061d242efc035f24c048eed29c56ed1` |
| bond | `a28340636f04d17e6498f67b47384f0c494ff065848ae3a2d17ac1c4d5913d08` |
| forward | `aebbd1f652a8e45bcc48b342437c39e17c1b22734de26cb039c2b2fd5c72c345` |

### Reproduce the build

The release is built by [`.github/workflows/release.yml`](../.github/workflows/release.yml) with the Rust toolchain pinned in [`contracts/rust-toolchain.toml`](../contracts/rust-toolchain.toml) (1.100.1) and stellar-cli 30.0.1. The same commands on your machine give the same bytes:

```bash
git checkout contracts-v1.0.0
cd contracts
for c in channel bond forward; do
  stellar contract build --optimize --package "$c" --out-dir ../release-local \
    --meta source_repo=github:shinothelegend/ampere --meta home_domain=ampere-black.vercel.app
done
sha256sum ../release-local/*.wasm
```

On Windows without the MSVC build tools, prefix the build with `RUSTUP_TOOLCHAIN=stable-x86_64-pc-windows-gnu` (also rustc 1.100.1). That build was checked: it is byte-identical to the Linux release.

## 3. The automated check

```bash
npm --prefix indexer run verify             # read-only: no keys, no backend needed
npm start                                   # in another terminal, for the live part
npm --prefix indexer run verify -- --live   # pays a real stream as a brand-new user
```

The read-only part confirms that:

- RPC and Horizon both answer with the testnet passphrase.
- Each contract's on-chain WASM matches the recorded hash and the release's `SHA256SUMS`, and your local build in `release-local/` if you made one, byte for byte.
- The USDC contract is the asset contract of the demo asset.
- Each contract has recent events, and their transactions are on Horizon.

The live part:

1. Creates a new account with **friendbot**, which exists only on testnet.
2. Adds a trustline and receives 100 demo USDC from the faucet.
3. Opens a 1 USDC channel on-chain, streams a reply while signing each chunk, and lets the provider claim.
4. Reads the results back from the chain, not from the API: the channel's `paid` amount, both USDC balances, and the `channel_opened` and `channel_claimed` events.
5. Asks the contract to accept a forged signature, an overdrawn claim and a replayed claim. The contract rejects all three.
6. Leaves a signed state unclaimed, then has a second brand-new account act as a keeper: it submits that state with `claim_for`, earns the 1% bounty, and the provider receives the rest. Both payouts are read back from the token balances.
7. Runs a stock x402 client and a stock MPP client against the API and confirms each payment transaction on-chain.

Every transaction is printed with its stellar.expert link. A run on 2026-12-17 against the new deployment passed every check, including a 5050-stroop keeper claim that paid the stranger 50 and the provider 5000.

The standard endpoints were also paid on the live deployment, with `API=https://ampere-black.vercel.app/api` and the stock clients:

- x402: https://stellar.expert/explorer/testnet/tx/ee6e3c6cf843a76bcd0627400ffdc564b90cd369dbaa6f87d4a632816a6fd4af
- MPP: https://stellar.expert/explorer/testnet/tx/c3d9dbd85aa3f41eeae83bb87c9b5e698c6b751ba5a199fe922c227de22184da

`npx tsx indexer/src/e2e.ts` covers the forward and bond side: listing, buying, the delivery receipt and the settle rules. It needs the local `ampere-agent` key.

## What "demo USDC" means

The token is named USDC, but it is issued by Ampere's own testnet issuer account `GCTZDOQN…4MO5`. It is not Circle's USDC and has no value. Testnet itself is reset by the Stellar network from time to time. If the contracts ever disappear, redeploy them with `scripts/deploy-testnet.sh`, which deploys the attested release after checking its checksums.
