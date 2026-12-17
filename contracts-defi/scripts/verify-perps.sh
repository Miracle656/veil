#!/usr/bin/env bash
# Checks that the perps market running on testnet is built from this source
# and priced by the recorded price guard. Reads only: no transaction and no fee.
#
#   scripts/verify-perps.sh <identity>          (from contracts-defi/)
#
# <identity> is any Stellar CLI identity (`stellar keys ls`) whose account
# exists on testnet. It only signs a simulation of the market's `market` read.
#
# It compares the wasm's SHA-256 three ways: built here with scripts/build.sh,
# recorded in expected-hashes.json, and run by the deployed market. Then it
# checks that the market reads the guard in deployments.json, and the build's
# SEP-55 attestation (`stellar contract info build`).
set -euo pipefail

IDENTITY="${1:?usage: verify-perps.sh <identity>}"
NET=testnet
cd "$(dirname "$0")/.."

field() { sed -n "s/.*\"$1\": \"\\([^\"]*\\)\".*/\\1/p" "$2" | head -1; }
sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }
MARKET="$(python3 -I -c "import json; print(json.load(open('deployments.json'))['testnet']['perps']['contract'])")"
GUARD="$(field price_guard deployments.json)"
EXPECTED="$(field veil_perps.wasm expected-hashes.json)"

BUILT="$(sha256 "$(scripts/build.sh veil-perps 2>/dev/null)")"
ONCHAIN="$(stellar contract info hash --contract-id "$MARKET" --network "$NET" 2>/dev/null)"
READS="$(stellar contract invoke --network "$NET" --source "$IDENTITY" --id "$MARKET" --send=no -- market 2>/dev/null \
  | python3 -I -c "import json,sys; print(json.load(sys.stdin)['guard'])")"

printf '%-30s %s\n' \
  "Built here from source" "$BUILT" \
  "Recorded in expected-hashes" "$EXPECTED" \
  "Run by the market on testnet" "$ONCHAIN" \
  "Guard the market reads" "$READS" \
  "Guard in deployments.json" "$GUARD"
echo

ok=1
[ "$BUILT" = "$EXPECTED" ] || { echo "MISMATCH: this build is not the recorded one."; ok=0; }
[ "$ONCHAIN" = "$BUILT" ] || { echo "MISMATCH: the market on testnet does not run this source."; ok=0; }
[ "$READS" = "$GUARD" ] || { echo "MISMATCH: the market is priced by another contract."; ok=0; }

echo "SEP-55 build attestation:"
if stellar contract info build --contract-id "$MARKET" --network "$NET" 2>&1 | sed 's/^/  /'; then
  echo
else
  echo
  echo "MISSING: the CLI found no GitHub attestation for this wasm. CI makes one"
  echo "when the build lands on main (.github/workflows/contracts-defi.yml)."
  ok=0
fi

if [ "$ok" = 1 ]; then
  echo "All match: the perps market ($MARKET) on testnet runs this source, is priced by the guard, and GitHub attests the build."
else
  exit 1
fi
