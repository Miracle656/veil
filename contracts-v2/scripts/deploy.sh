#!/usr/bin/env bash
# Deploys the six v2 contracts and prints their ids.
#
#   scripts/deploy.sh testnet <identity>
#   CONFIRM_MAINNET=yes scripts/deploy.sh mainnet <identity>
#
# VEIL_CLI_NETWORK=<name> uses another Stellar CLI network entry for the same
# network (for example a local forwarder to the public RPC).
#
# <identity> is a Stellar CLI identity (`stellar keys ls`), never a secret key
# on the command line. Nothing here is upgradeable by an operator: the three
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
common=(--source-account "$IDENTITY" --network "${VEIL_CLI_NETWORK:-$NETWORK}")

for name in veil_account_v2 veil_factory_v2 veil_webauthn_verifier veil_ed25519_verifier veil_mldsa_verifier veil_spending_limit_policy; do
  say "$name sha256" "$(shasum -a 256 "$OUT/$name.wasm" | cut -d' ' -f1)"
done

ACCOUNT_HASH="$(stellar contract upload --wasm "$OUT/veil_account_v2.wasm" "${common[@]}")"
say "account wasm hash" "$ACCOUNT_HASH"

WEBAUTHN="$(stellar contract deploy --wasm "$OUT/veil_webauthn_verifier.wasm" "${common[@]}")"
say "webauthn verifier" "$WEBAUTHN"

ED25519="$(stellar contract deploy --wasm "$OUT/veil_ed25519_verifier.wasm" "${common[@]}")"
say "ed25519 verifier" "$ED25519"

MLDSA="$(stellar contract deploy --wasm "$OUT/veil_mldsa_verifier.wasm" "${common[@]}")"
say "ml-dsa verifier" "$MLDSA"

POLICY="$(stellar contract deploy --wasm "$OUT/veil_spending_limit_policy.wasm" "${common[@]}")"
say "spending-limit policy" "$POLICY"

ALLOWLIST="$(stellar contract deploy --wasm "$OUT/veil_recipient_allowlist_policy.wasm" "${common[@]}")"
say "recipient allowlist policy" "$ALLOWLIST"

FACTORY="$(stellar contract deploy --wasm "$OUT/veil_factory_v2.wasm" "${common[@]}" -- --account_wasm_hash "$ACCOUNT_HASH")"
say "factory" "$FACTORY"

cat <<JSON

Record in contracts-v2/deployments.json under "$NETWORK":
  {
    "account_wasm_hash": "$ACCOUNT_HASH",
    "webauthn_verifier": "$WEBAUTHN",
    "ed25519_verifier": "$ED25519",
    "mldsa_verifier": "$MLDSA",
    "spending_limit_policy": "$POLICY",
    "recipient_allowlist_policy": "$ALLOWLIST",
    "factory": "$FACTORY"
  }
JSON
