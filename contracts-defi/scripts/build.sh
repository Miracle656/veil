#!/usr/bin/env bash
# Builds the price guard the one way it is deployed, rebuilt and attested, and
# prints the wasm's path. deploy.sh, verify.sh and CI all build through here.
#
#   scripts/build.sh          (from contracts-defi/)
#
# The wasm carries SEP-55 metadata: `source_repo` names this repository, so
# anyone holding the deployed wasm can find the GitHub attestation of the CI
# run that built it, and `home_domain` names the domain whose stellar.toml
# describes Veil. With the tools in expected-hashes.json, the build gives the
# same SHA-256 on any machine.
set -euo pipefail
cd "$(dirname "$0")/.."

stellar contract build --locked --package veil-price-guard \
  --meta source_repo=github:Miracle656/veil \
  --meta home_domain=useveilapp.xyz >&2

echo target/wasm32v1-none/release/veil_price_guard.wasm
