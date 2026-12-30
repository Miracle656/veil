# ADR 0010: Price guard, a SEP-40 feed that answers only when oracles agree

Status: accepted. On mainnet since 19 December 2026 (version 0.4.0), and on testnet.
Date: 2026-12-16

## Decision

Veil runs its own price feed, `contracts-defi/price-guard`. It speaks SEP-40, so any contract that reads a SEP-40 oracle can read the guard instead. For each asset it reads two or three independent oracles live, and answers only when they agree:

| Fresh readings | Answer |
|---|---|
| 3 or more | The median, if more than half of them are within the asset's tolerance of it |
| 2 | The mean, if the two are within the tolerance of each other |
| 0 or 1 | None |

A reading counts as fresh only if all of these hold:
- the price is above zero;
- it is no older than that source's own age limit;
- it is dated no more than 60 seconds in the future.

On testnet the sources are:

| Asset | Reflector (5-minute ticks) | RedStone SEP-40 | Chainlink Data Feeds | Tolerance |
|---|---|---|---|---|
| XLM | 900 s | 25 h | 25 h | 150 bps |
| USDC | 900 s | 25 h | 25 h | 50 bps |
| EURC | 900 s | none on testnet | 25 h | 50 bps |

RedStone and Chainlink publish when the price moves 0.5 % or after about a day, so a healthy reading can be most of a day old. A single age limit for every source would either let Reflector go stale or throw away healthy Chainlink rounds, so each source has its own.

On mainnet the sources are Reflector's CEX and DEX feed, RedStone's SEP-40 adapter and its BTC and ETH feeds, and Chainlink's Data Feeds proxy, with the same age limits and tolerances (`contracts-defi/scripts/mainnet-feeds.json`). RedStone prices EURC on mainnet, so there every asset has three sources. Mainnet pays rent for at least 120 days up front, so the constructor's 90-day extension does nothing there; the owner extends the guard and its wasm before those days run out.

## Why

Every lending or trading app needs a price it can trust. A single oracle is one point of failure: if it stalls, gets a unit wrong or is manipulated, the app acts on a bad price. Other contracts on Stellar mainnet combine oracles too, each with an admin or an owner who can change it (read on 30 December 2026; before that this record said there were none): Alula's `CBZDQPVYDAQ25YBHC6NI4BWGMUAUODSAD57XCCSX4R6UUW7XL7FR7VWW`, Templar's `CBTCHY4LFA5K3SDCOSUCZWO6VNKL4M7WRVXSRCXGVJGEZTX4D3DGGI4X` and XOXNO's `CBGUF2G2Q7HCVCWYISDXBHPVBGMYNXA7PG2VET66YBZX6IKOOV27NSMV`. The guard reads three providers, needs two of them to agree, speaks SEP-40, and has no admin. Veil's own perps markets are priced by it.

## Rules that must hold

- **No single-source answer.** With fewer than two fresh readings the guard answers `None`. It does not fall back to whatever one source says.
- **A failing source cannot fail the caller.** Every source is called with `try_`. A source that traps, returns an error, has no data or answers in an unexpected shape counts as missing. RedStone's own feeds are asked for the price and its time as two plain values, because a pair of another length would trap the guard instead. An archived source is the exception: the network restores it before the guard runs, at the caller's cost, or refuses a transaction simulated before it lapsed. So the feeds a guard reads are worth keeping alive before a demo.
- **Fixed sources.** The sources, age limits and tolerances are set in the constructor. There is no admin and no upgrade. To change them, deploy a new guard and point consumers at it.
- **One scale.** Every price is put on 14 decimals before comparing. SEP-40 sources are rescaled by their own `decimals()`, read on every call because RedStone's owner can change it. Chainlink is asked for its full 18 decimals and rescaled the same way; versions before 0.4.0 asked it for 14 directly.
- **SEP-40 returns `None`, never an error,** for an unknown asset or a period it has no record of.

## What it does not do

- **No history.** The guard reads live. `price(asset, t)` answers only for the current period, `prices(asset, n)` returns at most one record, and `timestamp` is the start of the current 300-second period. The guard enforces each source's age limit itself, so a consumer does not need to know each provider's heartbeat.
- **No Pyth.** Pyth on Stellar is pull-only: a backend with an API key fetches a signed update for each transaction. Its Rust crate also needs soroban-sdk 26, so it cannot share a contract with soroban-sdk 30. It can be added later as an optional source.
- **No protection beyond its sources.** If two of three providers are wrong together, the guard is wrong too. Consumers should still apply their own limits, such as a cap on how far a price may move between reads.

