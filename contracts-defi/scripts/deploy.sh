#!/usr/bin/env bash
# Builds the price guard and deploys it to testnet with the sources in
# scripts/testnet-feeds.json, which are fixed for good at deployment.
#
#   scripts/deploy.sh <identity>          (from contracts-defi/)
#
# <identity> is a Stellar CLI identity (`stellar keys ls`) funded on testnet,
# never a secret key. VEIL_CLI_NETWORK=<name> uses another CLI network entry
# for testnet, for example a local forwarder to the public RPC.
#
# Testnet only: the feeds file names testnet contracts.
set -euo pipefail

IDENTITY="${1:?usage: deploy.sh <identity>}"
NET="${VEIL_CLI_NETWORK:-testnet}"
cd "$(dirname "$0")/.."

WASM="$(scripts/build.sh 2>/dev/null)"
HASH="$(shasum -a 256 "$WASM" | cut -d' ' -f1)"

# Deploy only the recorded build: the one CI rebuilds and attests on main.
EXPECTED="$(sed -n 's/.*"veil_price_guard.wasm": "\([0-9a-f]*\)".*/\1/p' expected-hashes.json)"
if [ "$HASH" != "$EXPECTED" ]; then
  echo "This build is $HASH, but expected-hashes.json records $EXPECTED." >&2
  echo "Build with the tools listed there, or record the new hash first." >&2
  exit 1
fi

GUARD="$(stellar contract deploy --wasm "$WASM" --source "$IDENTITY" --network "$NET" \
  -- --feeds "$(cat scripts/testnet-feeds.json)")"

echo "price guard: $GUARD"
echo "wasm sha256: $HASH"
echo "Record both in deployments.json."
