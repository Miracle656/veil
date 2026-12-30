# Yield router: where test USDC earns, side by side

Status: on testnet, in the web wallet at `/yield`. The mainnet part is built,
tried with 1 USDC, and closed to the public for now: see [Mainnet](#mainnet).
Everything before that section describes testnet.
Built: 18 December 2026, for Stellar Hacks: Full Orbit (idea 10, "Yield router").
Why it is built this way: [ADR 0012](adr/0012-yield-router.md).

The screen shows one group, **USDC (Blend test)**: Blend's own test USDC, the
Stellar Asset Contract `CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU`.
It is not the Circle test USDC the rest of the wallet uses. The group has two
places to put money into, sorted by estimated rate, highest first, and one only
to take it out of:

| Place | Contract | What it is |
|---|---|---|
| Testnet v2.1 | `CB3447A446DY3USGWPIDXTNQHF5EX24XDQA2EN6TAZP62JTPBTNOA52Q` | Blend lending pool, reserve 3, on Blend's v2.1 factory and backstop |
| DeFindex USDC vault | `CBMVK2JK6NTOT2O4HNQAIQFJY232BHKGLIMXDVQVHIIZKDACXDFZDWHN` | DeFindex's official testnet vault. Its one strategy, `CALLOM5I7XLQPPOPQMYAHUWW4N7O3JKT42KQ4ASEEVBXDJQNJOALFSUY`, lends to TestnetV2, and the screen says so under the vault's name |
| TestnetV2 (only to take out of) | `CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF` | Blend lending pool, reserve 3, on Blend's older v2 factory and backstop. Since 30 December 2026 the web wallet puts nothing into it. The Android app, build 40, is from before that and still offers it for test money |
| Spectra (greyed) | `CB56R3NGNN7KNBGEH3CWK7SQIAR7SFAS3PKDQEJX7Y3U6TEFDJBVPY7F` | Mainnet only: Spectra's own list of its deployed contracts names this router under Stellar mainnet and lists nothing for testnet, and on testnet the id answers "Contract not found" |

**Of Blend's pools, only v2.1 takes new money, on testnet as on mainnet.** TestnetV2
is shown only to a spending account with money in it, as "An older Blend lending
pool", and when it could not be read, since what is in it is then not known. That
money can be taken out, or moved to one of the other two places. Nothing can be
put or moved into it: the ticket does not offer it, and `lib/yield/move.ts`
refuses it before the passkey.

The screen states facts and never gives advice. Every rate is an estimate and
leaves out BLND rewards.

## What the screen shows first, and what it folds away

What a user needs is in view. The detail behind it is one tap away on the
screen, and all of it is in this file.

- **Yours in the places**, at the top: the spending account's money in the
  places, beside a plant that grows with it. It is a seed when there is none,
  then grows a stage under 10, under 100 and under 1,000 USDC (Blend test), and
  flowers from 1,000. Under the figure: the estimated rate on all of it, each
  place's rate weighted by what is in it. The plant is a picture only, hidden
  from screen readers, and under reduced motion it stands grown
  (`components/yield/Plant.tsx`; `plantStage` and `rateOnHeld` in
  `components/yield/ui.ts`). The same plant, in flower, stands in Yield's
  headline at `/defi/yield`.
- **Each place**: its name, what it is, its estimated rate, and **Yours here**
  when the spending account has money in it. Its labels, among them what is in
  it and what is free to take out now, are folded under **How Veil knows**, and
  each opens the reads behind it (below).
- **Spectra**: greyed, **Mainnet only**. Why is under its **How Veil knows**.
- **How the rates are estimated**: folded under the list.
- **The ticket**: three choices, **Put in**, **Move** and **Withdraw**.
  Getting test USDC with test XLM is a step of putting in. It opens from
  **Get more**, beside what you can put in, or from **Get USDC (Blend test)
  first** when you have none, and **Back to putting in** closes it.

Mainnet's screen is simpler: see [What the screen shows](#what-the-screen-shows).

## What the screen reads

All reads are simulations or Horizon reads. Nothing is signed to read.

| What | How | Code |
|---|---|---|
| Each pool's rate, size, free cash and status | blend-sdk `PoolV2.load`: the pool's config and reserve 3, brought up to the present | `lib/yield/venues.ts` `readPoolVenue` |
| The spending account's money in a pool | blend-sdk `pool.loadUser(account).getSupply(reserve)`: its supply, interest included | same |
| The vault's money | `fetch_total_managed_funds`: total, idle, and each strategy's amount | `lib/defindex.ts` |
| What the vault can pay out now | its idle money, and what each strategy can take back: the free cash of the pool reserve it supplies, as `PoolV2.load` reads it | `lib/yield/venues.ts` `vaultPayable` |
| The vault's fee | `get_fees`: `[vault fee in bps, DeFindex's share of it in bps]` | same |
| Where the vault's strategy lends | the strategy's instance storage, `Config`: pool, reserve index, asset | `readStrategyTarget` |
| The spending account's money in the vault | `balance(account)` for its shares, then `get_asset_amounts_per_shares(shares)` | `readVaultHolding` |
| The spending account | Horizon `GET /accounts/<G…>`: its USDC (Blend test) trustline, and its XLM less what reserves lock | `lib/yield/spending.ts` |
| A quote for test USDC | Soroswap's router, `router_get_amounts_out`, XLM to USDC (Blend test): once the amount stops changing, then every 20 seconds while it is shown | `lib/yield/testUsdc.ts`, `hooks/useYield.ts` |
| Each label | the reads in the next section | `lib/yield/labels.ts` |

The places and the spending account are read when the screen opens, every 60
seconds while it is open, and again after each action. Labels are read when the
screen opens and when you tap **Read again**. A place that does not answer is
shown as not read, with the reason, after the places that were read. It is never
shown as 0, and the screen does not offer it as a place to put money. Nor does
it say that nothing of yours is there, or that no place takes deposits: it names
what it could not read.

## What the screen does

Every action comes from the spending account, the wallet's G… account whose key
stays on the device. **The passkey approves; the spending account's key signs**
and pays the network fee in test XLM.

| Action | Passkey approvals | Transactions | Calls |
|---|---|---|---|
| Get test USDC | 1 | 1, or 2 the first time | A `changeTrust` to USDC (Blend test), only if the account has no trustline yet. Then Soroswap is asked for a fresh quote, and `swap_exact_tokens_for_tokens` from XLM pays no less than that quote less 1%, and never less than the "No less than" the screen showed. If the fresh quote is already below that "No less than", nothing is swapped. Valid for 90 seconds: the transaction's own time bounds, and the router's deadline with them |
| Put in | 1 | 1 | Pool: `submit` with a Supply request (type 0). Vault: `deposit([amount], [amount], account, true)` |
| Withdraw | 1 | 1 | Pool: `submit` with a Withdraw request (type 1) for twice the position's value, so the pool pays out all of it. Vault: `withdraw(all shares, [their worth less 1%], account)` |
| Move | 1 | 2 | First, everything out of one place, as Withdraw does. Then what arrived goes into the other, as Put in does |

Before asking for the passkey, each action checks what it can. Is there that
much in the spending account? Does the place take deposits? Does the vault hold
USDC (Blend test) and nothing else? Is anything of yours in the place? A refusal
here sends nothing.

### A move is two transactions

A move asks for the passkey once and then sends two transactions in turn:

1. Everything comes out of the first place into the spending account.
2. What arrived goes into the second place. For the vault, "what arrived" is the
   vault's own answer. For a pool, it is the spending account's balance after the
   first transaction less its balance before.

If the second transaction does not go through, the money is in the spending
account, which is yours. The screen says so and shows where the money is, why it
stopped, and the first transaction. It offers **Put it into …**, which is one
more passkey approval and one transaction, or **Leave it in the spending
account**. The move is kept on the device, under
`veil_yield_move:<network>:<spending account>`, from just before its first
transaction is sent until it is done or one of the two is chosen. Until then no
other move starts, and nothing else goes into the place it was going:
[A move is kept from before it starts](#a-move-is-kept-from-before-it-starts).

### A transaction the network did not confirm

Veil waits about 30 seconds for each transaction. If no answer comes in that
time, or the connection fails while it is sent, Veil does not know whether it
went through. It can still go through until its time bounds run out, 90 seconds
after it was built. The screen never says such a transaction did not go
through. It says it may have, and links it.

- **The first transaction of a move.** Veil reads the first place again. If your
  money is still there, or the place does not answer, nothing else is sent, and
  the screen says the first may have gone through, or may still, and offers
  **Check the first transaction**. If your money
  has left it, the first went through: the move stops halfway, and nothing is
  put in until you ask.
- **The second transaction of a move.** The move stops halfway and keeps the
  second transaction's hash. Instead of **Put it into …**, the screen offers
  **Check the second transaction**, which asks the network for it. If it went
  through, the move is finished. If it failed, or its time bounds ran out and
  the network still remembers every ledger from before it was sent, it did not
  go in, and **Put it into …** is offered. Otherwise the screen says to check
  again. So the money is not put in twice.
- **Put in, Withdraw and Get test USDC.** The screen says it may have gone
  through, and links it.

### The better-rate line

The screen shows a line in this form (an example, not a reading):

> Testnet v2.1 earns an estimated 18.36% a year, 1.12 points more than TestnetV2
> at 17.24%. Moving is two transactions, approved with your passkey once.

It appears only when both of these are true:

- Another place that takes deposits pays at least **1 percentage point** more,
  between the two rates as the screen shows them, to two decimals. 18.33% and
  17.34% are 0.99 points apart, so they get no line, and the gap the line states
  is always the difference of the two numbers beside it.
- The place your money is in has all of it **free to pay out now**. For a pool,
  free is what it has not lent out. For the vault, it is what sits idle in it,
  and what its strategy can take back from its pool: past its idle money, the
  vault takes the rest from each strategy in proportion to what each holds, and a
  Blend pool pays out only what it has not lent out. A move takes everything out,
  so if it cannot all come out, the move would fail.

The line has no button and never says "should". On 18 December, when both pools
took deposits, they were 0.16 points apart, so the line did not show for money in
either.

## The rate formula

A pool's rate is blend-sdk's `estSupplyApy` for the reserve: Blend v2's
interest-rate model, as `Reserve.setRates` in `@blend-capital/blend-sdk`
implements it. Numbers in the reserve are fixed-point with 7 decimals, and `b_rate`
and `d_rate` have 12.

```text
supplied    = b_supply × b_rate ÷ 10^12
borrowed    = d_supply × d_rate ÷ 10^12
U           = borrowed ÷ supplied                     (utilization)
U*          = config.util ÷ 10^7                      (target utilization)