## `inspect`

Besides SEP-40, `inspect(asset)` returns what each source said and what the guard decided. It never fails. Each source shows as one of:
- `Fresh`, counted;
- `Outlier`, fresh but too far from the agreed price;
- `Stale`, too old or dated in the future;
- `Missing`.

The decision is one of `Accepted`, `TooFewFreshFeeds`, `FeedsDisagree` or `UnknownAsset`. This is how the demo shows the guard working, and how anyone can check a price before trusting it.

## Audit status

Veil's own contract, not audited. It holds no funds and has no admin.

## Built

- The contract and 36 tests: agreement, one wild feed outvoted, no agreement refused, stale and future readings, a trapping source, a Chainlink error, Chainlink read at its full 18 decimals whatever its minimum precision, with the extra digits dropped as the proxy drops them, a zero price, a source changing its decimals, RedStone's own feeds (read, outvoted, missing, stale, zero or too large, a new unit of time, new decimals, a new shape), and every constructor check.
- Deployed on testnet as `CDZZ23UU32XXYBBHALJFZ2DVNLMDJ4XFNMTNROXNYTOYYR75KO7NIGC5`, in transaction `0da56ddec3a238cbb8ddd544e7c8db5492120cdd7a876f93d32619bfaa31427f`.
- Read live on 16 December 2026 at 13:55 UTC:
  - XLM: 0.11481253, the median of three fresh readings.
  - USDC: 0.99987391, the median of three.
  - EURC: 1.07039645, the mean of two.

- Named in the Stellar Registry on testnet as `unverified/veil-price-guard` (wasm 0.1.0) on 16 December 2026. `contracts-defi/scripts/verify.sh` rebuilds the wasm and checks it against `expected-hashes.json`, the deployed guard and the Registry.

- A CI job, `.github/workflows/contracts-defi.yml`, added on 17 December 2026. On every change to `contracts-defi/` it runs the tests, rebuilds the wasm with rustc 1.100.1 and stellar-cli 30.0.1, and fails if the wasm's SHA-256 is not the one in `expected-hashes.json`.

- A SEP-55 build, deployed again on 17 December 2026 as `CB4TJLB5S2HZPTCNKKMEKW2IXFIWHMBY6EHR7HD2AJHDUT7QZGE54PYD` in transaction `ba4b0068bf2a0a8cbf02aabc7cba9a32b3929e7acb86a9e5b1badb5e426aac92`. Same source and sources; the wasm now names this repository (`source_repo`) and `useveilapp.xyz` (`home_domain`) in its metadata, and hashes to `4531e4b9fce0c33dd318a5e55b75d40cced2d2154e3e5b6d75a04dc35b83cc43`. On `main`, CI attests that wasm with GitHub's build provenance, so `stellar contract info build` leads from the deployed contract to the run that built it. The Registry's `veil-price-guard` is version 0.2.0 and points to this guard; the first guard still runs. The wallet reads this one.

- Version 0.3.0, deployed on 18 December 2026 as `CANIGO3GGLPI2M4QKTLII65ZDZUM2VNQY2XXANZBRFGNHVCGXL2U5C55` in transaction `206088fbae018db84d8a7585d67192ea2491bc099abb35d0d057d512a3af4ddf`, from the wasm `0ccd56cce4bf7aa98da61e82ad0e32b5866bc62cd95e04ad9be6d9aa07a6db49` (uploaded in `4e0dfc2ecf262e85e2facb10284c3a5d10c8c7e199a62f3e107460736dc3b20c`). It adds BTC and ETH, each read from Reflector, from RedStone's own feed contract for the asset (`Source::RedStone`, read as two plain values) and from Chainlink, which must agree within 1%. On deployment `inspect` accepted all five assets: BTC at 44,654.31 and ETH at 1,434.88, each the median of three fresh readings. The Registry's `veil-price-guard` 0.3.0 was published in `8ceec1d2f42bc159ecaff27243ef82c20721b66b68fdf68d1afb229616708257`, and the name moved to this guard in `524610310c1dbf48cfc744006b779aa6fae2ad6ebeaf60c51ec4ca13851680d3`. The 17 December guard still prices the XLM market, which reads it for good.

