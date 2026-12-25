# Decision: Restaking on Stellar — bToken Non-Transferability, LP Collateral, and the Blend Backstop

**Issue:** [#1296](https://github.com/Miracle656/veil/issues/1296) — *Decide what restaking can mean on Stellar, given bTokens do not transfer*  
**Status:** Decided, with a hold: the mechanism is chosen, but it is **not shippable today** (see §5)  
**Decision:** If Veil offers restaking, the mechanism is **the Blend Backstop**. bToken looping and LP-token collateral are rejected.  
**Date:** 2026-11-29 (mainnet reads at ledgers 65731440–65731443)

---

## 0. What this document is, and what it is not

Read this first, because #1297 is gated on it.

- **What was checked:** read-only calls against the deployed Blend contracts on Stellar **mainnet**, over Soroban RPC (`https://rpc.lightsail.network`). Contract state was read with `getContractData` / `getContractWasmByHash`, and view functions (`get_config`, `pool_data`, `reward_zone`, ...) were run with `simulateTransaction`, which executes them against current ledger state without submitting anything. Every number below gives the ledger it was read at. The script that made the reads is `scripts/restaking-mainnet-read.mjs`. Anyone can rerun it, and its full output from 2026-11-29 is in Appendix A.
- **What was not done:** no value was moved. Nothing was signed or submitted, so **there are no transaction hashes**. #1296 asked for a spike that moves value end to end. That has not been done (§8 explains why, and makes it a precondition for #1297).
- **No testnet.** An earlier draft of this document described a "testnet spike". There was no testnet run, and no network call at all. Blend publishes a testnet deployment (`blend-capital/blend-utils`, `testnet.contracts.json`), but Veil does not use it and the testnet is reset periodically. Everything here is mainnet, read-only.

### Where each id comes from

| Id | What it is | Source |
|---|---|---|
| `CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD` | Blend v2 "Fixed" pool | blend-utils `mainnet.contracts.json` key `FixedV2` ([d5bfbaf](https://github.com/blend-capital/blend-utils/blob/d5bfbaf4fec4df66b35ff52b98b3b2db38a83c9d/mainnet.contracts.json)). On chain: pool instance storage `Name` = `"Fixed"`, `pool_factory.is_pool` = `true` @65731442 |
| `a41fc53d6753b6c04eb15b021c55052366a4c8e0e21bc72700f461264ec1350e` | WASM hash of the Fixed pool | Read from the pool's contract instance entry on chain in the Appendix A run (latest ledger 65731440) |
| `CAQQR5SWBXKIGZKPBZDH3KM5GQ5GUTPKB7JAFCINLZBC5WXPJKRG3IM7` | Blend v2 backstop | Pool instance storage `Backstop`. Also blend-utils key `backstopV2`, and `emitter.get_backstop()` @65731442 |
| `CCVTVW2CVA7JLH4ROQGP3CU4T3EXVCK66AZGSM4MUQPXAI4QHCZPOATS` | Fixed pool oracle | `pool.get_config().oracle` @65731441 |
| `bstop_rate: 2000000` (20%) | Fixed pool backstop take rate | `pool.get_config()` @65731441 (SCALAR_7, so 2000000 = 20%) |
| `CDSYOAVXFY7SM5S64IZPPPYB4GVGGLMQVFREPSQQEZVIWXX5R23G4QSU` | Blend v2 pool factory | Backstop instance storage `PoolFact` in the Appendix A run (latest ledger 65731440). Also blend-utils key `poolFactoryV2` |
| `CAS3FL6TLZKDGGSISDBWGGPXT3NRR4DYTZD7YOD3HMYO6LTJUVGRVEAM` | Backstop token (Comet 80:20 BLND:USDC LP) | Backstop instance storage `BToken` in the Appendix A run (latest ledger 65731440). Also blend-utils key `comet`. `get_tokens` / `get_normalized_weight` @65731442 return BLND at 80% and USDC at 20% |
| `CCOQM6S7ICIUWA225O5PSJWUBEMXGFSSW2PQFO6FP4DQEKMS5DASRGRR` | BLND emitter | Backstop instance storage `Emitter` in the Appendix A run (latest ledger 65731440). Also blend-utils key `emitter` |
| `CCCCIQSDILITHMM7PBSLVDT5MISSY7R26MNZXCX4H7J5JQ5FPIYOGYFS` | Blend v2 "YieldBlox" pool | blend-utils key `YieldBloxV2`. On chain: `Name` = `"YieldBlox"`, `is_pool` = `true` @65731443 |
| XLM / USDC / EURC and other reserve ids | Pool reserves | `pool.get_reserve_list()` @65731442–65731443. Symbols are from each token contract's `symbol()` |

Contract behaviour quoted from source refers to [`blend-capital/blend-contracts-v2`](https://github.com/blend-capital/blend-contracts-v2) at commit `0bf9b74d22affa230554c0422d29936011c61e75`.

---

## 1. Executive Summary & The Core Dilemma

The familiar DeFi "restaking" or yield-looping model from Ethereum relies on fungible, transferable receipt tokens:
1. Deposit base asset (e.g. USDC, ETH) into a money market or staking pool (Aave, Compound, Lido).
2. Receive an ERC-20 receipt token (`aUSDC`, `cUSDC`, `stETH`).
3. Freely transfer, pledge, escrow, or deposit that receipt token into a secondary protocol to borrow against it, boost liquidity, or secure another network.

On Stellar, **the two receipts Veil would reach for first cannot move at all**:
- **Blend bTokens are non-transferable.** They are accounting entries inside each pool contract, not SEP-41 token contracts. There is no token contract to approve, transfer, or post as collateral.
- **Stellar classic pool shares are non-transferable.** They exist only as trustlines (`ASSET_TYPE_POOL_SHARE`), and the operations that move assets cannot even name a pool share (§2.2).

Soroban AMM LP tokens (Soroswap, Aquarius) **are** transferable SEP-41 tokens, but **no Blend pool we could read accepts one as collateral** (§3).

### The Decision

1. **Reject bToken rehypothecation / looping:** not possible on Stellar without custody of the user's keys.
2. **Reject classic AMM pool share composability:** the protocol gives no way to move a pool share.
3. **Reject LP-token money-market collateral (for now):** nothing we found accepts LP tokens as collateral. Building a money market and an LP-pricing oracle is outside Veil's mandate as a self-custodial wallet.
4. **The Blend Backstop is the only thing "restaking" can mean on Stellar today.** Users deposit the BLND:USDC Comet LP token into the backstop behind a lending pool, as first-loss capital, for a share of that pool's interest plus BLND emissions, behind a 17-day withdrawal queue.
5. **But it is not shippable now.** On 2026-11-29 both Blend v2 pools are **on ice**, the backstop behind them is worth effectively nothing, and the backstop's reward zone is empty, so no emissions flow (§5). #1297 stays blocked until the conditions in §5.3 hold.

---

## 2. Verification of Transferability Claims

### 2.1 Blend bTokens: Deployed Contract Verification

- **Contract read:** Blend v2 Fixed pool `CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD`. Its contract instance points at WASM hash `a41fc53d6753b6c04eb15b021c55052366a4c8e0e21bc72700f461264ec1350e` (@65731441).
- **Deployed interface:** that WASM was fetched from chain (`getContractWasmByHash`) and its contract spec decoded. It exposes exactly 27 functions:
  ```
  __constructor, propose_admin, accept_admin, update_pool, queue_set_reserve,
  cancel_set_reserve, set_reserve, get_config, get_admin, get_reserve_list,
  get_reserve, get_positions, submit, submit_with_allowance, flash_loan,
  update_status, set_status, gulp, gulp_emissions, set_emissions_config, claim,
  get_reserve_emissions, get_user_emissions, new_auction, get_auction,
  del_auction, bad_debt
  ```
  (An earlier draft listed 28 functions taken from the SDK's bundled `PoolContractV2.spec`. That listing came from the npm package, not the chain. The list above comes from the deployed WASM.)
- **No token interface:** none of the SEP-41 functions (`transfer`, `transfer_from`, `approve`, `balance`, `allowance`, `burn`, `burn_from`, `decimals`, `name`, `symbol`) is present.
- **Where positions live** (from source, `pool/src/pool/user.rs`): positions are stored inside the pool's own storage, keyed by user (`DataKey::Positions(Address)`), as
  ```rust
  pub struct Positions {
      pub liabilities: Map<u32, i128>,
      pub collateral: Map<u32, i128>,
      pub supply: Map<u32, i128>,
  }
  ```
  bTokens are the `i128` values in `collateral` / `supply`. They change only through `submit` / `submit_with_allowance`, which require the position owner's authorisation.
- **Finding:** **bTokens are non-transferable.** No other contract can hold, custody, or pledge a bToken position without the owner's authorisation over the whole pool position.

### 2.2 Stellar Classic Liquidity Pool Shares: Protocol Verification

- **Specification:** CAP-0038 (Automated Market Makers) and the Stellar XDR.
- **Why they cannot move:** the XDR has separate asset types. `Payment`, `PathPaymentStrictReceive`, `PathPaymentStrictSend`, `ManageSellOffer`, `ManageBuyOffer` and `CreatePassiveSellOffer` take an `Asset`, and `Asset` has only `NATIVE`, `CREDIT_ALPHANUM4` and `CREDIT_ALPHANUM12` arms. Only `ChangeTrustAsset` and `TrustLineAsset` have the `POOL_SHARE` arm. So an operation that tries to pay, trade or offer a pool share cannot be written down at all. It is not rejected with a result code: there is no way to encode it. (An earlier draft cited a result code for this. No such result code exists.)
- Pool share balances change only through `LiquidityPoolDeposit` / `LiquidityPoolWithdraw`, which name the pool by id. The trustline itself is opened or closed with `ChangeTrust`.
- **No Soroban wrapper:** the Stellar Asset Contract is created from an `Asset` too, so a pool share cannot be wrapped into a SAC.
- **Finding:** **Stellar classic pool shares are non-transferable.**

### 2.3 Soroban AMM LP Tokens (Soroswap, Aquarius)

- **Soroswap:** each pair contract is its own SEP-41 share token. See `contracts/pair/src/soroswap_pair_token/` in [`soroswap/core`](https://github.com/soroswap/core): `transfer`, `transfer_from`, `approve`, `balance`, `allowance`. Checked from source, not on chain.
- **Aquarius:** Aquarius runs Soroban AMM pools as well as classic SDEX liquidity. Each Soroban pool issues its own share token, which is a SEP-41 token. Checked from Aquarius's documentation, not on chain or from source.
- **Comet (the backstop token):** read on chain. `CAS3FL6TLZKDGGSISDBWGGPXT3NRR4DYTZD7YOD3HMYO6LTJUVGRVEAM` exposes all ten SEP-41 functions (in the Appendix A run (latest ledger 65731440)).
- **Finding:** **Soroban AMM LP tokens are transferable.** The question is whether anything accepts them as collateral.

---

## 3. Mainnet Collateral Survey: What Accepts LP Tokens as Collateral?

### 3.1 Blend

Blend is the only lending market on Stellar mainnet that this document examines. The v2 pool factory (`CDSYOAVXFY7SM5S64IZPPPYB4GVGGLMQVFREPSQQEZVIWXX5R23G4QSU`) is permissionless and has no function that lists the pools it has deployed (it exposes `is_pool` only). The backstop's `reward_zone()`, which would otherwise list the pools that receive emissions, is **empty** (@65731442). So the survey covers the two pools Blend itself publishes, and every reserve each one lists:

| Pool | Status @ledger | Reserves (`get_reserve_list`, symbol from each token) |
|---|---|---|
| Fixed `CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD` | 3, on ice @65731442 | XLM `CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA`, USDC `CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75`, EURC `CDTKPWPLOURQA2SGTKTUQOWRCBZEORB4BWBOMJ3D3ZTQQSGE5F6JBQLV` |
| YieldBlox `CCCCIQSDILITHMM7PBSLVDT5MISSY7R26MNZXCX4H7J5JQ5FPIYOGYFS` | 3, on ice @65731443 | XLM, USDC, EURC (as above), AQUA `CAUIKL3IYGMERDRUN6YSCLWVAKIFG5Q4YJHUKM4S4NJZQIA3BAS6OJPK`, USDGLO `CB226ZOEYXTBPD3QEGABTJYSKZVBP2PASEISLG3SBMTN5CE4QZUVZ3CE`, USTRY `CBLV4ATSIWU67CFSQU2NVRKINQIKUZ2ODSZBUJTJ43VJVRSBTZYOPNUR`, CETES `CAL6ER2TI6CTRAY6BFXWNWA7WTYXUXTQCHUBCIBU5O6KM3HJFG6Z6VXV`, PYUSD `CCCRWH6Q3FNP3I2I57BDLM5AFAT7O6OF6GKQOC6SSJNDAVRZ57SPHGU2` |

None of these eight distinct reserves is an LP token. AQUA is the Aquarius governance token, not an Aquarius pool share.

**YieldBlox is a Blend lending pool**, deployed by the Blend v2 factory (`is_pool` = `true`), not a separate AMM product. (An earlier draft said otherwise.)

**Limit of this survey:** because the factory is permissionless and cannot list its pools, a pool deployed by someone else could list an LP token, and this read would not see it. Finding such pools means indexing the factory's deploy events, which was not done.

### 3.2 Other protocols

- **Soroswap, Phoenix, Aquarius:** AMMs. None runs a lending market that takes collateral.
- No other Soroban lending or CDP protocol was examined.

### Definitive Finding
> **Nothing we found on Stellar mainnet accepts a Soroswap or Aquarius LP token as collateral.** Neither Blend-published pool lists one. Pools deployed by third parties through the permissionless factory were not enumerated.

---

## 4. The Decision: Mechanism Selection & Rejected Options

```mermaid
flowchart TD
    A["DeFi Restaking Ask on Stellar"] --> B{"Evaluate Receipts"}
    B -->|"bTokens"| C["Internal Pool Accounting Only<br>No token contract"] --> C1["REJECTED: Impossible on-chain"]
    B -->|"Classic AMM Shares"| D["Asset XDR has no pool-share arm<br>Cannot be paid or traded"] --> D1["REJECTED: Impossible at protocol level"]
    B -->|"Soroban AMM LP Tokens"| E["Transferable SEP-41 Tokens<br>No lending market found that accepts them"] --> E1["REJECTED FOR NOW"]
    B -->|"Blend Backstop"| F["First-loss LP staking behind a pool<br>17-day queue"] --> F1["CHOSEN, ON HOLD: not shippable today (§5)"]
```

### 4.1 Rejected Options

1. **bToken Collateralization / Looping:**
   - *Why rejected:* bTokens do not exist as tokens. They cannot be transferred to, or approved for, a vault contract.
2. **Classic AMM Pool Share Pledging:**
   - *Why rejected:* the protocol gives no way to move a pool share to another account or into a contract.
3. **Soroban AMM LP Token Collateral:**
   - *Why rejected:* nothing we found accepts LP tokens as collateral. Veil would have to build, seed and underwrite a money market, plus an LP-pricing oracle. That is outside Veil's scope as a consumer wallet.
4. **Custodial Synthetic Looping:**
   - *Why rejected:* a contract or service holding a user's keys to loop positions breaks Veil's core principle of self-custody with WebAuthn passkey authorisation.

### 4.2 The Chosen Mechanism: The Blend Backstop

The **Blend Backstop** (v2, `CAQQR5SWBXKIGZKPBZDH3KM5GQ5GUTPKB7JAFCINLZBC5WXPJKRG3IM7`) is the only two-layer, first-loss position live on Stellar mainnet:
- **Layer 1, the LP token:** the backstop accepts exactly one token, the Comet 80:20 BLND:USDC pool token `CAS3FL6TLZKDGGSISDBWGGPXT3NRR4DYTZD7YOD3HMYO6LTJUVGRVEAM` (backstop instance storage `BToken`). No other LP token is accepted.
- **Layer 2, the backstop deposit:** `deposit(from, pool_address, amount)` stakes LP tokens behind one specific Blend pool, as first-loss capital for that pool.
- **Yield (when the system is healthy):**
  1. BLND emissions from the emitter `CCOQM6S7ICIUWA225O5PSJWUBEMXGFSSW2PQFO6FP4DQEKMS5DASRGRR`, distributed only to pools in the backstop's reward zone. **The reward zone is empty today** (§5).
  2. A share of the pool's borrow interest, set by the pool's `bstop_rate`: **20% on Fixed, 0% on YieldBlox** (@65731442–65731443). While a pool is on ice, no new borrowing happens, so this income only comes from existing loans.
- **Withdrawal queue:** capital cannot leave instantly. The contract functions are `queue_withdrawal(from, pool_address, amount)`, then a 17-day wait (`Q4W_LOCK_TIME = 17 * 24 * 60 * 60` = 1,468,800 seconds, `backstop/src/constants.rs`), then `withdraw(from, pool_address, amount)`. `dequeue_withdrawal(from, pool_address, amount)` cancels a queued withdrawal. (The SDK wraps these as `queueWithdrawal` / `dequeueWithdrawal`. The names above are the contract's.)

---

## 5. Current State of the Pool (2026-11-29) — Why This Is On Hold

All values below are from `scripts/restaking-mainnet-read.mjs` (Appendix A).

### 5.1 What chain says

- **Both Blend v2 pools are status 3, "on ice"** (Fixed @65731441, YieldBlox @65731443). From `pool/src/pool/status.rs`, a pool without an admin-set status goes on ice when **30% or more of its backstop is queued for withdrawal, or when the backstop is under its minimum size** (`blnd^4 * usdc` under a 100k product-constant threshold). It goes frozen at 60% queued. On ice, **new borrowing is disabled**. Supplying, repaying and withdrawing still work.
- **Why the Fixed pool is on ice:** only 8.30% of its backstop shares are queued (`q4w_pct: 829581` @65731441), so it is not the queue. It is the minimum size. `backstop.pool_data(Fixed)` reports the backstop's backing as **0 BLND and 0 USDC**, with an LP spot price of 0.
- **Why the backing is zero:** the Comet LP token holds **427.44 BLND and 0.435 USDC** in total (`get_balance` @65731442), against a total supply of `1862083261311633634135993981` raw units (@65731441). Per LP token, that rounds to zero. The Fixed pool's backstop holds `3944127078775764177` raw LP units, about 2×10⁻⁹ of the supply, which is worth under a millionth of a BLND.
- **YieldBlox** is on ice with **42.40%** of its backstop queued, also 0 BLND / 0 USDC backing, and a 0% backstop take rate.
- **No emissions:** the backstop's `reward_zone()` is empty (@65731442), and the emitter last distributed to this backstop at `1787770407` = **2026-08-26T18:53:27Z** (@65731442).
- **Not the February 2026 exploit, as far as this document can tell:** that oracle exploit hit the YieldBlox pool, a different pool from Fixed. Whether it explains the state of the Comet LP was not established.
- **Read again on 2026-12-05 at ledger 65834903:** `pool.get_config()` on Fixed still returns `status: 3`, and `backstop.pool_data(Fixed)` still returns `blnd: 0`, `usdc: 0` and `q4w_pct: 829581`.

This document does not say how the Comet pool came to this state (an exploit, a migration, or something else). That was not established from chain reads. It needs to be answered before anything is built on it (§5.3).

### 5.2 What it means for a depositor

- **For a backstop depositor (the position #1297 would offer):** the first-loss cushion behind these pools is, today, effectively nothing. A new deposit would be close to the **only** first-loss capital behind the pool, so any bad debt the pool records would fall on it almost entirely. The yield that is meant to pay for that risk is mostly switched off: no emissions (empty reward zone), and no new borrowing to earn interest from (on ice). Getting into the position also means minting the Comet LP token, whose own balances are in the abnormal state above. Whether the pool currently carries unrecovered bad debt was **not** checked.
- **For a lender in the pool (Veil's existing Earn surface):** on ice means no new loans. Deposits and withdrawals still work while there is liquidity. But the backstop that is supposed to absorb bad debt before lenders take any loss is, today, nearly empty.

### 5.3 Conditions before #1297 can proceed

1. A clear explanation of the Comet LP state and the empty reward zone, from Blend or from chain history. Is this the backstop Blend intends to keep running, or has it been superseded?
2. The pool Veil would offer is status 0 or 1 (active), and its backstop is above threshold.
3. The reward zone includes that pool, or the product copy states plainly that there are no emissions.
4. The end-to-end value spike in §8 is done, with transaction hashes.

---

## 6. Risk Separation: Layer 1 vs Layer 2

A restaked position is not a single instrument. It carries the risk of both layers.

```
+-------------------------------------------------------------------------+
|                        LAYER 2: BACKSTOP DEPOSIT                        |
|  - First-Loss Capital: Absorbs bad debt before pool lenders             |
|  - 17-Day Queue: Capital is locked and still slashable while queued     |
|  - Pool Contagion: Insolvent borrowers can wipe out the backstop        |
|  - Smart Contract Risk: Blend backstop & emitter contracts              |
+-------------------------------------------------------------------------+
                                    |
                                    v
+-------------------------------------------------------------------------+
|                    LAYER 1: COMET BLND:USDC LP TOKEN                    |
|  - Price Exposure: 80% BLND, so the position mostly tracks BLND         |
|  - Impermanent Loss: BLND/USDC price divergence                         |
|  - AMM Contract Risk: the Comet pool contract                           |
+-------------------------------------------------------------------------+
```

### Layer 1 Risks (The Underlying LP Asset)
1. **Price Exposure:** the backstop token is 80% BLND and 20% USDC by weight. Depositors are mostly exposed to the BLND price.
2. **Impermanent Loss:** divergence between BLND and USDC prices leaves the position worth less than holding the two assets.
3. **AMM Smart Contract Risk:** flaws in the Comet pool contract. Its current balances (§5.1) are abnormal and unexplained.

### Layer 2 Risks (The Backstop Underwriting Layer)
1. **Junior, First-Loss Capital:** backstop depositors hold the most junior claim in the pool. When a liquidation fails to cover a debt, the pool calls the backstop's `draw(pool_address, amount, to)`. In source (`backstop/src/backstop/fund_management.rs`), `draw` removes LP tokens from the pool's backstop balance **without burning any shares**, so every share is worth less, permanently.
2. **17-Day Lockup, Still Exposed:** a queued withdrawal stays in the pool's share count until `withdraw` runs, so a `draw` during the queue reduces it too. A depositor who sees trouble coming cannot leave in time. That is the point of the queue.
3. **Pool Contagion:** the backstop is per pool. If any asset the pool lists is exploited or depegs, that pool's whole backstop can be drained.
4. **Parameters & Governance:** pool admins can change the take rate, reserves and oracle (`update_pool`, `queue_set_reserve`/`set_reserve`), and can set the pool's status.

---

## 7. Mandatory Product & Safety Invariant

> [!CAUTION]
> **Say this out loud before building on it:**
> 
> **Restaking stacks risk as well as yield. A user in the backstop is holding the most junior claim in the protocol: their shares are what absorbs bad debt, and the 17-day queue exists precisely so they cannot leave before that happens. Whatever this becomes, it is not a savings account, and it must never be presented beside one as though it were a slightly better rate.**

Veil's product invariants for restaking:
1. **Never in Earn/Savings:** the backstop must never appear in the simple Earn or Savings tab beside single-asset lending.
2. **Explicit Two-Layer Risk Labelling:** the UI shows Layer 1 (LP exposure) and Layer 2 (first-loss underwriting) as separate risks.
3. **Prominent 17-Day Queue Warning:** the user explicitly acknowledges the 17-day queue and that funds cannot be pulled out during a panic.
4. **First-Loss Warning:** the confirmation sheet states: *"Your funds act as first-loss insurance. In the event of bad debt in the pool, your deposit can be slashed."*
5. **Live Pool State:** the UI reads the pool's status and backstop health at the moment of deposit. It refuses, or warns prominently, when the pool is not active or its backstop is under threshold.

---

## 8. Evidence: What Has Been Proved, and What Has Not

| Claim | Evidence | Kind |
|---|---|---|
| The deployed pool has no token interface | Deployed WASM spec, in the Appendix A run (latest ledger 65731440) | Mainnet read |
| Backstop shares are not a token | Deployed backstop spec has no SEP-41 functions, in the Appendix A run (latest ledger 65731440) | Mainnet read |
| The backstop token is the Comet BLND:USDC 80:20 LP, and it is a SEP-41 token | Backstop storage, Comet spec, `get_tokens` / `get_normalized_weight`, @65731441–65731442 | Mainnet read |
| No Blend-published pool lists an LP token | `get_reserve_list` + `symbol()`, @65731442–65731443 | Mainnet read |
| Pools are on ice, backstop backing is ~0, no emissions | `get_config`, `pool_data`, Comet balances, `reward_zone`, `get_last_distro`, @65731441–65731443 | Mainnet read |
| `draw` dilutes all shares, queued ones included; 17-day queue | `blend-contracts-v2` source at `0bf9b74` | Source reading |
| Classic pool shares cannot be paid or traded | Stellar XDR / CAP-0038 | Protocol spec |
| Soroswap / Aquarius LP tokens are SEP-41 | `soroswap/core` source; Aquarius docs | Source / docs, not on chain |
| A deposit → queue → dequeue → withdraw cycle moves value as described | — | **Not done.** No transactions, no hashes |

**The spike that moves value has not been done.** Doing it on mainnet means buying BLND and USDC, minting the Comet LP token and depositing it behind a pool. In today's state (§5) that would put real money as first-loss capital into an on-ice pool, through an LP token whose balances are unexplained. Doing it on Blend's testnet deployment would prove the contract flow, but not mainnet state, and Veil does not use that deployment. Whichever is chosen, the spike is a precondition for #1297, and its transaction hashes belong in this document when it is done.

### Running the read

```
cd frontend/mobile && npm ci && cd ../..
node scripts/restaking-mainnet-read.mjs            # default RPC: https://rpc.lightsail.network
node scripts/restaking-mainnet-read.mjs <rpc-url>  # any mainnet Soroban RPC
```

The script refuses to run against a non-mainnet RPC, signs nothing, and prints the ledger of every read.

---

## 9. Summary Comparison Matrix

| Restaking Option | On-Chain Reality on Stellar | Transferable? | Accepted as Collateral? | Decision |
|---|---|---|---|---|
| **Blend bTokens** | Pool-internal accounting (`DataKey::Positions`) | **No** (deployed pool has no transfer/approve) | **No** (no token exists) | **REJECTED** |
| **Stellar Classic LP Shares** | `TrustLineEntry` with `ASSET_TYPE_POOL_SHARE` (CAP-0038) | **No** (`Asset` XDR has no pool-share arm) | **No** (cannot be wrapped or pledged) | **REJECTED** |
| **Soroban AMM LP Tokens** (Soroswap, Aquarius) | SEP-41 token contracts | **Yes** | **No** (none found) | **REJECTED FOR NOW** |
| **Blend Backstop position** | Per-pool balance inside the backstop contract | **No** (backstop has no transfer; exit only via the 17-day queue) | n/a (it *is* the first-loss layer, not collateral) | **CHOSEN, ON HOLD** (§5) |

Veil's restaking mechanism, if it ships, is the Blend Backstop. This document checks that mechanism against mainnet by read-only calls at the ledgers given. It does not prove it with moved value. On 2026-11-29 the mainnet state does not support offering it to users.

---

## Appendix A: Output of `scripts/restaking-mainnet-read.mjs` (2026-11-29)

```
RPC rpc.lightsail.network, mainnet, latest ledger 65731440

1. Pool CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD
   name (instance storage): Fixed
   wasm hash (instance): a41fc53d6753b6c04eb15b021c55052366a4c8e0e21bc72700f461264ec1350e
   deployed functions: 27 - __constructor, propose_admin, accept_admin, update_pool, queue_set_reserve, cancel_set_reserve, set_reserve, get_config, get_admin, get_reserve_list, get_reserve, get_positions, submit, submit_with_allowance, flash_loan, update_status, set_status, gulp, gulp_emissions, set_emissions_config, claim, get_reserve_emissions, get_user_emissions, new_auction, get_auction, del_auction, bad_debt
   SEP-41 functions present: []
   get_config @ledger 65731441: {"bstop_rate":2000000,"max_positions":6,"min_collateral":"50000000","oracle":"CCVTVW2CVA7JLH4ROQGP3CU4T3EXVCK66AZGSM4MUQPXAI4QHCZPOATS","status":3}
   status 3 = on ice (borrowing disabled; supply, repay and withdraw still work)
   backstop (instance storage): CAQQR5SWBXKIGZKPBZDH3KM5GQ5GUTPKB7JAFCINLZBC5WXPJKRG3IM7

2. Backstop CAQQR5SWBXKIGZKPBZDH3KM5GQ5GUTPKB7JAFCINLZBC5WXPJKRG3IM7
   wasm hash (instance): c1f4502a757e25c611f5a159bc1ab0eef64085adac6c68123dca66e87faffbc2
   deployed functions: __constructor, deposit, queue_withdrawal, dequeue_withdrawal, withdraw, user_balance, pool_data, backstop_token, reward_zone, distribute, gulp_emissions, add_reward, remove_reward, claim, drop, draw, donate
   SEP-41 functions present (are backstop shares a token?): []
   instance storage: {"BLNDTkn":"CD25MNVTZDL4Y3XBCPCJXGXATV5WUHHOWMYFF4YBEGU5FCPGMYTVG5JY","BToken":"CAS3FL6TLZKDGGSISDBWGGPXT3NRR4DYTZD7YOD3HMYO6LTJUVGRVEAM","Emitter":"CCOQM6S7ICIUWA225O5PSJWUBEMXGFSSW2PQFO6FP4DQEKMS5DASRGRR","PoolFact":"CDSYOAVXFY7SM5S64IZPPPYB4GVGGLMQVFREPSQQEZVIWXX5R23G4QSU","USDCTkn":"CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75"}
   pool_data(Fixed pool) @ledger 65731441: {"blnd":"0","q4w_pct":"829581","shares":"355999813400695163","token_spot_price":"0","tokens":"3944127078775764177","usdc":"0"}
   -> 8.29581% of backstop shares queued for withdrawal; backing per pool_data: 0 BLND, 0 USDC

3. Backstop token (backstop instance storage "BToken") CAS3FL6TLZKDGGSISDBWGGPXT3NRR4DYTZD7YOD3HMYO6LTJUVGRVEAM
   SEP-41 functions present: ["transfer","transfer_from","approve","balance","allowance","burn","burn_from","decimals","name","symbol"]
   get_tokens @ledger 65731441: ["CD25MNVTZDL4Y3XBCPCJXGXATV5WUHHOWMYFF4YBEGU5FCPGMYTVG5JY","CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75"]
   symbol @ledger 65731441: "CPAL"
   get_total_supply @ledger 65731441: 1862083261311633634135993981
   BLND CD25MNVTZDL4Y3XBCPCJXGXATV5WUHHOWMYFF4YBEGU5FCPGMYTVG5JY weight 8000000, pool balance 4274375264 @ledger 65731442
   USDC CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75 weight 2000000, pool balance 4351707 @ledger 65731442
   emitter (backstop instance storage "Emitter"): CCOQM6S7ICIUWA225O5PSJWUBEMXGFSSW2PQFO6FP4DQEKMS5DASRGRR
   emitter.get_backstop @ledger 65731442: CAQQR5SWBXKIGZKPBZDH3KM5GQ5GUTPKB7JAFCINLZBC5WXPJKRG3IM7
   emitter.get_last_distro(backstop) @ledger 65731442: 1787770407 (2026-08-26T18:53:27.000Z)
   pool factory (backstop instance storage "PoolFact"): CDSYOAVXFY7SM5S64IZPPPYB4GVGGLMQVFREPSQQEZVIWXX5R23G4QSU
   pool_factory.is_pool(Fixed pool) @ledger 65731442: true

4. Reward zone @ledger 65731442: 0 pool(s) []
   - CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD "Fixed" status 3 (on ice (borrowing disabled; supply, repay and withdraw still work)), factory pool: true, @ledger 65731442
     backstop take rate 20%, oracle CCVTVW2CVA7JLH4ROQGP3CU4T3EXVCK66AZGSM4MUQPXAI4QHCZPOATS, backstop q4w 8.29581%, backing 0 BLND / 0 USDC
       native CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA
       USDC CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75
       EURC CDTKPWPLOURQA2SGTKTUQOWRCBZEORB4BWBOMJ3D3ZTQQSGE5F6JBQLV
   - CCCCIQSDILITHMM7PBSLVDT5MISSY7R26MNZXCX4H7J5JQ5FPIYOGYFS "YieldBlox" status 3 (on ice (borrowing disabled; supply, repay and withdraw still work)), factory pool: true, @ledger 65731443
     backstop take rate 0%, oracle CD74A3C54EKUVEGUC6WNTUPOTHB624WFKXN3IYTFJGX3EHXDXHCYMXXR, backstop q4w 42.40207%, backing 0 BLND / 0 USDC
       native CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA
       USDC CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75
       EURC CDTKPWPLOURQA2SGTKTUQOWRCBZEORB4BWBOMJ3D3ZTQQSGE5F6JBQLV
       AQUA CAUIKL3IYGMERDRUN6YSCLWVAKIFG5Q4YJHUKM4S4NJZQIA3BAS6OJPK
       USDGLO CB226ZOEYXTBPD3QEGABTJYSKZVBP2PASEISLG3SBMTN5CE4QZUVZ3CE
       USTRY CBLV4ATSIWU67CFSQU2NVRKINQIKUZ2ODSZBUJTJ43VJVRSBTZYOPNUR
       CETES CAL6ER2TI6CTRAY6BFXWNWA7WTYXUXTQCHUBCIBU5O6KM3HJFG6Z6VXV
       PYUSD CCCRWH6Q3FNP3I2I57BDLM5AFAT7O6OF6GKQOC6SSJNDAVRZ57SPHGU2

Read-only. Nothing was signed or submitted.
```
