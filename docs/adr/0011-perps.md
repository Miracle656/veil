# ADR 0011: Perps priced by the price guard

Status: accepted, on testnet. Nothing here is on mainnet.
Date: 2026-12-17

## Decision

Veil runs a small perpetual futures market, `contracts-defi/perps`. A trader puts up USDC and takes a leveraged long or short position on an asset's US dollar price. The position has no expiry. Every open, close and liquidation is priced by Veil's price guard ([ADR 0010](0010-price-guard.md)), the median of Reflector, RedStone and Chainlink.

One contract is one market. On testnet there are three: XLM/USD since 17 December 2026, and BTC/USD and ETH/USD since 18 December, all with Circle's testnet USDC as collateral. They run the same wasm. Only the guard, the asset and the maintenance margin differ: a position can be liquidated when its value falls to 1% of its size on XLM, 2% on BTC and 3% on ETH.

The trader's counterparty is a pool that the contract holds (peer to pool):
- **What the pool receives:** traders' losses and fees.
- **What it pays out:** traders' profits.

Veil funds the pool with `fund`. Anyone can add to it; nobody can take money out of it, except a trader closing a winning position.

| Setting (fixed at deployment) | Testnet value |
|---|---|
| Leverage | 1x to 10x, whole numbers |
| Trading fee | 0.10 % of the size, to open and again to close |
| Holding fee | 0.03 % of the size a day, charged by the second |
| Maintenance margin | 1 % of the size |
| Liquidation reward | 0.20 % of the size, paid from what is left |
| Smallest collateral | 0.1 USDC after the opening fee |
| Open positions per trader | 10 |

All fees go to the pool.

## The arithmetic

The size is the collateral times the leverage, in US dollars. The opening fee comes out of the collateral. At price `P`, a position opened at `E`:
- **Profit or loss:** `size × (P − E) / E` for a long, `size × (E − P) / E` for a short.
- **The most it can win is its size.** A long's profit is capped there; a short's never goes above it.
- **Equity:** collateral + profit or loss − the holding fee so far − the closing fee.
- **Closing** pays the equity, or nothing if it is below zero.
- **Liquidation:** once the equity is at or below the maintenance margin, anyone may liquidate the position. The liquidator gets the reward, capped at what is left. The rest goes to the pool.

Every rounding goes against the trader, by at most one unit (0.0000001 USDC). Fees round up; profit and loss round down.

## Rules that must hold

- **No price, no trade.** When the guard has no answer, `open`, `close` and `liquidate` all fail with `PriceUnavailable`. That happens when fewer than two sources are fresh or they disagree. Positions wait, untouched, until the guard answers again. There is no fallback to one oracle, and no admin price.
- **The pool can always pay.** Opening a position sets aside its size in the pool, which is the most it can win. A position opens only if the pool's unreserved money covers that. So the money held always covers every open position's best case.
- **The books balance.** The USDC the contract holds always equals the pool plus the traders' collateral. The tests check this after every step.
- **Only the owner closes.** `open` and `close` need the owner's authorization. `liquidate` needs the liquidator's, so the reward goes to whoever asked for it.
- **No admin, no upgrade.** The guard, asset, collateral token and settings are fixed in the constructor. To change one, deploy a new market.

## Why

- **Perps already exist on Stellar.** Zenex runs an XLM/USD market on mainnet, priced by Chainlink Data Streams. Polaris, Hermes and Noether are testnet or hackathon projects. So this is not a market Stellar lacks.
- **What ours adds is the price.** It comes from the price guard, which reads three independent oracles and answers only when at least two of them agree. A single stale, broken or manipulated feed cannot move a trade. It trades from a passkey wallet, as Zenex's app does too: no seed phrase, and one passkey confirmation per trade.
- **Peer to pool over an order book or a virtual AMM.** Peer to pool needs no matching engine and no market makers, and settles at the guard's price. GMX v1 and Gains Network work this way, so the risks are known: the pool is the counterparty, and oracle latency (below).

## What it does not do

- **Prices can be minutes old.** The guard accepts a Reflector reading up to 15 minutes old, and a RedStone or Chainlink round up to 25 hours old. This is fine on testnet. A real market would also need fresher prices, delayed execution, or a cap on price moves between reads: otherwise a trader who sees the market move before the oracles do can open against a stale price and take money from the pool.
- **No price limit on open and close.** A trade takes the price the guard gives when it runs. The trader cannot name the worst price they accept.
- **No liquidity provider shares.** Veil funds the pool; nobody else earns from it yet.
- **No funding between longs and shorts.** The holding fee goes to the pool instead.
- **No partial close and no added collateral.** One position, opened and closed whole.
- **1 USDC is taken as 1 US dollar.** The guard prices USDC too, but the market does not use that.

## Built

On 17 December 2026, on testnet:

