# ADR 0012: Yield router: two transactions, the official vault, facts not advice

Status: accepted, on testnet. Built for mainnet, tried there with 1 USDC, and
closed to the public for now: see the [addendum](#addendum-22-december-2026-mainnet).
Since 30 December 2026 new test money goes into Blend's v2.1 pool, not into its
older one: see [the second addendum](#addendum-30-december-2026-blend-v21-on-testnet).
Date: 2026-12-18

## Decision

The yield screen (`/yield`, [docs/YIELD_ROUTER.md](../YIELD_ROUTER.md)) puts
places that pay on the same test dollar side by side. These are Blend's two
testnet lending pools and DeFindex's USDC vault, all holding Blend's test USDC.
From the spending account, the person can put money in, move it or take it out.
Four choices shape it:

1. **A move is two transactions, not a router contract.** One passkey approval,
   then everything out of one place into the spending account, then into the
   other.
2. **The vault is DeFindex's official testnet vault, not one Veil deploys.**
3. **The screen states facts and never advises.**
4. **Rates are estimates.** They come from Blend's published formula, and they
   leave out BLND rewards.

## Why

### Two transactions, not a router contract

- **Each place already takes calls from the spending account.** A Blend pool has
  `submit`, and DeFindex's vault has `deposit` and `withdraw`. Moving with these
  calls needs no new contract.
- **A router contract would be a new place for money to sit.** It would hold the
  money between the two steps. It would need the spending account's authority
  over its pool positions and vault shares. It would need its own audit, and a
  way to change it or not. Veil's perps contract is not audited
  ([ADR 0011](0011-perps.md)). One more unaudited contract in the middle of every
  move would make the screen less safe, not more.
- **What two transactions cost is atomicity.** If the second fails, the money is
  in the spending account. That is the person's own account, and nothing is
  lost. The screen says where the money is, keeps the half-done move on the
  device, and offers to finish it or leave it.
- **One approval still covers the move.** The passkey approves once. Then the
  spending account's key signs both transactions, as it signs every Earn
  transaction. The screen says "two transactions, approved with your passkey
  once" wherever it offers a move.

### The official vault, not Veil's own

- **A vault Veil deployed would make Veil the one comparing its own product.**
  Veil would choose that vault's strategies, fee and roles. The screen would then
  be ranking Veil's choices. DeFindex's own vault is a place Veil does not
  control, read the way anyone can read it.
- **Its labels say what it is.** They say who can change it: the manager can
  upgrade its code, and on 18 December one key held that role and every other
  role. They say whether its code matches DeFindex's published hashes, and how
  much of its money is in its strategy. On 18 December all of it sat idle, so its rate was 0%, and money put
  in stays idle too. The screen says so.
- **This does not reverse [DEFINDEX_EVALUATION.md](../DEFINDEX_EVALUATION.md).**
  That evaluation declined DeFindex as the vault layer for Veil's users on
  mainnet. Its reasons were a single-key manager on an upgradable vault, and a
  fee for the same Blend reserve. On testnet, with test money, the vault is one
  place among three, and those same facts are on its labels.

### Facts, not advice

- **Veil does not advise** ([frontend/docs/pages/invest.mdx](../../frontend/docs/pages/invest.mdx)).
  The screen shows rates, sizes, what is free to take out now, and the money held
  in each place. It never says where money should go.
- **The better-rate line is stated only when it is true and actionable.**
  - It appears only when another place that takes deposits pays at least 1
    percentage point more, between the two rates as the screen shows them. So
    the gap it states is always the difference of the two numbers beside it.
  - The place the money is in must have all of it free to pay out now. For the
    vault, that is its idle money and what its strategy can take back from its
    pool, since a Blend pool pays out only what it has not lent out.
  - Under 1 point, two transactions' fees and the rate's own movement can undo
    the difference. On 18 December the two pools were 0.16 points apart.
  - When the money cannot all come out, a move would fail.
  - The line names both rates and the gap, and says a move is two transactions.
    It has no button.
- **A place that cannot be read is shown as not read**, with the reason. It is
  never shown as 0 and never offered as a place to put money, and the screen
  never says that nothing of yours is in it.
- **A transaction the network did not confirm is never called failed.** It can
  still go through until its time bounds run out, so the screen says it may have
  gone through and links it. When it is a move's second transaction, the screen
  offers to check it with the network, and offers to put the money in only once
  the network says it did not go through.

### Rates are estimates

- **A pool's rate is blend-sdk's `estSupplyApy`.** That is Blend v2's
  interest-rate model at the reserve's current utilization, after the safety
  fund's share, compounded weekly. The formula is in docs/YIELD_ROUTER.md.
- **It is not a promise.** Every borrow, repayment, deposit or withdrawal moves
  it, including the person's own. BLND emissions are left out.
- **The vault's rate is a look-through.** Its strategies' pool rates are
  weighted by where its money is, less its fee. All of its money idle is 0.

## What it does not do

- **No automatic moves**, no rebalancing, no alerts.
- **No BLND rewards**, counted or claimed.
- **One group, on testnet.** Spectra is shown greyed: its own list of deployed contracts names its router for Stellar mainnet only, and on testnet that id is not found.
- **No collateral or borrowing.** Money put into a pool is a supply position only.
- **Not atomic.** See above.

## Built

On 18 December 2026, on testnet, in the web wallet:

- **The screen:** `frontend/wallet/app/yield/page.tsx`, with `components/yield/`
  and `hooks/useYield.ts`.
- **The reads and the transactions:** `lib/yield/` and `lib/defindex.ts`.
- **The tests:** `components/__tests__/YieldScreen.test.tsx`, `components/__tests__/yieldPlant.test.tsx` and `lib/__tests__/yield*.test.ts`.
- **What the screen shows first:** what a user needs (each rate, yours in each
  place, and the total beside a plant that grows with it). The labels and the
  rate note are folded under **How Veil knows**; [YIELD_ROUTER.md](../YIELD_ROUTER.md)
  says where everything is.
- **The live run:** six transactions on testnet on 18 December 2026, through the
  screen's own code with the testnet deployer as the spending account: test USDC
  bought, put into the vault, moved to TestnetV2 and withdrawn. They are listed in
  docs/YIELD_ROUTER.md under "Live runs".

## Audit status

The screen calls Blend's and DeFindex's contracts as they are deployed. Their
labels link the published audit reports. Veil has not matched those reports to
the code these testnet contracts run. Veil adds no contract.

## Addendum, 22 December 2026: mainnet

- Mainnet uses two places: Blend's Fixed v2.1 pool, for deposits, and Fixed V2,
  only to take money out of or move it from. The DeFindex vault stays testnet
  only: DeFindex publishes no USDC vault on mainnet, and
  [the evaluation](../DEFINDEX_EVALUATION.md) stands. Spectra and the test-USDC
  swap are not on mainnet.
- There is still no router contract. Each transaction is checked once more, as it
  will be signed, on the device (`lib/yield/check.ts`).
- It is closed to the public for now. The owner tested it with real money on 22
  December 2026, with 1 USDC in and out again. Not tried with real money: taking
  out a part, a move out of Fixed V2, a deposit from Earn, and any amount above 1
  USDC. A deposit is 1 to 100 USDC while it is new.
- One line opens and closes putting in and moving (`MAINNET_OPEN_TO_ALL` in
  `lib/yield/openToAll.ts`), in every page loaded after a change to it is
  published. A page that is already open keeps the line it was loaded with until
  it is loaded again, and a browser that asked to try it can put money in
  whatever the line says. Taking money out never depends on it.
- With one place to put money, the mainnet screen compares nothing. It says what
  the pool pays now, and what can happen to the money, above the button. Money in
  Fixed V2 gets one line and one button to move it.
- Earn follows Yield on mainnet: the same switch, limits, pool and checks, through
  the same code. While it is closed, Earn takes no new deposits and still pays out.
- A move is kept on the device from before its first transaction is sent. While it
  is unfinished no other starts, and nothing else goes into the same pool. This
  holds on testnet too.
- One lender holds most of Fixed v2.1. Its share is read with the pool, and said
  before the button from half of the pool up.
- A pool that could not be read is named, with a way to try again. The network fee
  and the XLM needed are said before each button.

What is checked, the simulations and the rate check are in
[YIELD_ROUTER.md](../YIELD_ROUTER.md#mainnet).

## Addendum, 30 December 2026: Blend v2.1 on testnet

- New test money goes into Testnet v2.1, on Blend's v2.1 factory and backstop, as
  it goes into Fixed v2.1 on mainnet. TestnetV2, on the older v2 ones, is now only
  to take money out of or move it from, as Fixed V2 is on mainnet.
- It uses the rule mainnet already had (`takeOutOnly` in `lib/yield/places.ts`), so
  the two networks work alike. TestnetV2 is shown to a spending account with money
  in it, or when it could not be read. `lib/yield/move.ts` refuses to put money
  into it before the passkey, whatever the screen shows.
- DeFindex's vault stays a place to put test money. Its one strategy lends to
  TestnetV2, which is DeFindex's choice and not Veil's, so the screen says so under
  the vault's name.
- The run of 18 December moved money into TestnetV2, which took deposits then. The
  run of 30 December goes into Testnet v2.1. Both are in
  [YIELD_ROUTER.md](../YIELD_ROUTER.md#live-runs).
