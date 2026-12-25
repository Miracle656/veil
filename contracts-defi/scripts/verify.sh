#!/usr/bin/env bash
# Checks that the price guard deployed on a network is built from this source,
# and that the Stellar Registry's name for it points at it. Reads only: no
# transaction, no fee and no identity.
#
#   scripts/verify.sh [testnet|mainnet]                (from contracts-defi/)
#   scripts/verify.sh <reader> [testnet|mainnet]
#
# The network is testnet unless mainnet is named. <reader> is optional: a CLI
# identity or any G-address to simulate the Registry reads from. By default it
# is the all-zeros account, which a simulation accepts without funds or keys.
#
# It compares the wasm's SHA-256 four ways:
#   1. built here, from this checkout, with scripts/build.sh;
#   2. recorded in expected-hashes.json;
#   3. run by the deployed guard, read from the ledger;
#   4. published in that network's Registry under the guard's name, whose
#      registered address must also be the deployed guard.
# Then it checks the build's SEP-55 attestation: the wasm names this
# repository in its metadata, and GitHub holds an attestation that a workflow
# run in it built exactly this wasm (`stellar contract info build`).
#
# The guard is the one deployments.json records for the network. Before it is
# recorded there, VEIL_GUARD=<contract id> checks another.
#
# The same hash needs the same tools: the versions in expected-hashes.json,
# which the wasm also records (`stellar contract info meta`).
set -euo pipefail

case "${1:-}" in
  testnet | mainnet) NETWORK="$1" READ_AS="${2:-}" ;;
  *) READ_AS="${1:-}" NETWORK="${2:-testnet}" ;;
esac
cd "$(dirname "$0")/.."
# shellcheck source=scripts/network.sh
source scripts/network.sh "$NETWORK"
READ_AS="${READ_AS:-$READER}"

field() { sed -n "s/.*\"$1\": \"\\([^\"]*\\)\".*/\\1/p" "$2" | head -1; }
WANT_RUSTC="$(field rustc expected-hashes.json)"
WANT_CLI="$(field stellar_cli expected-hashes.json)"
EXPECTED="$(field veil_price_guard.wasm expected-hashes.json)"
RECORDED="$(python3 -I -c 'import json, sys
print(json.load(open("deployments.json")).get(sys.argv[1], {}).get("price_guard", ""))' "$NETWORK")"
GUARD="${VEIL_GUARD:-$RECORDED}"
if [ -z "$GUARD" ]; then
  echo "deployments.json records no price guard on $NETWORK yet." >&2
  echo "Set VEIL_GUARD=<contract id> to check one before it is recorded." >&2
  exit 1
fi

if ! command -v rustc >/dev/null; then
  echo "verify.sh rebuilds the guard from source: put rustc $WANT_RUSTC, with the" >&2
  echo "wasm32v1-none target, on the PATH first." >&2
  exit 1
fi
HAVE_RUSTC="$(rustc --version | cut -d' ' -f2)"
HAVE_CLI="$(stellar --version | head -1 | cut -d' ' -f2)"
if [ "$HAVE_RUSTC" != "$WANT_RUSTC" ] || [ "$HAVE_CLI" != "$WANT_CLI" ]; then
  echo "Note: this machine has rustc $HAVE_RUSTC and stellar-cli $HAVE_CLI."
  echo "The deployed wasm was built with rustc $WANT_RUSTC and stellar-cli $WANT_CLI;"
  echo "with other versions the build below will not match."
  echo
fi

read_registry() {
  stellar contract invoke --id "$REGISTRY" --source "$READ_AS" "${NET_ARGS[@]}" --send=no \
    -- "$@" 2>/dev/null | tr -d '"' || true
}

BUILT="$(sha256 "$(scripts/build.sh 2>/dev/null)")"
ONCHAIN="$(stellar contract info hash --contract-id "$GUARD" "${NET_ARGS[@]}" 2>/dev/null || true)"
REGISTERED="$(read_registry fetch_hash --wasm_name "$GUARD_NAME")"
NAMED="$(read_registry fetch_contract_id --contract_name "$GUARD_NAME")"

printf '%-30s %s\n' \
  "Built here from source" "$BUILT" \
  "Recorded in expected-hashes" "$EXPECTED" \
  "Run by the guard on $NETWORK" "$ONCHAIN" \
  "Published in the Registry" "$REGISTERED" \
  "Registry name $GUARD_NAME" "$NAMED"
echo

ok=1
[ "$BUILT" = "$EXPECTED" ] || { echo "MISMATCH: this build is not the recorded one."; ok=0; }
[ "$ONCHAIN" = "$BUILT" ] || { echo "MISMATCH: the guard on $NETWORK does not run this source."; ok=0; }
[ "$REGISTERED" = "$ONCHAIN" ] || { echo "MISMATCH: the Registry's hash is not the wasm the guard runs."; ok=0; }
[ "$NAMED" = "$GUARD" ] || { echo "MISMATCH: the Registry's name points to another contract, or to none."; ok=0; }

# SEP-55: the CLI reads `source_repo` from the wasm on the ledger, fetches
# GitHub's attestation for its hash, and checks that it names this wasm and
# this repository. It prints the workflow run and commit that built it.
echo "SEP-55 build attestation:"
if stellar contract info build --contract-id "$GUARD" "${NET_ARGS[@]}" 2>&1 | sed 's/^/  /'; then
  echo
else
  echo
  echo "MISSING: the CLI found no GitHub attestation for this wasm. CI makes one"
  echo "when the build lands on main (.github/workflows/contracts-defi.yml)."
  ok=0
fi

if [ "$ok" = 1 ]; then
  echo "All match: $GUARD_NAME ($GUARD) on $NETWORK runs this source, and GitHub attests the build."
else
  exit 1
fi