- **The market**, `CCDQA4JPAD7GCNVDOGJS3MCCYMFYI5YY64MKHUJEWZBK7DEC3BF25U26`, deployed in `9db95bd5e633b5557fdae3fdfecbbff53283ba58079e6023b170e94aa4342c4d` from the wasm `fe3b13ebe5002a530cecbdd06e220c9405feccd1ea1fb24613915c90a937ce0a`, the hash in `contracts-defi/expected-hashes.json`. It is priced by the guard `CB4TJLB5S2HZPTCNKKMEKW2IXFIWHMBY6EHR7HD2AJHDUT7QZGE54PYD`, with the settings in `contracts-defi/scripts/testnet-perps.json`, which are the ones above.
- **The pool**, funded with 300 test USDC in `3aa0eff33aa920ba50d81579726a05b838b4169c6f2147ac71e1fcb1a3e75999`. The USDC was bought on the testnet exchange with test XLM.
- **From the terminal:** a 5x long of 5 USDC, opened in `0ab84889365209f434bc8cedb3e25b57acd1f24bfb8823457bd508c92379e96a` and closed for 4.9499986 USDC in `af6bf0192c74ac78f5f14644e5f49b8daf6dbe3fc2a4d601f5b6f0e27bd41713`. Simulated refusals gave the expected errors: too little collateral 4, a pool too small 5, and, from the USDC contract inside `open`, too little USDC 10 and no USDC trustline 13.
- **From the web wallet:** `/perps` (`frontend/wallet/app/perps`, with `lib/perps.ts`). A new passkey wallet, in a browser with the wallet's CSP enforced, bought 10 test USDC in `c1417cf62f9790d5909830d17bf0744a7d575f5d79cbfb9121f076f6748a2758`. It opened a 5x long of 2 USDC in `37b17fddc93f8a41b116329fafc1b50c5056b88ec593b532374a75ba8ab75e6d` and closed it for 1.98 USDC in `77c852caf589604a38d79fec95cb02a09865a11d4307855d248c2fafc1de6c38`. Then it opened a 10x short of 1 USDC in `116f2f65a485af2898f92270e7d5155ee07767fcb73b401d6ed7c6a400d4148f` and closed it for 0.98 USDC in `60f2e370ff57ae7108856a0e07bb1eedcdeb233c526d4ddc66931472dafe6848`.
- **What a trade costs in network fees:** about 0.34 XLM to open, of which 0.339 is rent for storing the position, and about 0.002 to close. The trader's spending account pays them.
- **One position is left open.** Position 3 is a 5x long of 2 USDC from a test run that stopped halfway. Its wallet's keys went with that browser, so nobody can close it. It holds back 10 USDC of the pool until XLM falls to $0.0972 or its holding fee wears its collateral down, and then anyone can liquidate it.

On 18 December 2026, on testnet:

- **The BTC and ETH markets**, `CB4HQA33YHLCW57ELDOY6X2UJ7OXOYEVKUQLAA7BRYGIESWRF57SZYHC` and `CASV6TODLODPBEQQ2HUSG272YJ2M7GFXHQMWATRKQIDOBOZQXNLIC2HR`, deployed in `cdbc19e3cef66d65b445aad8404d50fb4a3a153d0129695e6824b81a012d85b5` and `f0bd2695c690b01ecfa2dd75c4e860b05461ab88cf7f97d9b62a9d160735384d` from the same wasm. Both are priced by guard 0.3.0, `CANIGO3GGLPI2M4QKTLII65ZDZUM2VNQY2XXANZBRFGNHVCGXL2U5C55`, with the assets `{"Other":"BTC"}` and `{"Other":"ETH"}` and the settings in `contracts-defi/scripts/testnet-perps.json`. `scripts/verify-perps.sh` found all three markets as recorded before any money went in.
- **Their pools**, funded with 300 test USDC each in `0609931cc83c09becbe7617810555f94ff4e8856ba598e30d352cea7c2a62ea2` and `2d090d6576eaa51025ec66924298d396cf609685e95f14059e7c57787c1d6d1f`. The 600 USDC were bought on the testnet exchange with test XLM in `bb6a2b44652dd35737ec7dac2f2df1b1bad5654455fcaab7b309f852ba2ecacf`.
- **From the terminal:** on BTC, a 5x long of 5 USDC, opened in `ff1616b7fce01bbeea8ead45a0ebdf8d97674698635461a4a55c54d5c65b11a6` and closed for 4.9499995 USDC in `a6d7918bcb74b5f0ffa888e2019252adebc46f6eff21f87163a8f51b4f878c6f`; on ETH, a 5x short of 5 USDC, opened in `4c62e751f9bee712aedcbf638e201ea4d9d0d99241ca43a1b0baea68f2a71dae` and closed for 4.9499995 USDC in `9b2894fb3d07a0fd461a245ae159023da4b2e3a843ada36590f07d76a7739161`.

On 30 December 2026, on testnet:

- **4,000 more test USDC in each pool,** so that positions visitors leave open do not fill it: XLM in `45c41da27dcb3173fc3803604b4620448fb862e44409e3958fbd94da05b93672`, BTC in `55507fe7bb81d20bf23a59621d1e5d9118da6eb7626f4d3382c3068540f85ea7` and ETH in `841471307334da341514ad462890cd3d41dbb06989735e4f72a3fec1a850b8a5`. The 12,000 USDC were bought on the testnet exchange with test XLM in `935680e2ad2c87549b56fd04bcdceef1ac12af72698064bc4d5ee818bd866ce9`.

## Audit status

Veil's own contract, not audited. On testnet it holds test USDC only.
