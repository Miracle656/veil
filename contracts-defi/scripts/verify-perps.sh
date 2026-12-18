#!/usr/bin/env bash
# Checks that every perps market in deployments.json is built from this source,
# set up as scripts/testnet-perps.json says, and priced by the guard recorded
# for it. Reads only: no transaction and no fee.
#
#   scripts/verify-perps.sh <identity>          (from contracts-defi/)
#
# <identity> is any Stellar CLI identity (`stellar keys ls`) whose account
# exists on testnet. It only signs simulations of the markets' `market` read.
#
# It compares the wasm's SHA-256 three ways: built here with scripts/build.sh,
# recorded in expected-hashes.json, and run by each deployed market. Then, for
# each market, it checks the asset, the collateral, the settings and the guard
# it was deployed with, and that this guard runs a wasm deployments.json
# records. Last is the build's SEP-55 attestation (`stellar contract info
# build`).
set -euo pipefail

IDENTITY="${1:?usage: verify-perps.sh <identity>}"
NET=testnet
cd "$(dirname "$0")/.."

field() { sed -n "s/.*\"$1\": \"\\([^\"]*\\)\".*/\\1/p" "$2" | head -1; }
sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }
chain_hash() { stellar contract info hash --contract-id "$1" --network "$NET" 2>/dev/null; }
EXPECTED="$(field veil_perps.wasm expected-hashes.json)"
BUILT="$(sha256 "$(scripts/build.sh veil-perps 2>/dev/null)")"

printf '%-30s %s\n' "Built here from source" "$BUILT" "Recorded in expected-hashes" "$EXPECTED"
echo
ok=1
[ "$BUILT" = "$EXPECTED" ] || { echo "MISMATCH: this build is not the recorded one."; ok=0; }

# One line per market: its name, its contract, its guard, and that guard's
# recorded wasm hash.
MARKETS="$(python3 -I - <<'EOF'
import json
testnet = json.load(open('deployments.json'))['testnet']
guards = {g['price_guard']: g['price_guard_wasm_sha256'] for g in [testnet, *testnet['previous']]}
for name, market in testnet['perps']['markets'].items():
    print(name, market['contract'], market['guard'], guards.get(market['guard'], 'unrecorded'))
EOF
)"

# Every market with settings must be recorded, and every record must have
# settings, or "every perps market" below would not be true.
python3 -I - <<'EOF' || ok=0
import json, sys
recorded = set(json.load(open('deployments.json'))['testnet']['perps']['markets'])
planned = set(json.load(open('scripts/testnet-perps.json')))
for name in sorted(planned - recorded):
    print(f"MISSING: the {name} market has settings in scripts/testnet-perps.json but no record in deployments.json.")
for name in sorted(recorded - planned):
    print(f"MISSING: the {name} market is recorded in deployments.json but has no settings in scripts/testnet-perps.json.")
sys.exit(0 if planned == recorded else 1)
EOF

while read -r NAME MARKET GUARD GUARD_HASH; do
  ONCHAIN="$(chain_hash "$MARKET" || echo 'not on the ledger')"
  GUARD_ONCHAIN="$(chain_hash "$GUARD" || echo 'not on the ledger')"
  printf '%-30s %s\n' \
    "$NAME market" "$MARKET" \
    "  runs" "$ONCHAIN" \
    "  priced by" "$GUARD" \
    "  which runs" "$GUARD_ONCHAIN"
  [ "$ONCHAIN" = "$BUILT" ] || { echo "MISMATCH: the $NAME market does not run this source."; ok=0; }
  [ "$GUARD_ONCHAIN" = "$GUARD_HASH" ] || { echo "MISMATCH: the $NAME market's guard does not run the wasm recorded for it."; ok=0; }
  # </dev/null: the CLI would otherwise read the rest of the list.
  stellar contract invoke --network "$NET" --source "$IDENTITY" --id "$MARKET" --send=no -- market 2>/dev/null </dev/null \
    | python3 -I -c '
import json, sys
name, guard = sys.argv[1:]
want = {**json.load(open("scripts/testnet-perps.json"))[name], "guard": guard}
# The settings name the USDC contract "collateral"; the contract calls it "token".
want["token"] = want.pop("collateral")
have = json.load(sys.stdin)
wrong = [key for key in want if have[key] != want[key]]
for key in wrong:
    print(f"MISMATCH: the {name} market has {key} {json.dumps(have[key])}, not {json.dumps(want[key])}.")
pool = int(have.get("pool", 0)) / 10**7
print(f"  pool {pool:,.2f} USDC" + (" (empty: fund it before anyone trades)" if pool == 0 else ""))
print("  set up as recorded" if not wrong else "")
sys.exit(1 if wrong else 0)' "$NAME" "$GUARD" || ok=0
  echo
done <<< "$MARKETS"

# Every market runs the same wasm, so one attestation covers them all.
MARKET="$(echo "$MARKETS" | head -1 | cut -d' ' -f2)"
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
  echo "All match: every perps market on testnet runs this source, is set up and priced as recorded, and GitHub attests the build."
else
  exit 1
fi
