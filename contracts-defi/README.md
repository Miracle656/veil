# contracts-defi

[![Stellar Registry: unverified/veil-price-guard](https://img.shields.io/badge/Stellar%20Registry-unverified%2Fveil--price--guard-1f6feb)](https://testnet.rgstry.xyz/contracts/unverified)
[![Build: check it yourself](https://img.shields.io/badge/testnet%20build-check%20it%20yourself-2ea44f)](#prove-it)
[![DeFi contracts CI](https://github.com/Miracle656/veil/actions/workflows/contracts-defi.yml/badge.svg)](https://github.com/Miracle656/veil/actions/workflows/contracts-defi.yml)

Veil's DeFi contracts, built for the Full Orbit hackathon on soroban-sdk 30
(Protocol 30). They are kept apart from `contracts-v2`, which pins soroban-sdk
28 for OpenZeppelin's smart-account crates.

Not audited. Testnet only.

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

`CB4TJLB5S2HZPTCNKKMEKW2IXFIWHMBY6EHR7HD2AJHDUT7QZGE54PYD`
([deployments.json](deployments.json), sources in
[scripts/testnet-feeds.json](scripts/testnet-feeds.json)), deployed on
17 December 2026 from the build that CI attests ([Prove it](#prove-it)).

The first guard, `CDZZ23UU32XXYBBHALJFZ2DVNLMDJ4XFNMTNROXNYTOYYR75KO7NIGC5`
(16 December), has the same source and sources, built without the SEP-55
metadata. It still answers.

| Asset | Key | Sources | Tolerance |
|---|---|---|---|
| XLM | `{"Stellar":"CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"}` | Reflector, RedStone, Chainlink | 1.5 % |
| USDC | `{"Stellar":"CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA"}` | Reflector, RedStone, Chainlink | 0.5 % |
| EURC | `{"Stellar":"CCUUDM434BMZMYWYDITHFXHDMIVTGGD6T2I5UKNX5BSLXLW7HVR4MCGZ"}` | Reflector, Chainlink | 0.5 % |

Read a price, and the working behind it (simulation only, no fee):

```
stellar contract invoke --network testnet --source <any identity> \
  --id CB4TJLB5S2HZPTCNKKMEKW2IXFIWHMBY6EHR7HD2AJHDUT7QZGE54PYD \
  -- inspect --asset '{"Stellar":"CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"}'
```

`inspect` lists each source as `Fresh`, `Outlier`, `Stale` or `Missing`, and
the decision as `Accepted`, `TooFewFreshFeeds`, `FeedsDisagree` or
`UnknownAsset`. `lastprice` gives the SEP-40 answer alone.

### Prove it

The guard is named in the Stellar Registry on testnet, and anyone can check
that what runs on chain is this source:

```
scripts/verify.sh <testnet identity>
```

It rebuilds the wasm from this checkout with `scripts/build.sh` and compares
its SHA-256 with:
- `expected-hashes.json`;
- the wasm the deployed guard runs, read from the ledger;
- the hash the testnet Registry holds for `veil-price-guard`.

It also checks that the Registry's name points to the deployed guard, and
that GitHub holds a SEP-55 build attestation for the wasm it runs. On
17 December 2026 the four hashes matched: `4531e4b9…cc43`.

**SEP-55.** The wasm names this repository in its metadata
(`source_repo=github:Miracle656/veil`, with `home_domain=useveilapp.xyz`).
When a change to `contracts-defi/` lands on `main`, CI rebuilds the wasm,
checks its hash and attests it with GitHub's `attest-build-provenance`. So
the deployed contract leads to the run and the commit that built it:

```
stellar contract info build --network testnet \
  --contract-id CB4TJLB5S2HZPTCNKKMEKW2IXFIWHMBY6EHR7HD2AJHDUT7QZGE54PYD
```

That command shows the run; it does not check the source. `verify.sh` does
that part, by rebuilding.

The same hash needs the same tools: rustc 1.100.1 and stellar-cli 30.0.1,
listed in `expected-hashes.json` and recorded in the wasm itself
(`stellar contract info meta`). The wasm holds no paths from the machine
that built it.

| | Testnet |
|---|---|
| Registry (unverified channel) | `CDBL7MNO7UI5OAAIC67UIWKQ4P3S6RVQSFCQXUHUW6TOFCXSYRPNHY4S` |
| Name | `veil-price-guard`, wasm version 0.2.0 |
| Published 0.2.0 (17 Dec) | `6ce687421263f130f25e057d6aa2d5a4521a3022fc0fa4ee521a77be474f6b86` |
| Name moved to the new guard (17 Dec) | `7ca31f35897329b4b982c4af711d3133238e4b0efdbbe48b00940a266a1ddc91` |
| Published 0.1.0 (16 Dec) | `9241d6d83d945d2d26544be4320a2dff8315f5c7338ab7120832da9add4b9097` |
| Registered (16 Dec) | `ec5c0486e7a275ee3a1856712ce799aafa1e0a92e8649f65a6e2dab1c107b87a` |

Version 0.1.0 keeps the first build's hash, `3b448f7d…f430`.

A name in the `unverified` channel is self-service. Root names go through
the Registry's governance, so this one carries the prefix.

### Build, test, deploy

```
cargo test                                  # 25 tests
scripts/build.sh                            # prints target/wasm32v1-none/release/veil_price_guard.wasm
scripts/deploy.sh <testnet identity>        # deploys with scripts/testnet-feeds.json
```

`deploy.sh` deploys only a build whose hash is the one in
`expected-hashes.json`.

`Cargo.lock` is committed here (the repository ignores it elsewhere), so the
build uses the same dependencies every time.

CI does this on every change to `contracts-defi/`
([workflow](../.github/workflows/contracts-defi.yml)). It runs the tests,
builds the wasm with rustc 1.100.1 and stellar-cli 30.0.1, and fails if the
wasm's SHA-256 is not the one in `expected-hashes.json`. So a change to the
contract has to update that file in the same pull request. On `main`, it then
attests the wasm (SEP-55).
