#!/usr/bin/env bash
# Builds the price guard and deploys it with the sources in
# scripts/<network>-feeds.json, which are fixed for good at deployment.
#
#   scripts/deploy.sh <identity> [testnet|mainnet]      (from contracts-defi/)
#
# <identity> is a Stellar CLI identity (`stellar keys ls`) funded on that
# network, never a secret key. The network is testnet unless mainnet is named.
#
# It deploys only when all of these hold:
#   - the build is the recorded one, which CI rebuilds and attests on main
#     (expected-hashes.json);
#   - the deployer holds at least 30 XLM, read through that network's own XLM
#     contract, which also shows the RPC serves that network;
#   - every asset is Accepted from the live sources, read through the same RPC
#     (scripts/check-sources.mjs, reads only).
# Deploying on mainnet costs about 27 XLM: the wasm upload and the contract
# both pay rent for mainnet's minimum of 120 days.
#
# VEIL_DRY_RUN=1 runs every check and stops before sending anything; <identity>
# can then be any G-address that holds 30 XLM. The RPC settings are in
# scripts/network.sh.
set -euo pipefail

IDENTITY="${1:?usage: deploy.sh <identity> [testnet|mainnet]}"
NETWORK="${2:-testnet}"
cd "$(dirname "$0")/.."
# shellcheck source=scripts/network.sh
source scripts/network.sh "$NETWORK"
FEEDS="scripts/$NETWORK-feeds.json"

WASM="$(scripts/build.sh 2>/dev/null)"
HASH="$(sha256 "$WASM")"

EXPECTED="$(sed -n 's/.*"veil_price_guard.wasm": "\([0-9a-f]*\)".*/\1/p' expected-hashes.json)"
if [ "$HASH" != "$EXPECTED" ]; then
  echo "This build is $HASH, but expected-hashes.json records $EXPECTED." >&2
  echo "Build with the tools listed there, or record the new hash first." >&2
  exit 1
fi
echo "Build: $HASH, the recorded one."

ADDRESS="$(stellar keys address "$IDENTITY")"
STROOPS="$(stellar contract invoke --id "$XLM" --source "$READER" "${NET_ARGS[@]}" --send=no \
  -- balance --id "$ADDRESS" 2>/dev/null | tr -d '"' || true)"
if ! [[ "$STROOPS" =~ ^[0-9]+$ ]]; then
  echo "Could not read the XLM of $ADDRESS on $NETWORK through $RPC_URL." >&2
  echo "The account may not exist there, or that RPC does not serve $NETWORK." >&2
  exit 1
fi
if [ "$STROOPS" -lt 300000000 ]; then
  echo "$ADDRESS holds $((STROOPS / 10000000)) XLM on $NETWORK. Deploying needs at least 30." >&2
  exit 1
fi
echo "Deployer: $ADDRESS, $((STROOPS / 10000000)) XLM on $NETWORK."

echo
echo "Reading every $NETWORK source first:"
if ! node scripts/check-sources.mjs "$NETWORK" "$RPC_URL"; then
  echo "Not deploying: every asset must be Accepted from the live sources." >&2
  exit 1
fi
echo

if [ "${VEIL_DRY_RUN:-}" = 1 ]; then
  echo "Dry run: every check passed. Without VEIL_DRY_RUN this deploys the build"
  echo "above on $NETWORK with $FEEDS, signed by $IDENTITY."
  exit 0
fi

GUARD="$(stellar contract deploy --wasm "$WASM" --source "$IDENTITY" "${NET_ARGS[@]}" \
  -- --feeds "$(cat "$FEEDS")")"

echo "price guard on $NETWORK: $GUARD"
echo "wasm sha256: $HASH"
echo "Record both in deployments.json, under \"$NETWORK\"."
