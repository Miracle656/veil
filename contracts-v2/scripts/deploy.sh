#!/usr/bin/env bash
# Deploys the four v2 contracts and prints their ids.
#
#   scripts/deploy.sh testnet <identity>
#   CONFIRM_MAINNET=yes scripts/deploy.sh mainnet <identity>
#
# <identity> is a Stellar CLI identity (`stellar keys ls`), never a secret key
# on the command line. Nothing here is upgradeable by an operator: the two
# verifiers have no owner, the factory has no admin, and a wallet can only be
# upgraded by its own two keys. So a deployment is permanent. Run on testnet
# first and compare the Wasm hashes below with CI before touching mainnet.
set -euo pipefail

NETWORK="${1:?usage: deploy.sh <testnet|mainnet> <identity>}"
IDENTITY="${2:?usage: deploy.sh <testnet|mainnet> <identity>}"
cd "$(dirname "$0")/.."

case "$NETWORK" in
  testnet) ;;
  mainnet)
    if [ "${CONFIRM_MAINNET:-}" != "yes" ]; then
      echo "Refusing to deploy to mainnet without CONFIRM_MAINNET=yes." >&2
      exit 1
    fi ;;
  *) echo "Unknown network: $NETWORK" >&2; exit 1 ;;
esac

stellar contract build >/dev/null
cargo test -p veil-v2-tests --quiet

OUT=target/wasm32v1-none/release
say() { printf '%-22s %s\n' "$1" "$2"; }
common=(--source-account "$IDENTITY" --network "$NETWORK")

for name in veil_account_v2 veil_factory_v2 veil_webauthn_verifier veil_mldsa_verifier; do
  say "$name sha256" "$(shasum -a 256 "$OUT/$name.wasm" | cut -d' ' -f1)"
done

ACCOUNT_HASH="$(stellar contract upload --wasm "$OUT/veil_account_v2.wasm" "${common[@]}")"
say "account wasm hash" "$ACCOUNT_HASH"

WEBAUTHN="$(stellar contract deploy --wasm "$OUT/veil_webauthn_verifier.wasm" "${common[@]}")"
say "webauthn verifier" "$WEBAUTHN"

MLDSA="$(stellar contract deploy --wasm "$OUT/veil_mldsa_verifier.wasm" "${common[@]}")"
say "ml-dsa verifier" "$MLDSA"

FACTORY="$(stellar contract deploy --wasm "$OUT/veil_factory_v2.wasm" "${common[@]}" -- --account_wasm_hash "$ACCOUNT_HASH")"
say "factory" "$FACTORY"

cat <<JSON

Add to contracts/deployments.json under "$NETWORK":
  "v2": {
    "account_wasm_hash": "$ACCOUNT_HASH",
    "webauthn_verifier": "$WEBAUTHN",
    "mldsa_verifier": "$MLDSA",
    "factory": "$FACTORY"
  }
JSON
