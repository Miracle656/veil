#!/usr/bin/env bash
# Checks that the price guard running on testnet is built from this source,
# and that the Stellar Registry's name for it points at it. Reads only: no
# transaction and no fee.
#
#   scripts/verify.sh <identity>          (from contracts-defi/)
#
# <identity> is any Stellar CLI identity (`stellar keys ls`) whose account
# exists on testnet. It only signs simulations of reads from the Registry.
#
# It compares the wasm's SHA-256 three ways:
#   1. built here, from this checkout, with `stellar contract build --locked`;
#   2. run by the deployed guard, read from the ledger;
#   3. published in the testnet Registry under the guard's name, whose
#      registered address must also be the deployed guard.
#
# The same hash needs the same tools: the versions in expected-hashes.json,
# which the wasm also records (`stellar contract info meta`).
set -euo pipefail

IDENTITY="${1:?usage: verify.sh <identity>}"
NET=testnet
cd "$(dirname "$0")/.."

field() { sed -n "s/.*\"$1\": \"\\([^\"]*\\)\".*/\\1/p" "$2" | head -1; }
GUARD="$(field price_guard deployments.json)"
REGISTRY="$(field registry deployments.json)"
NAME="$(field registry_name deployments.json)"
WANT_RUSTC="$(field rustc expected-hashes.json)"
WANT_CLI="$(field stellar_cli expected-hashes.json)"
EXPECTED="$(field veil_price_guard.wasm expected-hashes.json)"

HAVE_RUSTC="$(rustc --version | cut -d' ' -f2)"
HAVE_CLI="$(stellar --version | head -1 | cut -d' ' -f2)"
if [ "$HAVE_RUSTC" != "$WANT_RUSTC" ] || [ "$HAVE_CLI" != "$WANT_CLI" ]; then
  echo "Note: this machine has rustc $HAVE_RUSTC and stellar-cli $HAVE_CLI."
  echo "The deployed wasm was built with rustc $WANT_RUSTC and stellar-cli $WANT_CLI;"
  echo "with other versions the build below will not match."
  echo
fi

sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }
read_registry() {
  stellar contract invoke --network "$NET" --source "$IDENTITY" --id "$REGISTRY" --send=no -- "$@" 2>/dev/null | tr -d '"'
}

stellar contract build --locked --package veil-price-guard >/dev/null 2>&1
BUILT="$(sha256 target/wasm32v1-none/release/veil_price_guard.wasm)"
ONCHAIN="$(stellar contract info hash --contract-id "$GUARD" --network "$NET" 2>/dev/null)"
REGISTERED="$(read_registry fetch_hash --wasm_name "$NAME")"
NAMED="$(read_registry fetch_contract_id --contract_name "$NAME")"

printf '%-30s %s\n' \
  "Built here from source" "$BUILT" \
  "Recorded in expected-hashes" "$EXPECTED" \
  "Run by the guard on testnet" "$ONCHAIN" \
  "Published in the Registry" "$REGISTERED" \
  "Registry name $NAME" "$NAMED"
echo

ok=1
[ "$BUILT" = "$EXPECTED" ] || { echo "MISMATCH: this build is not the recorded one."; ok=0; }
[ "$ONCHAIN" = "$BUILT" ] || { echo "MISMATCH: the guard on testnet does not run this source."; ok=0; }
[ "$REGISTERED" = "$ONCHAIN" ] || { echo "MISMATCH: the Registry's hash is not the wasm the guard runs."; ok=0; }
[ "$NAMED" = "$GUARD" ] || { echo "MISMATCH: the Registry's name points to another contract."; ok=0; }
if [ "$ok" = 1 ]; then
  echo "All match: $NAME ($GUARD) on testnet runs this source."
else
  exit 1
fi
