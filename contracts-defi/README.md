# contracts-defi

[![Stellar Registry: unverified/veil-price-guard](https://img.shields.io/badge/Stellar%20Registry-unverified%2Fveil--price--guard-1f6feb)](https://testnet.rgstry.xyz/contracts/unverified)
[![Build: check it yourself](https://img.shields.io/badge/testnet%20build-check%20it%20yourself-2ea44f)](#prove-it)
[![DeFi contracts CI](https://github.com/Miracle656/veil/actions/workflows/contracts-defi.yml/badge.svg)](https://github.com/Miracle656/veil/actions/workflows/contracts-defi.yml)

Veil's DeFi contracts, built for the Full Orbit hackathon on soroban-sdk 30
(Protocol 30). They are kept apart from `contracts-v2`, which pins soroban-sdk
28 for OpenZeppelin's smart-account crates.

Not audited. The price guard runs on mainnet ([On mainnet](#on-mainnet)) and
on testnet; the perps markets are on testnet only.

## Price guard

`price-guard` is a SEP-40 price feed that answers only when independent
oracles agree. For each asset it reads Reflector, RedStone and Chainlink live,
puts them on one scale (14 decimals) and:

- with three or more fresh readings, answers with the median, if more than
  half of them are within the asset's tolerance of it;
- with two, answers with the mean, if they are within the tolerance of each
  other;
- with fewer, answers `None`.

Each source has its own age limit, because Reflector ticks every 5 minutes
while RedStone and Chainlink can be most of a day old and still healthy. A
source that fails, traps or has no data counts as missing; it cannot fail the
caller. The sources are fixed at deployment: no admin, no upgrade. The design
is in [ADR 0010](../docs/adr/0010-price-guard.md).

### On testnet

Version 0.4.0, `CAPZZTJ7X76JX4MOBT64UROAM4G4T5MASW33EBOWUP4OMYR7AL4PGR4M`
([deployments.json](deployments.json), sources in
[scripts/testnet-feeds.json](scripts/testnet-feeds.json)), deployed on
19 December 2026 from the build that CI attests ([Prove it](#prove-it)). For
BTC and ETH it reads RedStone's own contract for the asset
(`Source::RedStone`). It asks Chainlink for its full 18 decimals, as Chainlink's
documentation says to, and rescales them itself. Version 0.3.0,
`CANIGO3GGLPI2M4QKTLII65ZDZUM2VNQY2XXANZBRFGNHVCGXL2U5C55`, asked for 14, which works only while
Chainlink serves a feed that low; it still prices the BTC and ETH markets.

The 17 December guard, `CB4TJLB5S2HZPTCNKKMEKW2IXFIWHMBY6EHR7HD2AJHDUT7QZGE54PYD` (version 0.2.0),
reads XLM, USDC and EURC only. It still answers, and the XLM perps market
reads it for good. The first guard, `CDZZ23UU32XXYBBHALJFZ2DVNLMDJ4XFNMTNROXNYTOYYR75KO7NIGC5`
(16 December), is that one built without the SEP-55 metadata. It still answers.

| Asset | Key | Sources | Tolerance |
|---|---|---|---|
| XLM | `{"Stellar":"CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"}` | Reflector, RedStone, Chainlink | 1.5 % |
| USDC | `{"Stellar":"CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA"}` | Reflector, RedStone, Chainlink | 0.5 % |
| EURC | `{"Stellar":"CCUUDM434BMZMYWYDITHFXHDMIVTGGD6T2I5UKNX5BSLXLW7HVR4MCGZ"}` | Reflector, Chainlink | 0.5 % |
| BTC | `{"Other":"BTC"}` | Reflector, RedStone's BTC feed, Chainlink | 1 % |
| ETH | `{"Other":"ETH"}` | Reflector, RedStone's ETH feed, Chainlink | 1 % |

Read a price, and the working behind it (simulation only, no fee):

```
stellar contract invoke --network testnet --source <any identity> \
  --id CAPZZTJ7X76JX4MOBT64UROAM4G4T5MASW33EBOWUP4OMYR7AL4PGR4M \
  -- inspect --asset '{"Stellar":"CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"}'
```

`inspect` lists each source as `Fresh`, `Outlier`, `Stale` or `Missing`, and
the decision as `Accepted`, `TooFewFreshFeeds`, `FeedsDisagree` or
`UnknownAsset`. `lastprice` gives the SEP-40 answer alone.

### On mainnet

Version 0.4.0, `CAL4YMA6R5H5BJDJEKESMOW3TYNH2AJRCEV3OHUBYOCW2YQ26YGJIOBJ`
([deployments.json](deployments.json)), deployed on 19 December 2026 by the
owner, from the build that CI attests ([Prove it](#prove-it)). It is named
`veil-price-guard` in the mainnet Stellar Registry. Nothing in Veil reads it
yet. Read a price, with no account and nothing sent:

```
stellar contract invoke --rpc-url https://mainnet.sorobanrpc.com \
  --network-passphrase "Public Global Stellar Network ; September 2015" \
  --source GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF --send=no \
  --id CAL4YMA6R5H5BJDJEKESMOW3TYNH2AJRCEV3OHUBYOCW2YQ26YGJIOBJ \
  -- inspect --asset '{"Other":"BTC"}'
```

The mainnet sources are in
[scripts/mainnet-feeds.json](scripts/mainnet-feeds.json): the same three
oracles on their mainnet contracts, with the same age limits and tolerances as
on testnet. On mainnet RedStone also prices EURC, so every asset has three
sources.

| Asset | Key | Sources | Tolerance |
|---|---|---|---|
| XLM | `{"Stellar":"CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA"}` | Reflector, RedStone, Chainlink | 1.5 % |
| USDC | `{"Stellar":"CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75"}` | Reflector, RedStone, Chainlink | 0.5 % |
| EURC | `{"Stellar":"CDTKPWPLOURQA2SGTKTUQOWRCBZEORB4BWBOMJ3D3ZTQQSGE5F6JBQLV"}` | Reflector, RedStone, Chainlink | 0.5 % |
| BTC | `{"Other":"BTC"}` | Reflector, RedStone's BTC feed, Chainlink | 1 % |
| ETH | `{"Other":"ETH"}` | Reflector, RedStone's ETH feed, Chainlink | 1 % |

Reflector is its CEX and DEX feed (`CAFJZQ…DLN`), RedStone its SEP-40 adapter
(`CBMGLK…YRF`) and its BTC and ETH feeds, and Chainlink its Data Feeds proxy
(`CDQBHE…ZLZ`), asked for the same data ids as on testnet. The keys are the
Stellar asset contracts of XLM and of Circle's USDC and EURC.

The sources are fixed for good at deployment, so read them first, the way the
guard will. This only reads and needs no key. It uses the web wallet's Stellar
SDK, so run `npm install` in `frontend/wallet` once:

```
node scripts/check-sources.mjs mainnet
```

Just before the deployment, on 19 December 2026 at 15:57 UTC, it found all
five assets Accepted, each from three fresh readings. The widest gap was
0.38 %, on BTC (limit 1 %).

The deployment took these steps with the owner's key, where `<identity>` is
their Stellar CLI identity. A later version takes the same ones:

```
scripts/registry.sh <identity> mainnet publish          # claims the name veil-price-guard for this wasm
scripts/deploy.sh <identity> mainnet                    # checks the build, the balance and every source, then deploys
scripts/registry.sh <identity> mainnet name <guard id>  # points the name at the new guard
VEIL_GUARD=<guard id> scripts/verify.sh mainnet         # until deployments.json records it
```

`VEIL_DRY_RUN=1` in front of either script runs its checks and simulates,
sending nothing. On 19 December 2026 both dry runs passed on mainnet with
version 0.4.0, and `deploy.sh` deployed testnet's 0.4.0 guard, which answered
exactly as 0.3.0 for all five assets.

When mainnet is busy, a transaction can time out unsent. On 19 December the
first `name` did, at the CLI's default bid of 100 stroops. Check that it did
not land (the account's sequence number has not moved), then run the step
again with `STELLAR_INCLUSION_FEE=1000` in front.

The four transactions cost 23.2 XLM, and `deploy.sh` wants 30 in the account
first. Most of it is rent: the wasm and the contract are each paid for
2,073,600 ledgers (120 days), mainnet's minimum, so both live until about
ledger 68,154,501, around 18 April 2027. Extend both by the end of March 2027.
One extension can reach at most 3,110,400 ledgers (180 days):

```
NET=(--rpc-url https://mainnet.sorobanrpc.com --network-passphrase "Public Global Stellar Network ; September 2015")
stellar contract extend "${NET[@]}" --source <identity> --durability persistent --ledgers-to-extend 3000000 --id CAL4YMA6R5H5BJDJEKESMOW3TYNH2AJRCEV3OHUBYOCW2YQ26YGJIOBJ
stellar contract extend "${NET[@]}" --source <identity> --durability persistent --ledgers-to-extend 3000000 \
  --wasm-hash 9a06ebebee72b0277c3937597a205bea199f3840dcda61149991a48ac4cebe5d
```

### Prove it

The guard is named in the Stellar Registry on testnet, and anyone can check
that what runs on chain is this source:

```
scripts/verify.sh            # testnet
scripts/verify.sh mainnet    # the guard on mainnet
```

It needs no identity: it simulates its reads from the all-zeros account.

It rebuilds the wasm from this checkout with `scripts/build.sh` and compares
its SHA-256 with:
- `expected-hashes.json`;
- the wasm the deployed guard runs, read from the ledger;
- the hash that network's Registry holds for `veil-price-guard`.

It also checks that the Registry's name points to the deployed guard, and
that GitHub holds a SEP-55 build attestation for the wasm it runs. On
17 December 2026 the four hashes matched for version 0.2.0, `4531e4b9…cc43`,
on 18 December for version 0.3.0, `0ccd56cc…db49`, and on 19 December for
version 0.4.0, `9a06ebeb…be5d`, on testnet and then on mainnet.

**SEP-55.** The wasm names this repository in its metadata
(`source_repo=github:Miracle656/veil`, with `home_domain=useveilapp.xyz`).
When a change to `contracts-defi/` lands on `main`, CI rebuilds the wasm,
checks its hash and attests it with GitHub's `attest-build-provenance`. So
the deployed contract leads to the run and the commit that built it:

```
stellar contract info build --network testnet \
  --contract-id CAPZZTJ7X76JX4MOBT64UROAM4G4T5MASW33EBOWUP4OMYR7AL4PGR4M
```

That command shows the run; it does not check the source. `verify.sh` does
that part, by rebuilding.

The same hash needs the same tools: rustc 1.100.1 and stellar-cli 30.0.1,
listed in `expected-hashes.json` and recorded in the wasm itself
(`stellar contract info meta`). The wasm holds no paths from the machine
that built it.

| | Mainnet |
|---|---|
| Registry (unverified channel) | `CDGXRABY27IUZ5Q5TCA3ALKMJL3QQYUHSD2K5M3APXPSJLCDPVZBZ6OJ` |
| Name | `veil-price-guard`, wasm version 0.4.0 |
| Published 0.4.0 (19 Dec) | `18439cd111e7681495a1338df2b3f9128357ac96d35f9753cca446fc1bf177e6` |
| Name registered (19 Dec) | `82fad170f2a13795bd23d3932a64249e858c7a3a29f5cbc9411c027c4d97a6c8` |

| | Testnet |
|---|---|
| Registry (unverified channel) | `CDBL7MNO7UI5OAAIC67UIWKQ4P3S6RVQSFCQXUHUW6TOFCXSYRPNHY4S` |
| Name | `veil-price-guard`, wasm version 0.4.0 |
| Published 0.4.0 (19 Dec) | `7fa99ca26488e7259170ab6f4d36c6e0f3532e1d2f425d7938d8239395d6183a` |
| Name moved to guard 0.4.0 (19 Dec) | `9d130ed8e4540a2bd6767b4c4b7462cb4c066858703b7625f465d2a7669c2bcf` |
| Published 0.3.0 (18 Dec) | `8ceec1d2f42bc159ecaff27243ef82c20721b66b68fdf68d1afb229616708257` |
| Name moved to guard 0.3.0 (18 Dec) | `524610310c1dbf48cfc744006b779aa6fae2ad6ebeaf60c51ec4ca13851680d3` |
| Published 0.2.0 (17 Dec) | `6ce687421263f130f25e057d6aa2d5a4521a3022fc0fa4ee521a77be474f6b86` |
| Name moved to guard 0.2.0 (17 Dec) | `7ca31f35897329b4b982c4af711d3133238e4b0efdbbe48b00940a266a1ddc91` |
| Published 0.1.0 (16 Dec) | `9241d6d83d945d2d26544be4320a2dff8315f5c7338ab7120832da9add4b9097` |
| Registered (16 Dec) | `ec5c0486e7a275ee3a1856712ce799aafa1e0a92e8649f65a6e2dab1c107b87a` |

Version 0.1.0 keeps the first build's hash, `3b448f7d…f430`.

A name in the `unverified` channel is self-service. Root names go through
the Registry's governance, so this one carries the prefix.

### Build, test, deploy

```
cargo test -p veil-price-guard              # 38 tests
node --test scripts/check-sources.test.mjs  # the source check keeps the guard's rules
scripts/build.sh                            # prints target/wasm32v1-none/release/veil_price_guard.wasm
node scripts/check-sources.mjs testnet      # what the guard would answer now from the live sources
scripts/deploy.sh <identity> testnet        # deploys with scripts/testnet-feeds.json
```

Two of the 38 tests replay a saved mainnet ledger offline: the guard in this
checkout reads the real oracles and must answer as the deployed one does. After
a mainnet deployment, change `DEPLOYED` in `price-guard/src/test/mainnet.rs` and
run `cargo test -p veil-price-guard refresh_fixture -- --ignored`.

`deploy.sh` deploys only a build whose hash is the one in
`expected-hashes.json`, and only when every asset is Accepted from the live
sources. The network settings for all three scripts are in
[scripts/network.sh](scripts/network.sh).

`Cargo.lock` is committed here (the repository ignores it elsewhere), so the
build uses the same dependencies every time.

CI does this on every change to `contracts-defi/`
([workflow](../.github/workflows/contracts-defi.yml)), for both contracts. It
runs the tests, builds each wasm with rustc 1.100.1 and stellar-cli 30.0.1,
and fails if a wasm's SHA-256 is not the one in `expected-hashes.json`. So a
change to a contract has to update that file in the same pull request. On
`main`, it then attests both wasms (SEP-55).

## Perps market

`perps` is a perpetual futures market: a trader goes long or short on an
asset's price in US dollars, with leverage, against a pool, and closes
whenever they like. One market per contract. On testnet there are three, XLM,
BTC and ETH, each with Circle's testnet USDC as collateral.

Every open, close and liquidation is priced by the price guard above. When the
guard has no agreed price, nothing opens, closes or is liquidated, and
positions wait. The market has no admin and no upgrade: the guard, the asset,
the collateral and the settings are fixed at deployment. Anyone can add to
the pool with `fund`; nobody can take it out, except winning traders. The
design, the arithmetic and what it does not do are in
[ADR 0011](../docs/adr/0011-perps.md).

| Setting (testnet) | Value |
|---|---|
| Leverage | 1x to 10x |
| Trading fee | 0.10 % of the size, to open and again to close |
| Holding fee | 0.03 % of the size a day, by the second |
| Liquidation | when what a position is worth falls to 1 % of its size on XLM, 2 % on BTC, 3 % on ETH |
| Liquidator's reward | 0.20 % of the size, at most what is left |
| Least collateral | 0.1 USDC, after the opening fee |
| Positions per trader | 10 |

Fees and losses go to the pool, and wins are paid from it. A win is capped at
the position's size, and the pool always keeps the open positions' total size
in reserve, so it can always pay.

### On testnet

| Market | Contract | Priced by | Deployed |
|---|---|---|---|
| XLM | `CCDQA4JPAD7GCNVDOGJS3MCCYMFYI5YY64MKHUJEWZBK7DEC3BF25U26` | guard 0.2.0, `CB4TJLB5S2HZPTCNKKMEKW2IXFIWHMBY6EHR7HD2AJHDUT7QZGE54PYD` | 17 December 2026 |
| BTC | `CB4HQA33YHLCW57ELDOY6X2UJ7OXOYEVKUQLAA7BRYGIESWRF57SZYHC` | guard 0.3.0, `CANIGO3GGLPI2M4QKTLII65ZDZUM2VNQY2XXANZBRFGNHVCGXL2U5C55` | 18 December 2026 |
| ETH | `CASV6TODLODPBEQQ2HUSG272YJ2M7GFXHQMWATRKQIDOBOZQXNLIC2HR` | guard 0.3.0, `CANIGO3GGLPI2M4QKTLII65ZDZUM2VNQY2XXANZBRFGNHVCGXL2U5C55` | 18 December 2026 |

The records are in [deployments.json](deployments.json), the settings in
[scripts/testnet-perps.json](scripts/testnet-perps.json). Each pool was funded
with 300 test USDC.

Read a market (simulation only, no fee), here BTC:

```
stellar contract invoke --network testnet --source <any identity> \
  --id CB4HQA33YHLCW57ELDOY6X2UJ7OXOYEVKUQLAA7BRYGIESWRF57SZYHC -- market
```

It gives the pool, what it holds back for open positions, the settings, and
the guard's price of the market's asset (14 decimals), or `null` when the
guard has none.
`quotes --owner <address>` values a trader's open positions at that price.

The web wallet trades all three markets at `/perps` (`frontend/wallet/app/perps`).
Before it reads or trades a market, it checks that the contract's guard and asset
are the ones its list gives (`frontend/wallet/lib/perps.ts`, `readMarket`).

### Prove it

```
scripts/verify-perps.sh <testnet identity>
```

It rebuilds the market's wasm and compares its SHA-256 with
`expected-hashes.json` and with the wasm each recorded market runs, checks
that each market reads the guard recorded for it in `deployments.json` with
the settings in `scripts/testnet-perps.json`, prints each pool, and checks
GitHub's SEP-55 attestation. It fails when a market with settings has no
record. The markets are not in the Registry.

### Build, test, deploy

```
cargo test -p veil-perps                    # 30 tests
scripts/build.sh veil-perps                 # prints target/wasm32v1-none/release/veil_perps.wasm
scripts/deploy-perps.sh <testnet identity> <XLM|BTC|ETH>  # deploys that market from scripts/testnet-perps.json
```

`deploy-perps.sh` also deploys only the recorded build. The new market's pool
is empty: fund it with `fund`, as the script says.

One of the 30 tests is a random walk: 300 steps of four traders opening,
closing and being liquidated while the price moves. After every step it
checks the books: the market's USDC equals the pool plus the traders'
collateral, the pool covers what it holds back, and what it holds back equals
the open positions' total size.
