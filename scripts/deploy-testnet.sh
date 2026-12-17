#!/usr/bin/env bash
# Deploys Ampere to Stellar TESTNET and writes deployments/testnet.json.
# Testnet only. Keys live in the Stellar CLI keystore (never in this repo).
#
# Prereqs: stellar-cli 30.x, `stellar keys generate <name> --network testnet --fund`
# for: ampere-deployer ampere-issuer ampere-provider ampere-agent
#
# Deploys the WASM published by the `Release contracts` workflow for TAG
# (default contracts-v1.0.0), so what runs on-chain is exactly what GitHub
# built and attested. Rebuild locally to check the hashes:
#   cd contracts && stellar contract build --optimize --package channel \
#     --meta source_repo=github:shinothelegend/ampere --meta home_domain=ampere-black.vercel.app
# Set WASM_DIR to deploy local builds instead (files named ampere-<contract>.wasm).
set -euo pipefail

NET=testnet
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TAG="${TAG:-contracts-v1.0.0}"
WASM="${WASM_DIR:-$ROOT/release}"
OUT="$ROOT/deployments"
mkdir -p "$OUT"
if [ -z "${WASM_DIR:-}" ]; then
  rm -rf "$WASM" && mkdir -p "$WASM"
  gh release download "$TAG" -R shinothelegend/ampere -D "$WASM"
  (cd "$WASM" && sha256sum -c SHA256SUMS)
fi

DEPLOYER=$(stellar keys address ampere-deployer)
ISSUER=$(stellar keys address ampere-issuer)
PROVIDER=$(stellar keys address ampere-provider)
AGENT=$(stellar keys address ampere-agent)
ASSET="USDC:$ISSUER"

say() { printf '\n== %s\n' "$*"; }

say "trustlines for $ASSET"
for who in ampere-provider ampere-agent; do
  stellar tx new change-trust --line "$ASSET" --source "$who" --network $NET >/dev/null
done

say "mint demo USDC (issuer -> provider 10,000, agent 1,000)"
stellar tx new payment --source ampere-issuer --destination "$PROVIDER" --asset "$ASSET" --amount 100000000000 --network $NET >/dev/null
stellar tx new payment --source ampere-issuer --destination "$AGENT"    --asset "$ASSET" --amount 10000000000  --network $NET >/dev/null

say "wrap USDC as a Stellar Asset Contract"
USDC=$(stellar contract id asset --asset "$ASSET" --network $NET)
if ! stellar contract invoke --id "$USDC" --source ampere-deployer --network $NET -- decimals >/dev/null 2>&1; then
  stellar contract asset deploy --asset "$ASSET" --source ampere-deployer --network $NET --alias ampere-usdc >/dev/null
fi
echo "usdc  $USDC"

say "deploy channel"
CHANNEL=$(stellar contract deploy --wasm "$WASM/ampere-channel.wasm" --source ampere-deployer --network $NET --alias ampere-channel | tail -1)
echo "channel $CHANNEL"

say "deploy bond"
BOND=$(stellar contract deploy --wasm "$WASM/ampere-bond.wasm" --source ampere-deployer --network $NET --alias ampere-bond \
  -- --admin "$DEPLOYER" --token "$USDC" --channel "$CHANNEL" | tail -1)
echo "bond  $BOND"

say "deploy forward"
FORWARD=$(stellar contract deploy --wasm "$WASM/ampere-forward.wasm" --source ampere-deployer --network $NET --alias ampere-forward \
  -- --token "$USDC" --channel "$CHANNEL" --bond "$BOND" | tail -1)
echo "forward $FORWARD"

say "wire bond -> forward (admin, once)"
stellar contract invoke --id "$BOND" --source ampere-deployer --network $NET -- set_forward --forward "$FORWARD" >/dev/null

say "provider offers keepers a 1% bounty for claiming on its behalf"
stellar contract invoke --id "$CHANNEL" --source ampere-provider --network $NET -- set_keeper_bounty --recipient "$PROVIDER" --bps 100 >/dev/null

hash() { sha256sum "$WASM/ampere-$1.wasm" | cut -d' ' -f1; }
cat > "$OUT/testnet.json" <<EOF
{
  "network": "testnet",
  "passphrase": "Test SDF Network ; September 2015",
  "rpc": "https://soroban-testnet.stellar.org",
  "horizon": "https://horizon-testnet.stellar.org",
  "explorer": "https://stellar.expert/explorer/testnet",
  "usdc": { "contract": "$USDC", "asset": "$ASSET", "decimals": 7, "note": "Demo test asset named USDC issued by the Ampere issuer account. Not Circle USDC." },
  "contracts": { "channel": "$CHANNEL", "bond": "$BOND", "forward": "$FORWARD" },
  "release": "$TAG",
  "wasmSha256": { "channel": "$(hash channel)", "bond": "$(hash bond)", "forward": "$(hash forward)" },
  "accounts": { "deployer": "$DEPLOYER", "issuer": "$ISSUER", "provider": "$PROVIDER", "agent": "$AGENT" }
}
EOF
say "done -> $OUT/testnet.json"
cat "$OUT/testnet.json"
