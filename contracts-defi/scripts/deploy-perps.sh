#!/usr/bin/env bash
# Builds the perps contract and deploys one market to testnet, priced by the
# price guard in deployments.json, with that market's asset, collateral token
# and settings in scripts/testnet-perps.json. All of them are fixed for good at
# deployment. One contract is one market, and every market runs the same wasm.
#
#   scripts/deploy-perps.sh <identity> <market>      (from contracts-defi/)
#   scripts/deploy-perps.sh my-testnet-key BTC
#
# <identity> is a Stellar CLI identity (`stellar keys ls`) funded on testnet,
# never a secret key. <market> is a name in scripts/testnet-perps.json.
# VEIL_CLI_NETWORK=<name> uses another CLI network entry for testnet.
#
# The new market's pool is empty: fund it with
#   stellar contract invoke --network testnet --source <identity> --id <market> \
#     -- fund --from <identity's G address> --amount <USDC in 7-decimal units>
#
# Testnet only: the settings file names testnet contracts.
set -euo pipefail

IDENTITY="${1:?usage: deploy-perps.sh <identity> <market>}"
NAME="${2:?usage: deploy-perps.sh <identity> <market>, a name in scripts/testnet-perps.json}"
NET="${VEIL_CLI_NETWORK:-testnet}"
cd "$(dirname "$0")/.."

field() { sed -n "s/.*\"$1\": \"\\([^\"]*\\)\".*/\\1/p" "$2" | head -1; }
# One of the market's settings, as JSON, or bare when it is a string.
setting() {
  python3 -I - "$NAME" "$1" <<'EOF'
import json, sys
markets = json.load(open('scripts/testnet-perps.json'))
name, key = sys.argv[1:]
if name not in markets:
    sys.exit(f"No market {name} in scripts/testnet-perps.json: it has {', '.join(markets)}.")
value = markets[name][key]
print(value if isinstance(value, str) else json.dumps(value))
EOF
}

ASSET="$(setting asset)"
TOKEN="$(setting collateral)"
CONFIG="$(setting config)"
GUARD="$(field price_guard deployments.json)"

WASM="$(scripts/build.sh veil-perps 2>/dev/null)"
HASH="$(shasum -a 256 "$WASM" | cut -d' ' -f1)"

# Deploy only the recorded build: the one CI rebuilds and attests on main.
EXPECTED="$(field veil_perps.wasm expected-hashes.json)"
if [ "$HASH" != "$EXPECTED" ]; then
  echo "This build is $HASH, but expected-hashes.json records $EXPECTED." >&2
  echo "Build with the tools listed there, or record the new hash first." >&2
  exit 1
fi

# The guard is fixed for good too, so a market is not deployed on one that
# cannot price its asset now.
PRICE="$(stellar contract invoke --network "$NET" --source "$IDENTITY" --id "$GUARD" --send=no \
  -- lastprice --asset "$ASSET" 2>/dev/null || true)"
if [ -z "$PRICE" ] || [ "$PRICE" = null ]; then
  echo "The guard $GUARD gives no price for $NAME now, so no market was deployed." >&2
  exit 1
fi

MARKET="$(stellar contract deploy --wasm "$WASM" --source "$IDENTITY" --network "$NET" \
  -- --guard "$GUARD" --asset "$ASSET" --token "$TOKEN" --config "$CONFIG")"

echo "perps market: $MARKET ($NAME)"
echo "priced by:    $GUARD, now $PRICE"
echo "wasm sha256:  $HASH"
echo "Record them in deployments.json, then fund the pool."