if U ≤ U*:          IR = (U ÷ U* × r_one + r_base) × ir_mod
if U* < U ≤ 0.95:   IR = ((U − U*) ÷ (0.95 − U*) × r_two + r_one + r_base) × ir_mod
if U > 0.95:        IR = (U − 0.95) ÷ 0.05 × r_three + ir_mod × (r_two + r_one + r_base)

supply APR  = IR × U × (1 − bstop_rate)              (the safety fund's share comes off)
rate        = (1 + supply APR ÷ 52)^52 − 1            (compounded weekly)
```

`r_base`, `r_one`, `r_two`, `r_three` and `config.util` come from the reserve's
config, and `ir_mod` from its data, all divided by 10^7. `bstop_rate` comes from
the pool's `get_config`.

**Worked, for TestnetV2 at 2026-12-18 10:29 UTC.** `get_reserve` returned
b_rate 1079935319473, b_supply 1661024583934, d_rate 1100782752040, d_supply
1378370672577, ir_mod 24765067. Its config had util 7000000, r_base 5000,
r_one 300000, r_two 1000000 and r_three 10000000. `get_config` returned
bstop_rate 1000000.

```text
supplied    = 179,379.91 USDC        borrowed = 151,728.67 USDC
U           = 0.84585                U* = 0.70, so the middle line applies
IR          = ((0.84585 − 0.70) ÷ 0.25 × 0.10 + 0.03 + 0.0005) × 2.4765067 = 0.22001
supply APR  = 0.22001 × 0.84585 × (1 − 0.10) = 0.16749
rate        = (1 + 0.16749 ÷ 52)^52 − 1 = 0.18201  →  18.20%
```

The SDK first brings the reserve up to the present, which moves `ir_mod` a
little. A read from the terminal is as of the reserve's `last_time`, so the last
digit can differ from the screen.

**The vault's rate** looks through to where its money is:

```text
vault rate = Σ (strategy amount × the rate of the pool reserve it supplies) ÷ total managed × (1 − vault fee ÷ 10^4)
```

On 18 December all 4,648.90 of its USDC (Blend test) sat idle and its strategy
held 0, so its rate was 0.00%. `get_fees` returned `[100, 2000]`: a 1% vault fee,
of which DeFindex takes 20%. A DeFindex vault passes a deposit to a strategy only
when that strategy already holds some of the asset. So while its strategy holds
nothing, money put into the vault stays idle there. The screen says so before
and after a deposit.

**What a rate leaves out:** BLND emissions, which Blend pays on top. Interest
the pool earns between reads. Any change in utilization: every borrow, repayment,
deposit or withdrawal moves the rate, including your own.

## The labels, and the read behind each

Each label on a place, under **How Veil knows**, opens **How we know**. It shows the command that repeats
each read, with full ids, what it returned and when, and the step from those
answers to the words. If a read gives no answer, the label says "not read" and
guesses nothing.

Commands are as the screen shows them. `$POOL` is a pool's contract, `$USDC` is
`CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU`, and `$S` is any
account id, for example `GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF`.
With `--send=no` nothing is signed or sent.

### On a Blend pool

| Label (example) | Read | From the answer |
|---|---|---|
| Lent out ("84.59% lent out") | `stellar contract invoke --network testnet --source $S --send=no --id $POOL -- get_reserve --asset $USDC` | borrowed ÷ supplied, as in the formula; borrowers can take up to `max_util` |
| Size ("179,379.91 in, 27,651.25 free") | the same read | supplied, and supplied less borrowed |
| Safety fund ("Safety fund takes 10% of interest") | `stellar ledger entry fetch contract-data --network testnet --contract $POOL --instance --output json`, for `Backstop` and `Config.bstop_rate`; then `... --id <backstop> -- pool_data --pool $POOL` | tokens × `token_spot_price`, and `q4w_pct` queued to leave |
| Oracle ("Oracle 262% above Veil's guard") | the pool's instance, for its oracle; that oracle's `lastprice --asset '{"Stellar":"CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"}'` and `decimals`; the same two calls on Veil's price guard `CB4TJLB5S2HZPTCNKKMEKW2IXFIWHMBY6EHR7HD2AJHDUT7QZGE54PYD` | the gap between the two XLM prices. Blend's list of its testnet contracts (blend-utils) names this oracle `oraclemock`. The label also says what the pool uses the price for: it prices borrowers' collateral and debts, to decide who can be liquidated, and a wrong price can leave debts unpaid, which the safety fund covers first and suppliers bear past that (Blend v2's `health_factor.rs` and `bad_debt.rs`) |
| Who can change it ("One key can change it") | the pool's instance, for `Admin`; Horizon `/accounts/<admin>` for its signers and thresholds; `stellar contract info interface` for the functions of the code it runs. When the admin is a contract, as for Testnet v2.1, also that contract's `get_owner` and its functions, then the owner's signers | how many keys the admin needs, what the admin can change, and whether the code has an upgrade function |
| Code ("Code matches Blend's release") | the pool's and its factory's instances, for the wasm hashes; Blend's GitHub release `v2.0.0_pool_cli22.0.1`, `pool_v2.0.0.wasm`, hashed with SHA-256; blend-utils' `lendingPoolV2` hash | whether the three hashes agree: `a41fc53d6753b6c04eb15b021c55052366a4c8e0e21bc72700f461264ec1350e` on 18 December |
| Where the money goes ("Lent to its borrowers") | `... --id $POOL -- get_reserve_list` | the assets the pool lends |
| Audits ("Audited: Code4rena, Certora") | `gh api repos/blend-capital/blend-contracts-v2/contents/audits --jq ".[].name"` | the reports' names, with links. Veil has not matched the reports to the code the pool runs |

### On the DeFindex vault

| Label (example) | Read | From the answer |
|---|---|---|
| Lent out ("None lent out") | `... --id $VAULT -- fetch_total_managed_funds`; when its strategy holds money, also the strategy's instance and its pool's `get_reserve` | the share of the vault's money in its strategy |
| Size ("4,648.90 in, all idle") | `fetch_total_managed_funds` | total and idle |
| Safety fund ("Safety fund: TestnetV2's backstop") | `fetch_total_managed_funds`; the strategy's instance, for its pool; that pool's instance, for `Backstop` and `Config.bstop_rate` | the backstop behind the pool it lends to, and its share of the interest |
| Oracle ("Its pool's oracle 262% above Veil's guard") | the same, for the pool's oracle; then that oracle's and Veil's price guard's `lastprice` and `decimals`, as for a pool | the gap |
| Who can change it ("One key can change it, code included") | `get_manager`, `get_emergency_manager`, `get_rebalance_manager`, `get_fee_receiver`; the vault's instance; Horizon `/accounts/<role>`; `stellar contract info interface` | who holds each role, how many keys each needs, and whether the vault's code has `upgrade` (it has). What each role may do is from DeFindex's vault source at commit `8cf9428` |
| Code ("Code matches DeFindex's published hashes") | the vault's and the strategy's instances, for their wasm hashes; DeFindex's `public/testnet.contracts.json` at commit `529f7c5` | whether they match: vault `f345228d…16be`, strategy `0b1f49e2…a6a1` |
| Where the money goes ("All idle in the vault") | `fetch_total_managed_funds`, `get_assets`, `get_fees` | where the money is, the asset it holds, and its fee |
| Audits ("Audited: OtterSec; its pool: Code4rena, Certora") | `gh api repos/defindex-io/stellar-contracts/contents/docs/audits --jq ".[].name"`, and Blend's, as for a pool | the reports' names, with links. The folder also has Halborn's assessment from August 2026, `2026_09_07_halborn_stellar_strategies_audit.pdf`. It covers two other strategies, for Kinetic and for Etherfuse's stablebonds, at commit `cdce87d` of `stellar-strategies`, not this vault or its Blend strategy, so the label names it and does not count it |

### On Spectra

One label, "Not on testnet", with two reads, both at 11:40 UTC on 18 December 2026:

- Spectra's own list of its deployed contracts,
  <https://dev.spectra.finance/docs/technical-reference/deployed-contracts>,
  names the router `CB56R3NGNN7KNBGEH3CWK7SQIAR7SFAS3PKDQEJX7Y3U6TEFDJBVPY7F`
  under "Stellar mainnet", with seven other contracts. It lists no Stellar
  testnet contracts.
- `stellar contract info interface --network testnet --id CB56R3NGNN7KNBGEH3CWK7SQIAR7SFAS3PKDQEJX7Y3U6TEFDJBVPY7F`
  returned `error: Contract not found`.

## Repeat it with the stellar CLI

Any account id works as `--source` for a simulation. These are the reads behind
the screen's numbers, with every id in full:

```bash
S=GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF
USDC=CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU
V21=CB3447A446DY3USGWPIDXTNQHF5EX24XDQA2EN6TAZP62JTPBTNOA52Q
V2=CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF
VAULT=CBMVK2JK6NTOT2O4HNQAIQFJY232BHKGLIMXDVQVHIIZKDACXDFZDWHN

# Each pool's reserve and config: the inputs of the rate formula above.
stellar contract invoke --network testnet --source $S --send=no --id $V21 -- get_reserve --asset $USDC
stellar contract invoke --network testnet --source $S --send=no --id $V21 -- get_config
stellar contract invoke --network testnet --source $S --send=no --id $V2  -- get_reserve --asset $USDC
stellar contract invoke --network testnet --source $S --send=no --id $V2  -- get_config

# The vault: its money, its fee, the asset it holds, and its manager.
stellar contract invoke --network testnet --source $S --send=no --id $VAULT -- fetch_total_managed_funds
stellar contract invoke --network testnet --source $S --send=no --id $VAULT -- get_fees
stellar contract invoke --network testnet --source $S --send=no --id $VAULT -- get_assets
stellar contract invoke --network testnet --source $S --send=no --id $VAULT -- get_manager

# Where its strategy lends: Config.pool in the strategy's instance storage.
stellar ledger entry fetch contract-data --network testnet --contract CALLOM5I7XLQPPOPQMYAHUWW4N7O3JKT42KQ4ASEEVBXDJQNJOALFSUY --instance --output json

# The code TestnetV2 runs, to compare with Blend's release.
stellar ledger entry fetch contract-data --network testnet --contract $V2 --instance --output json

# TestnetV2's safety fund (its backstop, from the instance above).
stellar contract invoke --network testnet --source $S --send=no --id CBDVWXT433PRVTUNM56C3JREF3HIZHRBA64NB2C3B2UNCKIS65ZYCLZA -- pool_data --pool $V2

# Soroswap's quote for 100 test XLM.
stellar contract invoke --network testnet --source $S --send=no --id CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD -- \
  router_get_amounts_out --amount_in 1000000000 \
  --path '["CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC","CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU"]'

# Spectra is not on testnet.
stellar contract info interface --network testnet --id CB56R3NGNN7KNBGEH3CWK7SQIAR7SFAS3PKDQEJX7Y3U6TEFDJBVPY7F
```

On 18 December 2026 between 10:02 and 10:30 UTC these returned, among the rest:
TestnetV2 at 84.59% lent out and an estimated 18.20%; Testnet v2.1 at 85.15% lent
out and an estimated 18.36%; both pools with `bstop_rate` 1000000 and status
active (0 and 1); the vault with 46488982308 idle, 0 invested, and fees
`[100,2000]`; 100 test XLM quoted at about 21.91 USDC (Blend test); and Spectra's
id not found.

To check an action, open its transaction on
`https://stellar.expert/explorer/testnet/tx/<hash>`, or run
`curl -s https://horizon-testnet.stellar.org/transactions/<hash>`. (`stellar tx fetch`
finds only the last 7 days or so.)

## Live runs

### 30 December 2026, into Blend v2.1

A person's own steps through the screen, on the wallet's production build in Chrome,
with a new wallet and a software passkey. Its spending account is
[`GCK6QKATNI2NTGTLP6TRO6Z75ZBYWP73OIGJLXKY7ZVTFDHL4ZAHZ2OZ`](https://stellar.expert/explorer/testnet/account/GCK6QKATNI2NTGTLP6TRO6Z75ZBYWP73OIGJLXKY7ZVTFDHL4ZAHZ2OZ).

| Step | What | Transaction | Result |
|---|---|---|---|
| 1 | Get test USDC: trustline to USDC (Blend test) | [`cb2f98bd289737a521f7504543937dc7d1c5f9bcbc23b0dae08d22c0ee959f86`](https://stellar.expert/explorer/testnet/tx/cb2f98bd289737a521f7504543937dc7d1c5f9bcbc23b0dae08d22c0ee959f86) | Ledger 6518927 |
| 2 | Get test USDC: swap 5,000 test XLM on Soroswap | [`1dee3911df7cfc3bb2df65ddc612a4d8c09dab91dd260cceabd8a51623a70e83`](https://stellar.expert/explorer/testnet/tx/1dee3911df7cfc3bb2df65ddc612a4d8c09dab91dd260cceabd8a51623a70e83) | 53.7573018 USDC (Blend test) received |
| 3 | Put in: 20 into the DeFindex vault | [`89e54a5bf8d119a828fe166404605aaf34d3acb781ca84c56af95208c453690c`](https://stellar.expert/explorer/testnet/tx/89e54a5bf8d119a828fe166404605aaf34d3acb781ca84c56af95208c453690c) | 20.0000000 in; the vault kept it idle |
| 4 | Move, transaction 1: all of it out of the vault | [`a2a860103810ea1f3d81531b0832eb373901f81a9c2d9546f67aefc93b8e93a9`](https://stellar.expert/explorer/testnet/tx/a2a860103810ea1f3d81531b0832eb373901f81a9c2d9546f67aefc93b8e93a9) | 19.9999999 arrived in the spending account |
| 5 | Move, transaction 2: into Testnet v2.1 | [`ffdc26be312b543f176b8e81286ca0079c00c164f5f2a698c118f00c3ce37092`](https://stellar.expert/explorer/testnet/tx/ffdc26be312b543f176b8e81286ca0079c00c164f5f2a698c118f00c3ce37092) | 19.9999999 in Testnet v2.1; nothing left in the vault |
| 6 | Put in: 20 straight into Testnet v2.1 | [`cb120daeef06ab73ead1808f145f0b73d41cb2e3239c80201cd73bf29d3cf010`](https://stellar.expert/explorer/testnet/tx/cb120daeef06ab73ead1808f145f0b73d41cb2e3239c80201cd73bf29d3cf010) | The screen shows 40.00 there, at an estimated 3.13% a year |
| 7 | Withdraw all from Testnet v2.1, back to the spending account | [`d93b238dc78e7cd59e05b0c1d44d09f81370daff6114ec2bf875592f883cf4e2`](https://stellar.expert/explorer/testnet/tx/d93b238dc78e7cd59e05b0c1d44d09f81370daff6114ec2bf875592f883cf4e2) | 40.0000076 came back, three minutes of interest included; nothing left in the pool |

Steps 1 to 6 ran between 08:11:37 and 08:12:17 UTC (ledgers 6518927 to 6518935), step 7
at 08:15:32 UTC (ledger 6518974). The screen asks for the passkey five times: once for
steps 1 and 2 together, once for step 3, once for steps 4 and 5 together, once for step 6
and once for step 7.

The screen, with live testnet reads, at 390 and 1280 px wide: no sideways scroll.

### 18 December 2026, when TestnetV2 still took deposits

On testnet, the screen's own code (`lib/yield/testUsdc.ts`
and `lib/yield/move.ts`) ran with the testnet deployer account
`GCUDJVB7XYPYOX6QUJVQSVWFX35FUTBKDCFEOJVJ6AI2DMGGDFXMPGMK` as the spending
account. Only the passkey prompt and where the key is kept were stood in for:
the transactions are the ones the screen builds and sends.

| Step | What | Transaction | Result |
|---|---|---|---|
| 1 | Get test USDC: trustline to USDC (Blend test) | `0af3c76c236deb1408e7b21ed58bac541624e1be36eb4d71da6f467508eab9ed` | Ledger 6314352 |
| 2 | Get test USDC: swap 100 test XLM on Soroswap | `e9d783010a59f4f7dc0d440515c6bf52f68e1cda07ab534ebb69d47d8dde1f8e` | Quoted 21.9075370, no less than 21.6884616; 21.9075370 USDC (Blend test) received |
| 3 | Put in: 20 into the DeFindex vault | `21aa208a5b1c828d8647d3c9b488118df2c7053d8625c1885bb4a41e1bb73b65` | 20.0000000 in; the vault kept it idle; the shares worth 19.9999999 |
| 4 | Move, transaction 1: all of it out of the vault | `52af819001aede005729d05fe30e69a88f940ec772d143f8588fac0db3394e6b` | 19.9999999 arrived in the spending account |
| 5 | Move, transaction 2: into TestnetV2 | `aeb54ffe1689ade992441cc0712fdc6402a1d8cf9e55dd5c18c681c6b966c316` | 19.9999999 in TestnetV2; nothing left in the vault |
| 6 | Withdraw all from TestnetV2, back to the spending account | `a9f9059f041f828488cf3c06563a35dca6b2c2b8403d4f69a7b37ec59eec0b38` | 20.0000640 came back, ten minutes of interest included; nothing left in TestnetV2 |

Steps 1 to 5 ran between 12:03:35 and 12:04:00 UTC (ledgers 6314352 to
6314357), step 6 at 12:14:05 UTC (ledger 6314478).

- Passkey approvals: not counted here, since the prompt was stood in for. The
  screen asks for four: one for steps 1 and 2 together, one for step 3, one for
  steps 4 and 5 together, and one for step 6. The run of 30 December, above, went
  through the screen itself.
- The screen, with live testnet reads, at 320, 375, 390, 820, 1024 and 1440 px
  wide on 18 December 2026: no sideways scroll at any of them. After the plant
  and the folds were added, the same again at 320, 390 and 1440 px.
- The plant, read from the chain: 20 put straight into TestnetV2
  (`29adf128528e44d5c1df159389221c9c3b6a8f2c5e413d6758b57cc4636fa48e`) showed it
  at its second stage, beside "earning an estimated 18.21% a year". Withdrawing
  all of it (`2bb1002cd39832f0129ba9ba787a12ddb0f0b2f8825afe12da341b7f85b263dc`)
  brought back 20.0000185.
- A half-done move: none seen.

## What it does not do

- **Closed to the public on mainnet for now.** One pool can take new money there,
  1 to 100 USDC a deposit. Taking money out is always open. See
  [Mainnet](#mainnet).
- **One group.** On testnet, USDC (Blend test) only. Spectra is shown greyed,
  because its router is not on testnet.
- **No router contract.** A move is two transactions, so it is not atomic (ADR 0012).
- **No advice and no automatic moves.** Nothing moves unless you approve it.
- **No BLND rewards**, counted or claimed.
- **A pool's "arrived" amount is a balance difference.** If another payment of
  USDC (Blend test) reaches the spending account between the two reads, the move
  puts that in too.
- **The vault keeps deposits idle** while its strategy holds nothing.
- **Audits are named, not matched.** The labels link the published reports. Veil has
  not matched them to the code these contracts run.

## Files

- `frontend/wallet/app/yield/page.tsx`: the screen.
- `frontend/wallet/components/yield/`: the places, the labels' "How we know", the ticket, and the half-done move.
- `frontend/wallet/hooks/useYield.ts`: what the screen reads, and when.
- `frontend/wallet/lib/yield/`: `testnet.ts` (ids), `venues.ts` (places and rates), `labels.ts` (labels and their reads), `move.ts` (put in, withdraw, move), `testUsdc.ts` (the swap), `spending.ts` (the spending account), `unfinished.ts` (the unfinished move), `lookUp.ts` (where it stands), `lend.ts` (what mainnet offers and says before a button), `lender.ts` (one lender's share).
- `frontend/wallet/lib/defindex.ts`: DeFindex vault reads.
- `frontend/wallet/lib/sorobanTx.ts` and `lib/txUnconfirmed.ts`: sending, and the error for a transaction the network did not confirm, with its hash. `move.ts` `sentOutcome` looks it up later.
- `frontend/wallet/components/yield/LendScreen.tsx` and `LendTicket.tsx`: the mainnet screen, with `lib/yield/lend.ts` for what it offers.
- Tests: `frontend/wallet/components/__tests__/YieldScreen.test.tsx`, `YieldScreenMainnet.test.tsx`, and `lib/__tests__/yield*.test.ts`, `defindex.test.ts` and `sorobanTx.test.ts`.

## Mainnet

Closed to the public for now: `MAINNET_OPEN_TO_ALL` in `lib/yield/openToAll.ts`
is false. That one line opens and closes putting in and moving, on Yield and on
Earn. **Taking money out is always open**: it never asks that line.

A change to the line reaches every page loaded after it is published. It does not
reach everybody at once: a page that is already open keeps the line it was loaded
with until it is loaded again. A browser that asked to try it can put money in
whatever the line says.

### Tried with real money

On 22 December 2026 the owner used the live page with real money: 1 USDC put in,
and all of it taken out again. Both went through, and nothing was left in the
pool. The owner keeps the transaction hashes. That is all that has been tried with
real money. Not tried:

- taking out part of what is in;
- a move out of Fixed V2;
- a deposit from Earn;
- any amount above 1 USDC.

The tests cover all four, with stand-ins for the network and the pools.

| Place | Contract | Used for |
|---|---|---|
| Fixed v2.1 | `CBAKAZUEJBAFA2DCGBRS2WKJT3FNIMJBHTFL76AY7XMAVEINQNNIQWAO` | Putting USDC in, and taking it out |
| Fixed V2 | `CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD` | Taking USDC out, or moving it to Fixed v2.1. Shown only to those who have some there |

The asset is Circle's USDC, `CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75`,
the Stellar Asset Contract of `USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN`.
Nothing else is used on mainnet. Home counts what is in both.

**Earn follows Yield on mainnet.** The same switch opens it, for the same 1 to 100
USDC into the same pool, and it sends through the same code (`putIn` and
`takeOutAll` in `lib/yield/move.ts`), so the same things are checked. While it is
closed, Earn shows what people have, pays it out, and says that new deposits are
closed for now. On testnet Earn is as it was.

### What the screen shows

Mainnet has one place to put money, so the screen compares nothing
(`components/yield/LendScreen.tsx`, `LendTicket.tsx`).

- **While it is closed**: that it is closed on mainnet for now, and nothing to
  put in or move. What a person already has in either pool is shown and can be
  withdrawn there.
- **Putting in**, where it is open: the amount, the pool, what it pays now, and what the amount
  would earn in a year at that rate. Above the button: the rate changes all the
  time; the USDC is lent out through Blend, another team's contracts; Veil does
  not hold it or insure it, and it can be lost; how much of the pool is lent out
  and how much is free now; how much one lender holds, below; and the network fee
  and the XLM it needs. When the only copy of the spending account's key is in this
  browser (`spendingKeyOnlyHere` in `lib/feePayer.ts`), it says that too, and what
  cannot be reached if the browser's data is cleared. It stops nothing.
- **Withdrawing**: what comes out now and, when the pool has less free than that,
  what stays in. The button stays usable when the pool shows nothing free or
  could not be read: Veil reads it again and says what stopped it, if anything
  did.
- **Money in Fixed V2**: one line with what it pays there and what that same
  amount would earn more in a year in Fixed v2.1, and one button that moves it.
  Over 100 USDC, it moves 100 at a time, or a little less when 100 would leave
  under 1 behind (`oneMove` in `lib/yield/lend.ts`). It says the way through the
  spending account, what happens if the second transaction fails, the fees, and
  why a move is less than all of it or cannot be made: too little to move, what
  the pool has free, or the 100 USDC at a time.
- **A pool that could not be read** is named, here and on Earn, with a button to
  try again. What a person has there is said to be not known, never nothing.

The test-USDC swap, the DeFindex vault and Spectra do not appear on mainnet.
Earn says the same before its deposit button, names Fixed V2 as an older pool to
those who have money in it, and links Blend's own pages on
[lending](https://docs.blend.capital/users/lending-borrowing/lending) and on
[its risks](https://docs.blend.capital/users/general-faq#are-there-risks-when-using-blend).

Account merge (`/settings/danger`) closes the spending account and clears its key
from the browser. It stops while anything is lent out from that account, in any
place Earn or Yield uses, or while that could not be read.

### One large lender

On 22 December 2026 one contract,
`CCSPXH3TNN72F5V6N44XT3BMGH6ZO7REUEJOFLFH6AGES2HGCGESW7YF`, held
125,823,657,784,019 of Fixed v2.1's 135,090,107,317,249 USDC bTokens: 93%, by the
pool's `get_positions` and `get_reserve` at ledger 66126945. If it takes its money
out, others may have to wait for borrowers to pay back. Its share is read each time
the pool is (`lib/yield/lender.ts`). From half of the pool up, the screens say it
with the figure, before the button. When it could not be read, they leave the
figure out and speak of large lenders in general.

### What it costs

The network fee is said before each button: "up to", from a simulation of that
transaction for that account, or "about 0.07 XLM" until there is one. Beside it is
the XLM the account needs free: two fees to put in, so the money can come out
again, and three to move. Without that, putting in and moving wait. Taking money
out is offered all the same. XLM free is the balance less what the network locks,
and entries somebody else sponsors are not counted as locked.

### A move is kept from before it starts

A move is two transactions. `lib/yield/unfinished.ts` keeps it on this device just
before the first is sent, with its hash and the last moment it can go through, and
brings it up to date as each step ends. If it cannot be kept, it is not started.

| Kept step | What is known | What the screen offers |
|---|---|---|
| The first was sent | The money is in the pool or in the spending account | To look the first up |
| The first went through | The money is in the spending account | To put it in, or leave it there |
| The second was sent | It may have gone in | To look the second up |

- Opening the page looks up where a move stands (`lib/yield/lookUp.ts`), and asks
  again every 15 seconds while the network has not said.
- While one is unfinished, no other move starts, and nothing else goes into the
  same pool, from Yield or from Earn. Taking money out goes on.
- Only the move that is kept, waiting for just that deposit, can be finished, so
  two windows cannot put the same money in twice.
- A move that is not confirmed can be left only after the network was asked and
  could not say.

What went into a position is marked as not known from just before a transaction
that changes it is sent until the network confirms it (`doubtRecord` in
`lib/blendDeposits.ts`). A deposit that landed unseen is therefore never shown as
interest.

### What is checked

`lib/yield/places.ts` lists the places of each network. Every action looks its
place up there by kind, contract and asset, on the network the wallet is on, and
again before it signs. A half-done move kept on the device is offered only when
the place it was going to is on that list.

| When | What | Code |
|---|---|---|
| Before the passkey, putting in or moving | It is open in this browser; no unfinished move stands in the way; 1 to 100 USDC a deposit; the pool is active (status 0 or 1); the account holds the USDC; its XLM above the reserve covers the simulated fee now and one to take the money out again | `lib/yield/move.ts`, `open.ts`, `ready.ts` |
| Before the passkey, taking out | What the pool has free. When it is less than the position, what there is comes out and the rest stays | `lib/yield/free.ts` |
| After the passkey, just before signing | The network has not changed; the pool's status, read again; and the assembled transaction itself: one `submit` on that pool, one request, for USDC and the amount shown, from and to the spending account, with one authorisation, the account's own, that covers the deposit and no other transfer | `lib/yield/check.ts` |

Taking money out is stopped by none of the switch, the limits, the pool's status,
or a check that got no answer. An account that cannot hold USDC is let hold it
first, which locks 0.5 XLM. The screens say so before the button, and link both
transactions after.

A move takes a part when asked, since a deposit has a most. What arrives is read
from the balance, and never more than came out of the pool is put in.

### What is free

A Blend pool refuses a withdrawal that leaves its utilization, rounded up to 7
decimals, at 100% (`require_utilization_below_100` in `pool/src/pool/reserve.rs`).
So what can come out is

```text
free = supplied − ⌈borrowed × 10^7 ÷ (10^7 − 1)⌉
```

and never more than the pool's contract holds. On 22 December 2026 Fixed v2.1 had
1,895,732.43 USDC not lent out, of which 1,895,731.25 was free. A simulated
withdrawal of 0.50 less than that succeeded, and one of 1.00 more was refused
with `Error(Contract, #1207)`, `InvalidUtilRate`.

### The rate, worked out three ways

Read on 22 December 2026 between 06:50 and 07:10 UTC:

| | Fixed v2.1 | Fixed V2 |
|---|---|---|
| blend-sdk's `supplyApr`, which the screen's rate comes from | 4.98979% | 0.00052% |
| The formula above, worked out separately from `get_reserve` | 4.99012% | 0.00052% |
| How fast `b_rate` really grew over 915 seconds, as a yearly rate | 4.98942% | 0.00052% |
| Shown, compounded weekly | 5.11% | 0.00% |

### A deposit and a withdrawal, simulated

On 22 December 2026, by `simulateTransaction` on `https://mainnet.sorobanrpc.com`.
Nothing was signed or sent. The accounts are public ones that hold USDC.

| What | Ledger | Resource fee | Fee with the 0.01 XLM bid | Returned |
|---|---|---|---|---|
| `submit`: supply 5 USDC to Fixed v2.1 | 66126190 | 525602 | 625602 stroops | Positions with `supply: {1: 49230086}`: 49,230,086 bTokens at a `b_rate` of 1.01564. One authorisation, the source account's, covering `submit` and one `transfer` of 50000000 to the pool |
| `submit`: supply 5 USDC, then withdraw all of it | 66126191 | 473789 | 573789 stroops | Empty positions. The same authorisation |
| `submit`: withdraw 5 USDC, from an account with a position | 66126191 | 556127 | 656127 stroops | Its bTokens from 125824183263224 to 125824134033137. One authorisation, covering `submit` and no transfer |

### Mainnet's labels

Each is read on mainnet when it is shown (`lib/yield/labels.ts`), and its command
names a public mainnet RPC. Two differ from testnet's:

- **Who lists it.** For Fixed v2.1:
  <https://docs.blend.capital/mainnet-deployments> names the v2.1 factory
  `CACUXRNBUFV7BFPKUDLVJFQI6H7EHHNSJPOFJSCWJCYUUYMORM6C63AL`, whose
  `is_pool` answers true for the pool. The page lists no pools, and the label says
  so. For Fixed V2: Blend's `mainnet.contracts.json` in blend-utils names it
  `FixedV2`, and its factory's `is_pool` answers true.
- **Its oracle.** Both pools use `CCVTVW2CVA7JLH4ROQGP3CU4T3EXVCK66AZGSM4MUQPXAI4QHCZPOATS`,
  whose `oracles` answers one source: Reflector's
  `CAFJZQWSED6YAWZU3GWRTOCNPPCGBN32L7QV43XX5LZLFTK6JLN34DLN`. The label sets its XLM
  price beside RedStone's feed
  `CBMGLKUQZVSAIL5CPDDAWSUY7MAKXISHMOZEVLMBUWBMFGHRJSR4WYRF`. Both ids are on
  <https://developers.stellar.org/docs/data/oracles/oracle-providers>.
