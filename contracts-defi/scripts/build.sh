#!/usr/bin/env bash
# The one build of a DeFi contract, used by deploy.sh, deploy-perps.sh,
# verify.sh and CI. It adds the SEP-55 metadata that names this repository,
# so anyone holding the deployed wasm can find GitHub's attestation of it.
#
#   scripts/build.sh                    the price guard
#   scripts/build.sh veil-perps         the perps market
#
# Prints the wasm's path on stdout; the build's own output goes to stderr.
set -euo pipefail
cd "$(dirname "$0")/.."
PACKAGE="${1:-veil-price-guard}"
case "$PACKAGE" in
  veil-price-guard|veil-perps) ;;
  *) echo "unknown package: $PACKAGE" >&2; exit 2 ;;
esac
stellar contract build --locked --package "$PACKAGE" \
  --meta source_repo=github:Miracle656/veil \
  --meta home_domain=useveilapp.xyz >&2
echo "target/wasm32v1-none/release/${PACKAGE//-/_}.wasm"
