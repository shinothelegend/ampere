# Check that Ampere really runs on Stellar testnet

You don't have to trust this app or its backend. Every check below reads the public Stellar testnet directly.

The addresses come from [`deployments/testnet.json`](../deployments/testnet.json):

| What | Address |
|---|---|
| Channel contract | `CCG7H3MLT4GHOCDJIJCCD53CQZHPY5EKBDIEMILFEAA6CS445IZXXGDQ` |
| Bond contract | `CAOK6V7YZHQJQKMC52UE5SBG5524USXQHU5JOZ5ANKMFOVYEFBW4CQ2U` |
| Forward contract | `CDWSW3HKLHWR4B5H3JKG6JTBCHVADANQK3QBWDG6XXYLSJUULSEYI7JW` |
| Demo USDC (asset contract) | `CC6LWA3JKUDCXZNJRHYZDQDMNERXM3AZH7GGC73UJFC2OC6HGC4TE67N` |
| Demo provider account | `GDN3VLHJF2ZXAWMLBVTQKCKHLYKSUK5JREPBGP2DA7OF7S3FU3SM4XZE` |

## 1. In a browser, in two minutes

1. Open the channel contract on the public explorer:
   https://stellar.expert/explorer/testnet/contract/CCG7H3MLT4GHOCDJIJCCD53CQZHPY5EKBDIEMILFEAA6CS445IZXXGDQ
   The URL and the page header say **testnet**. The same address on the mainnet explorer shows nothing.
2. In the app, open **Terminal**, use a demo account, press **Run**, then **Settle**. Note the amount, for example *Paid 0.0005075 USDC*.
3. Open **Explorer** in the app. The top row is your claim. Click its transaction hash. It opens on stellar.expert, which is run by a third party, and shows the same channel, the same amount in stroops (0.0005075 USDC = 5075) and a ledger time from a few seconds ago.
4. On that transaction page, open the contract events. You will see `channel_claimed` emitted by the channel contract above.

## 2. With the Stellar CLI

```bash
# The network these addresses live on answers with the testnet passphrase.
curl -s https://horizon-testnet.stellar.org | grep network_passphrase

# Download the deployed contract code and hash it.
stellar contract fetch --id CCG7H3MLT4GHOCDJIJCCD53CQZHPY5EKBDIEMILFEAA6CS445IZXXGDQ --network testnet -o channel.wasm
sha256sum channel.wasm
# Build the code in this repository and compare: the hashes must be identical.
cd contracts && stellar contract build && sha256sum target/wasm32v1-none/release/channel.wasm

# Read a channel straight from the contract (no backend involved).
stellar contract invoke --id CCG7H3MLT4GHOCDJIJCCD53CQZHPY5EKBDIEMILFEAA6CS445IZXXGDQ --network testnet \
  --source-account GDN3VLHJF2ZXAWMLBVTQKCKHLYKSUK5JREPBGP2DA7OF7S3FU3SM4XZE --send=no -- get_channel --channel_id 10
```

Expected hashes, also recorded in `deployments/testnet.json`:

| Contract | SHA-256 of the WASM |
|---|---|
| channel | `ceb0a03c00e50dbad4814c73851b9c0395776d47ee0db9ea6b47db9d35f4286e` |
| bond | `8cc8d7773b5bc92f7467fdcca383384f89ff6f07e39d76d268f7624734ad2ec6` |
| forward | `c086948cf4f34877b6f2432145d7ac382e67f5b309322739725934f9438a5948` |

## 3. The automated check

```bash
npm --prefix indexer run verify             # read-only: no keys, no backend needed
npm start                                   # in another terminal, for the live part
npm --prefix indexer run verify -- --live   # pays a real stream as a brand-new user
```

The read-only part confirms that:

- RPC and Horizon both answer with the testnet passphrase.
- Each contract's on-chain WASM matches the recorded hash and your local build, byte for byte.
- The USDC contract is the asset contract of the demo asset.
- Each contract has recent events, and their transactions are on Horizon.

The live part:

1. Creates a new account with **friendbot**, which exists only on testnet.
2. Adds a trustline and receives 100 demo USDC from the faucet.
3. Opens a 1 USDC channel on-chain, streams a reply while signing each chunk, and lets the provider claim.
4. Reads the results back from the chain, not from the API: the channel's `paid` amount, both USDC balances, and the `channel_opened` and `channel_claimed` events.
5. Asks the contract to accept a forged signature, an overdrawn claim and a replayed claim. The contract rejects all three.

Every transaction is printed with its stellar.expert link. A run on 2026-12-16 passed every check. Its trustline, faucet, open and claim transactions were:

- https://stellar.expert/explorer/testnet/tx/46a4c0ddf4cf0dc9b678f374c7d2d856957648e04ce2d32811468477308736f9
- https://stellar.expert/explorer/testnet/tx/0265b73939eee5ebe51884aa79309fa0b5185650cfd4f4d20a3ef3edbfa99662
- https://stellar.expert/explorer/testnet/tx/9877322b91c4a2136ee3edbda8354ecc6c45415805835aa93419ba8732ba2af3
- https://stellar.expert/explorer/testnet/tx/2cd2c6b18c140d73779ae76fc53cad4476bf89cc68383e806870a36e2c6031c7

`npx tsx indexer/src/e2e.ts` covers the forward and bond side: listing, buying, the delivery receipt and the settle rules. It needs the local `ampere-agent` key.

## What "demo USDC" means

The token is named USDC, but it is issued by Ampere's own testnet issuer account `GCTZDOQN…4MO5`. It is not Circle's USDC and has no value. Testnet itself is reset by the Stellar network from time to time. If the contracts ever disappear, redeploy them with `scripts/deploy-testnet.sh`.
