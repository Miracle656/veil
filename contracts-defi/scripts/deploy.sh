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

stellar contract build --package veil-price-guard >/dev/null
WASM=target/wasm32v1-none/release/veil_price_guard.wasm
HASH="$(shasum -a 256 "$WASM" | cut -d' ' -f1)"

GUARD="$(stellar contract deploy --wasm "$WASM" --source "$IDENTITY" --network "$NET" \
  -- --feeds "$(cat scripts/testnet-feeds.json)")"

echo "price guard: $GUARD"
echo "wasm sha256: $HASH"
echo "Record both in deployments.json."