- On 18 December 2026, the RedStone contracts, code and price records that the XLM, BTC and ETH reads touch, and that would have been archived within two months, were extended to ledger 7305773 or later. RedStone's shared feed code would otherwise have been archived around 26 December.

- Prepared for mainnet on 19 December 2026. `scripts/check-sources.mjs` reads every source the way the guard does and applies the guard's rules (its own tests in `check-sources.test.mjs`); on testnet it gave the deployed guard's answers to the digit, and on mainnet it found all five assets Accepted, the widest gap 0.23 %. `deploy.sh` and `verify.sh` take the network, `deploy.sh` refuses unless every asset is Accepted from the live sources, and `registry.sh` publishes the wasm and names the guard. A rehearsal on testnet deployed `CBULU4TM4AU7EAVB7Y37TQNH25RZNW2VCURKUZ3NBGUMWFWM2PYSS4YM` with the same script, in transaction `4e833ffeb30366133f2353bf483d376abddcf9411784001a006af73e3245a942`.

- Version 0.4.0, deployed on 19 December 2026 as `CAPZZTJ7X76JX4MOBT64UROAM4G4T5MASW33EBOWUP4OMYR7AL4PGR4M` in transaction `f95950fc070dc4d3b1b0065b2073e5ccecc4556661969cb1eb10c028ecabcab1`, from the wasm `9a06ebebee72b0277c3937597a205bea199f3840dcda61149991a48ac4cebe5d` (uploaded in `ffeafb5ff1880be5c7766d7fa92fd1fcdd8ce9903c22f38551a4e3909d4a919c`), with `deploy.sh`. It asks Chainlink's proxy for its full 18 decimals and rescales them itself. Version 0.3.0 asked for 14, which the proxy serves only while it is not below the feed's minimum precision. Chainlink can raise that minimum (8 for all five feeds on mainnet on 19 December) but never above 18, and its documentation tells consumers to ask for 18. The prices are the same, because the proxy truncates to the precision asked for. On mainnet each feed's round read at 14 was its round read at 18 with four digits dropped. On testnet, 0.4.0 and 0.3.0 gave identical `inspect` results for all five assets. Two new tests (36 in all) cover it. In one, Chainlink stops serving below 18; it fails with 0.3.0's request. The other checks the dropped digits. The Registry's `veil-price-guard` 0.4.0 was published in `7fa99ca26488e7259170ab6f4d36c6e0f3532e1d2f425d7938d8239395d6183a`, and the name moved to this guard in `9d130ed8e4540a2bd6767b4c4b7462cb4c066858703b7625f465d2a7669c2bcf`. Guard 0.3.0 still prices the BTC and ETH markets, which read it for good. 0.4.0 is the version for mainnet.

- On mainnet on 19 December 2026: version 0.4.0, `CAL4YMA6R5H5BJDJEKESMOW3TYNH2AJRCEV3OHUBYOCW2YQ26YGJIOBJ`, deployed by the owner with `deploy.sh` in transaction `dad56af3c575cfa48f906a6881721c9ca29b9122f454d46d009580e78e4ea395` (wasm uploaded in `48b4c8a7f246c0b4477ddb0b59b756213126fe6521b1fd6c4771a7cd23381122`). Just before, `check-sources.mjs` found all five assets Accepted from three fresh readings each, and `inspect` on the new guard agreed. It is named `veil-price-guard` in the mainnet Registry `CDGXRABY27IUZ5Q5TCA3ALKMJL3QQYUHSD2K5M3APXPSJLCDPVZBZ6OJ`: 0.4.0 was published in `18439cd111e7681495a1338df2b3f9128357ac96d35f9753cca446fc1bf177e6` and the name registered in `82fad170f2a13795bd23d3932a64249e858c7a3a29f5cbc9411c027c4d97a6c8`. `verify.sh mainnet` ended in "All match". The four transactions cost 23.2 XLM, most of it rent: the contract and its wasm live until about ledger 68,154,501, around 18 April 2027.

## Not built

- A screen of its own for guarded prices. The perps screen shows the guard's readings for XLM, BTC and ETH.
- Pyth as a fourth source.
