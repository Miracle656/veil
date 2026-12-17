# ADR 0011: Perps priced by the price guard

Status: accepted, on testnet. Nothing here is on mainnet.
Date: 2026-12-17

## Decision

Veil runs a small perpetual futures market, `contracts-defi/perps`. A trader puts up USDC and takes a leveraged long or short position on an asset's US dollar price. The position has no expiry. Every open, close and liquidation is priced by Veil's price guard ([ADR 0010](0010-price-guard.md)), the median of Reflector, RedStone and Chainlink.

One contract is one market. On testnet the market is XLM/USD, with Circle's testnet USDC as collateral.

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
- **What is new is where it sits and what prices it:**
  - It opens in one tap from a passkey wallet, with no seed phrase and no XLM to buy first.
  - Its price comes from three independent oracles that must agree. A single stale, broken or manipulated feed cannot move a trade.
- **Peer to pool over an order book or a virtual AMM.** Peer to pool needs no matching engine and no market makers, and settles at the guard's price. GMX v1 and Gains Network work this way, so the risks are known: the pool is the counterparty, and oracle latency (below).

## What it does not do

- **Prices can be minutes old.** The guard accepts a Reflector reading up to 15 minutes old, and a RedStone or Chainlink round up to 25 hours old. This is fine on testnet. A real market would also need fresher prices, delayed execution, or a cap on price moves between reads: otherwise a trader who sees the market move before the oracles do can open against a stale price and take money from the pool.
- **No liquidity provider shares.** Veil funds the pool; nobody else earns from it yet.
- **No funding between longs and shorts.** The holding fee goes to the pool instead.
- **No partial close and no added collateral.** One position, opened and closed whole.
- **1 USDC is taken as 1 US dollar.** The guard prices USDC too, but the market does not use that.

## Audit status

Veil's own contract, not audited. On testnet it holds test USDC only.
