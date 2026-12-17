#!/usr/bin/env bash
# Builds the perps market and deploys it to testnet, priced by the price
# guard in deployments.json, with the asset, collateral token and settings in
# scripts/testnet-perps.json. All of them are fixed for good at deployment.
#
#   scripts/deploy-perps.sh <identity>          (from contracts-defi/)
#
# <identity> is a Stellar CLI identity (`stellar keys ls`) funded on testnet,
# never a secret key. VEIL_CLI_NETWORK=<name> uses another CLI network entry
# for testnet.
#
# The new market's pool is empty: fund it with
#   stellar contract invoke --network testnet --source <identity> --id <market> \
#     -- fund --from <identity's G address> --amount <USDC in 7-decimal units>
#
# Testnet only: the settings file names testnet contracts.
set -euo pipefail

IDENTITY="${1:?usage: deploy-perps.sh <identity>}"
NET="${VEIL_CLI_NETWORK:-testnet}"
cd "$(dirname "$0")/.."

field() { sed -n "s/.*\"$1\": \"\\([^\"]*\\)\".*/\\1/p" "$2" | head -1; }
json() { python3 -I -c "import json,sys; d=json.load(open('scripts/testnet-perps.json')); v=d[sys.argv[1]]; print(v if isinstance(v, str) else json.dumps(v))" "$1"; }

WASM="$(scripts/build.sh veil-perps 2>/dev/null)"
HASH="$(shasum -a 256 "$WASM" | cut -d' ' -f1)"

# Deploy only the recorded build: the one CI rebuilds and attests on main.
EXPECTED="$(field veil_perps.wasm expected-hashes.json)"
if [ "$HASH" != "$EXPECTED" ]; then
  echo "This build is $HASH, but expected-hashes.json records $EXPECTED." >&2
  echo "Build with the tools listed there, or record the new hash first." >&2
  exit 1
fi

GUARD="$(field price_guard deployments.json)"
MARKET="$(stellar contract deploy --wasm "$WASM" --source "$IDENTITY" --network "$NET" \
  -- --guard "$GUARD" --asset "$(json asset)" --token "$(json token)" --config "$(json config)")"

echo "perps market: $MARKET"
echo "priced by:    $GUARD"
echo "wasm sha256:  $HASH"
echo "Record them in deployments.json, then fund the pool."
