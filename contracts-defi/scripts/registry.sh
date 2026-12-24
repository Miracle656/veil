#!/usr/bin/env bash
# Names the price guard in the Stellar Registry's self-service `unverified`
# channel: first its wasm, then its contract, as on testnet.
#
#   scripts/registry.sh <identity> <testnet|mainnet> publish          (from contracts-defi/)
#   scripts/registry.sh <identity> <testnet|mainnet> name <guard id>
#
# publish  publishes the recorded wasm hash (expected-hashes.json) as
#          veil-price-guard, at the version that hash has on testnet in
#          deployments.json. <identity> becomes its author, the only account
#          that can publish later versions. Names go to whoever comes first,
#          and a hash can be published only once per registry, so on a new
#          network do this first, even before deploying. The wasm need not be
#          on chain yet.
# name     points the contract name veil-price-guard at the deployed guard,
#          registering it with <identity> as its owner the first time.
#
# <identity> is a Stellar CLI identity, never a secret key. VEIL_DRY_RUN=1
# simulates the call and sends nothing; <identity> can then be any existing
# G-address. The RPC settings are in scripts/network.sh.
set -euo pipefail

USAGE="usage: registry.sh <identity> <testnet|mainnet> publish | name <guard id>"
IDENTITY="${1:?$USAGE}"
NETWORK="${2:?$USAGE}"
ACTION="${3:?$USAGE}"
cd "$(dirname "$0")/.."
# shellcheck source=scripts/network.sh
source scripts/network.sh "$NETWORK"

ADDRESS="$(stellar keys address "$IDENTITY")" # a G-address comes back as itself
SEND=()
[ "${VEIL_DRY_RUN:-}" = 1 ] && SEND=(--send=no)

registry() { stellar contract invoke --id "$REGISTRY" --source "$IDENTITY" "${NET_ARGS[@]}" ${SEND[@]+"${SEND[@]}"} -- "$@"; }
peek() {
  stellar contract invoke --id "$REGISTRY" --source "$READER" "${NET_ARGS[@]}" --send=no \
    -- "$@" 2>/dev/null | tr -d '"' || true
}

case "$ACTION" in
  publish)
    HASH="$(sed -n 's/.*"veil_price_guard.wasm": "\([0-9a-f]*\)".*/\1/p' expected-hashes.json)"
    VERSION="$(python3 -I -c 'import json, sys
t = json.load(open("deployments.json"))["testnet"]
print(t["registry_version"] if t["price_guard_wasm_sha256"] == sys.argv[1] else "")' "$HASH")"
    if [ -z "$VERSION" ]; then
      echo "deployments.json gives no testnet version for $HASH: record it first." >&2
      exit 1
    fi
    CURRENT="$(peek fetch_hash --wasm_name "$GUARD_NAME")"
    if [ "$CURRENT" = "$HASH" ]; then
      echo "Already published: $GUARD_NAME is $HASH on $NETWORK."
      exit 0
    fi
    echo "Publishing $GUARD_NAME $VERSION ($HASH) on $NETWORK, with $ADDRESS as its author."
    registry publish_hash --wasm_name "$GUARD_NAME" --author "$ADDRESS" --wasm_hash "$HASH" --version "$VERSION"
    ;;
  name)
    GUARD="${4:?$USAGE}"
    CURRENT="$(peek fetch_contract_id --contract_name "$GUARD_NAME")"
    if [ "$CURRENT" = "$GUARD" ]; then
      echo "Already named: $GUARD_NAME is $GUARD on $NETWORK."
      exit 0
    fi
    if [ -z "$CURRENT" ]; then
      echo "Registering $GUARD_NAME as $GUARD on $NETWORK, owned by $ADDRESS."
      registry register_contract --contract_name "$GUARD_NAME" --contract_address "$GUARD" --owner "$ADDRESS"
    else
      echo "Moving $GUARD_NAME from $CURRENT to $GUARD on $NETWORK."
      registry update_contract_address --contract_name "$GUARD_NAME" --new_address "$GUARD"
    fi
    ;;
  *)
    echo "$USAGE" >&2
    exit 1
    ;;
esac
[ "${VEIL_DRY_RUN:-}" = 1 ] && echo "Dry run: simulated only, nothing was sent."
exit 0
