# contracts-defi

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

`CDZZ23UU32XXYBBHALJFZ2DVNLMDJ4XFNMTNROXNYTOYYR75KO7NIGC5`
([deployments.json](deployments.json), sources in
[scripts/testnet-feeds.json](scripts/testnet-feeds.json)).

| Asset | Key | Sources | Tolerance |
|---|---|---|---|
| XLM | `{"Stellar":"CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"}` | Reflector, RedStone, Chainlink | 1.5 % |
| USDC | `{"Stellar":"CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA"}` | Reflector, RedStone, Chainlink | 0.5 % |
| EURC | `{"Stellar":"CCUUDM434BMZMYWYDITHFXHDMIVTGGD6T2I5UKNX5BSLXLW7HVR4MCGZ"}` | Reflector, Chainlink | 0.5 % |

Read a price, and the working behind it (simulation only, no fee):

```
stellar contract invoke --network testnet --source <any identity> \
  --id CDZZ23UU32XXYBBHALJFZ2DVNLMDJ4XFNMTNROXNYTOYYR75KO7NIGC5 \
  -- inspect --asset '{"Stellar":"CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"}'
```

`inspect` lists each source as `Fresh`, `Outlier`, `Stale` or `Missing`, and
the decision as `Accepted`, `TooFewFreshFeeds`, `FeedsDisagree` or
`UnknownAsset`. `lastprice` gives the SEP-40 answer alone.

### Build, test, deploy

```
cargo test                                  # 25 tests
stellar contract build                      # target/wasm32v1-none/release/veil_price_guard.wasm
scripts/deploy.sh <testnet identity>        # deploys with scripts/testnet-feeds.json
```

`Cargo.lock` is committed here (the repository ignores it elsewhere), so the
build uses the same dependencies every time.
