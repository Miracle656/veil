# Veil

[![CI](https://github.com/Miracle656/veil/actions/workflows/ci.yml/badge.svg)](https://github.com/Miracle656/veil/actions/workflows/ci.yml)
[![DeFi contracts CI](https://github.com/Miracle656/veil/actions/workflows/contracts-defi.yml/badge.svg)](https://github.com/Miracle656/veil/actions/workflows/contracts-defi.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

Veil is a Stellar wallet you open with a passkey: the face, fingerprint or PIN that already
unlocks your phone or laptop. There is no seed phrase to write down. A smart account on Stellar
checks the passkey's signature, on chain.

It is for people who want to hold and send digital dollars without learning crypto first, for
small shops that want to know which customer paid, and for anybody who lets an AI agent spend for
them, up to a limit. It runs on the web at [app.useveilapp.xyz](https://app.useveilapp.xyz) and as
an Android app. Since 12 October 2026 at least 29 accounts, our own and our testers' among them,
have [used it with real money](#real-use).

**New for Stellar Hacks: Full Orbit:** nine ideas, built from 14 December 2026 on. Three to see
first:

- **[An AI agent on a limit](#agent-wallet-with-real-limits).** Ask Claude for lunch and a book.
  It buys the lunch. The wallet contract refuses the book, because that shop is not on your list.
  [Try it with test money](https://app.useveilapp.xyz/agent-limits).
- **[A price guard](#price-guard), live on Stellar mainnet.** It reads three oracles and gives a
  price only when at least two agree. Nobody can change it, us included.
  [See what the three say now](https://app.useveilapp.xyz/defi/perps), under "One price from
  three oracles".
- **[An address for each customer](#deposit-addresses),** on your own wallet. The list says who
  paid, and nobody else holds the money.
  [Pay one with test money](https://app.useveilapp.xyz/pay/WBHAKQDDK3FBOHL7BUK7QNGCUOOASQBZZVT25AAI642TP6GPZAE62QS563TXEHXCMODGK?n=testnet&asset=XLM&for=A+try+from+the+README&from=6521135),
  with no wallet at all.

[Check it in five minutes](#check-it-in-five-minutes), read [what we built](#built-for-full-orbit),
[run it yourself](#how-to-run), or [watch the film](https://youtu.be/GarsQk0y5vw) (1:48). What Veil
had before 14 December 2026 is listed apart, under [Before the hackathon](#before-the-hackathon),
and is not part of the entry.

**Why.** Of 643 people in a [2025 survey](https://hcirxiv.org/2025.chi.126/), all of
whom had invested in crypto, only 43% recognised a seed phrase. Of 11,000 people in
ten countries in [another](https://fidoalliance.org/fido-alliance-reports-accelerating-global-passkey-adoption-on-world-passkey-day-2026),
75% already had a passkey on at least one account. And in February 2026 one faked price, from a
single oracle, let an attacker
[drain more than $10 million](https://blocksec.com/blog/yieldblox-dao-incident-on-stellar-oracle-misconfiguration-enabled-a-10m-drain)
from a lending pool on Stellar. Veil opens with a passkey, and its price guard gives a price only
when at least two oracles agree. It covers five coins, and the one in that attack is not among them.

![Agent limits: the wallet refuses a purchase that would pass the agent's daily limit of 3 XLM](docs/images/agent-limits.png)

| Perps | Yield | Deposit addresses |
|---|---|---|
| ![Perps: the Bitcoin market, priced by the guard while three of three oracles agree](docs/images/perps.png) | ![Yield: 40 test dollars lent through Blend v2.1, at an estimated 3.13% a year](docs/images/yield.png) | ![Deposit addresses: one for each customer, and the one that was paid says so](docs/images/deposit-addresses.png) |

Four of the pages below, with test money, on 30 December 2026. The large one is Agent limits.

## Check it in five minutes

| Do this | It needs | You see |
|---|---|---|
| Open [the introduction to Perps](https://app.useveilapp.xyz/defi/perps) and scroll to "One price from three oracles" | Nothing | What Reflector, RedStone and Chainlink each say XLM costs now, and the price a trade would use |
| Open [this pay page](https://app.useveilapp.xyz/pay/WBHAKQDDK3FBOHL7BUK7QNGCUOOASQBZZVT25AAI642TP6GPZAE62QS563TXEHXCMODGK?n=testnet&asset=XLM&for=A+try+from+the+README&from=6521135) and press **Pay with test money** | Nothing | In about 15 seconds, "Your test payment came in". The address is one of many on a single wallet |
| Run `node scripts/check-full-orbit.mjs` in a copy of this repository | Node.js 20.9 or later, no key, nothing to install | Every transaction named below found on the ledger, each contract's bytecode compared with this repository, and the price guard answering on mainnet |
| Run `npm install` and `npm run demo` in `frontend/wallet` | Node.js 20.9 or later, and Chrome | A browser with a software passkey goes through perps, yield, agent limits, deposit addresses, the v2 wallet and pay per use on the live site, each with a new wallet. Every transaction it makes is then looked up on Stellar. About two minutes. GitHub [runs it](https://github.com/Miracle656/veil/actions/workflows/live-demo.yml) every morning |
| Open [Agent limits](https://app.useveilapp.xyz/agent-limits). Press **Make a test passkey**, **Create the test wallet**, **Give the agent its key**, **Get me lunch and something to read** and **Ask** | A passkey that [supports PRF](#how-to-run) | It buys at the shop on its list, and the wallet contract refuses the others |

| The rules ask | Where the answer is |
|---|---|
| Does it build, run and do what the README says? | The steps above, [How to run](#how-to-run), and **Not done** at the end of each idea |
| Is it new for Stellar, or a real twist on a known idea? | [Price guard](#price-guard): one price from three oracles, or none, on mainnet, for any contract to read. [Deposit addresses](#deposit-addresses): one for each customer, on the person's own wallet. Smart wallets, agent limits and perps were on Stellar before us |
| Who is it for, and would they use it? | People who hold and send digital dollars. [At least 29 accounts](#real-use), our own and our testers' among them, have used it with real money |
| Would another developer trust it and build on it? | [Tests](#tests), builds that [anybody can repeat](#name-it-and-prove-it), and [design records](docs/adr). None of it is audited: the [last audit](SECURITY.md#audit-status) was in September |

## How it works

```mermaid
flowchart LR
    You(["You, with a passkey"]) --> App["Veil<br/>web or Android"]
    App --> Contract
    App --> Spending
    subgraph Wallet["Your wallet, on Stellar"]
        Contract["Wallet contract C…<br/>checks the passkey on chain"]
        Spending["Spending account G…<br/>everyday money, network fees"]
    end
    Base["USDC on Base"] -- "Circle's CCTP" --> Wallet
    Spending --> Perps["Perps markets"]
    Perps --> Guard["Price guard"]
    Guard --> Oracles["Reflector, RedStone,<br/>Chainlink"]
    Spending --> Yield["Blend v2.1 pool,<br/>DeFindex vault"]
    Agent(["An AI agent, with its own key"]) --> V2["v2 wallet C…<br/>daily limit, list of shops"]
    V2 -- "x402" --> Shops["Shops"]
```

**One passkey, two accounts.** A Veil wallet is two accounts on Stellar:

- The **wallet contract** (`C…`) is a Soroban smart account. It checks the passkey's
  signature itself, on chain. It is set up the first time something needs it.
- The **spending account** (`G…`) is an ordinary Stellar account, for everyday money and
  network fees. Its key is made on your device and stays there. Your passkey approves each
  payment before that key signs it.

**Who pays the network's fees.** With real money the wallet needs a little XLM, except to receive
USDC from Base: Veil pays for that. On testnet Veil also pays the fees of its new v2 wallets, so
their owners need no XLM.

**When you press a button,** the page builds the transaction and shows you the amounts.
Where a contract is called, it first asks Stellar what the call would do, which is free
and sends nothing. You approve with your passkey, the signed transaction goes to Stellar,
and the screen links it.

**Which contracts are ours.** We wrote the price guard, the perps market and the agent's
list of shops for this hackathon. The wallet contract and the v2 wallet are ours too, from
before it, and v2 is built on OpenZeppelin's smart accounts. The rest are other teams'
contracts on Stellar: Blend, DeFindex, Soroswap, Circle's CCTP and the Stellar Registry.

**What Veil's server does.** It never has your keys. For the ideas below it pays the fees
of v2 wallets, pays the Stellar fee that delivers USDC from another chain, runs the paid
API and the stand-in shops and settles their x402 payments, and asks Claude which shops
fit the agent's errand. Its settings are under [How to run](#how-to-run).

## Built for Full Orbit

Everything in this section was built from 14 December 2026 on, runs on Stellar
testnet unless it says mainnet, and is merged into `main`, except the Android
app's newest code, which is on [its own branch](#repository-map). Each idea gives
what to try, the proof on chain, the code, the pull requests and what is not done.

**Try it, on the live site.** You need a browser with a passkey, and no wallet or money first.

*An agent on a limit, in about a minute.* Open
[app.useveilapp.xyz/agent-limits](https://app.useveilapp.xyz/agent-limits). Press **Make a test
passkey**, **Create the test wallet**, and **Give the agent its key**. Then press **Get me lunch and
something to read** and **Ask**. Claude buys lunch at the Cafe, and the wallet refuses the Bookshop,
which is not on your list. The passkey has to [support PRF](#how-to-run): one kept in Google
Password Manager does, and one in Apple's Passwords app on macOS 15, iOS 18 or later.

*A trade priced by three oracles.*

1. Open [app.useveilapp.xyz/perps](https://app.useveilapp.xyz/perps) and press
   **Try it with test money**. That switches this browser to Stellar's testnet.
2. Press **Create wallet** and approve it with your passkey. You come back to
   Perps with a new wallet, which testnet's Friendbot fills with 10,000 XLM.
   With a Veil wallet on mainnet already, you unlock instead, and that wallet
   stays as it is.
3. Press **Get 10 test USDC**, open a position, and close it.

[/yield](https://app.useveilapp.xyz/yield) and
[/receive/addresses](https://app.useveilapp.xyz/receive/addresses) begin the same way. On the
second, **Try it with test money** is below the example. "Testnet" at
the top of every page leads back to mainnet. Veil's server pays for what the agent buys, for
`/pay-per-use` and for deliveries from another chain. If it is ever down, [run it
yourself](#how-to-run).

The tools sit behind a small **Basic | DeFi** switch at the top of the wallet
([#1598](https://github.com/Miracle656/veil/pull/1598)), and the links here open them directly.
"Show me around" on most of them starts a short tour. Stocks, which we have not built, says "Not
built yet" there. The Android app has the same tools: its newest code is on the
[`feat/android-app`](https://github.com/Miracle656/veil/tree/feat/android-app) branch, not on `main`.

| Idea, as named on the Ideas tab | Level | Where it stands | Try it |
|---|---|---|---|
| [Agent wallet with real limits](#agent-wallet-with-real-limits) | Medium | Done over x402 (not MPP), on testnet | [/agent-limits](https://app.useveilapp.xyz/agent-limits) |
| [Price guard](#price-guard) | Mild | Done, and live on Stellar mainnet | [Its readings for XLM](https://app.useveilapp.xyz/defi/perps), or one read from the terminal |
| [One contract, a million deposit addresses](#deposit-addresses) | Spicy | Done, with test money and with real money: a wallet hands out an address for each customer or invoice, and says which one was paid. The one contract is the person's own wallet, so Veil holds nobody's money. With real money the addresses stand on the wallet's spending account | [/receive/addresses](https://app.useveilapp.xyz/receive/addresses) |
| [A market Stellar lacks](#perps-priced-by-the-price-guard) | Wild | Perps on XLM, BTC and ETH, priced by the guard, on testnet. Other perps already run on Stellar mainnet | [/perps](https://app.useveilapp.xyz/perps) |
| [Deposit from any chain](#deposit-from-any-chain) | Mild | Done, from Base Sepolia to Stellar testnet. On mainnet too, from Base alone, tried with real money on 22 December 2026, and open while the server has its mainnet delivery key and enough XLM to deliver | [/receive/other-chain](https://app.useveilapp.xyz/receive/other-chain), once the trade above has made you a test wallet |
| [Yield router](#yield-router) | Medium | Done on testnet, with Blend's v2.1 lending pool and a DeFindex vault. Built for mainnet too, and closed to the public there for now | [/yield](https://app.useveilapp.xyz/yield) |
| [No seed phrase, no fees](#no-seed-phrase-no-fees) | Mild | Done for Veil's v2 wallet, on testnet | [/v2-test](https://app.useveilapp.xyz/v2-test), steps 1 to 3 |
| [Paid API, your choice of dollar](#paid-api-your-choice-of-dollar) | Mild | Done with EURC, on testnet | [/pay-per-use](https://app.useveilapp.xyz/pay-per-use) |
| [Name it and prove it](#name-it-and-prove-it) | Mild | Done for the price guard, with a SEP-55 build attestation, and for the perps markets | `contracts-defi/scripts/verify.sh` |

Not entered: the [quantum-safe account](#quantum-safe-account-not-entered), which Veil had before
14 December. [The other seven](#not-started) are not started.

**What was there already, and what ours adds,** as of 30 December 2026:

- **Agent wallet.** Smart accounts with a spending limit
  [exist](https://docs.openzeppelin.com/stellar-contracts/accounts/agent-wallet), and Veil's is built
  on them. We added a contract that holds the list of shops, an assistant that is not told the
  limits, so that every refusal is the wallet contract's own, and a facilitator that settles the payments the
  reference one [refuses](https://github.com/x402-foundation/x402/issues/3764).
- **Price guard.** Other contracts on mainnet combine oracles:
  [Alula's](https://stellar.expert/explorer/public/contract/CBZDQPVYDAQ25YBHC6NI4BWGMUAUODSAD57XCCSX4R6UUW7XL7FR7VWW),
  [Templar's](https://stellar.expert/explorer/public/contract/CBTCHY4LFA5K3SDCOSUCZWO6VNKL4M7WRVXSRCXGVJGEZTX4D3DGGI4X) and
  [XOXNO's](https://stellar.expert/explorer/public/contract/CBGUF2G2Q7HCVCWYISDXBHPVBGMYNXA7PG2VET66YBZX6IKOOV27NSMV).
  Each has an admin or an owner who can change it. Ours has none: three oracles, two must agree, and
  that stays so.
- **Deposit addresses.** The addresses of a contract (`W…`) came with Protocol 30. Ours belong to the
  person's own wallet, so no vault is deployed and nobody else holds the money.
- **Deposit from any chain.** Circle's CCTP moves the dollars. With Veil the wallet that receives them
  needs no XLM.
- **Perps.** On Stellar already, from a passkey wallet too. Ours adds the price: nothing trades unless
  two oracles agree.

**To check it on chain,** run `node scripts/check-full-orbit.mjs`, or open the transactions under
**Proof** in each idea below.
Veil's contracts behind these ideas are listed in
[Testnet contracts and accounts](#testnet-contracts-and-accounts) and
[Live on Stellar mainnet](#live-on-stellar-mainnet). Blend's pool and DeFindex's vault
are under [Yield router](#yield-router).

**The live site, followed step by step on 30 December 2026,** with a new wallet each time:
a perps position [opened](https://stellar.expert/explorer/testnet/tx/db8fe4002342123dddfd97ac15f3c981a371f5cd1b6d54d2350859f462a46888) and
[closed](https://stellar.expert/explorer/testnet/tx/6e7e85ce642628036e768ed6dd889bde50dcb9b4ef2b4f1a42df58bd2bc6440b); an agent's
[purchase over x402](https://stellar.expert/explorer/testnet/tx/a5d58d2911da9c4f1be07f181837a6410f19cc9c411c2c0850122066096d090b),
its fee paid by Veil, and two more that its wallet refused, at a shop off the list and past
the daily limit; Veil's assistant, asked to "get me lunch and something to read", buying
[lunch](https://stellar.expert/explorer/testnet/tx/d68eaede0491bac6209583b6d25da5fe94cf751fd571cc519f4f16985548a8bf) and
[a book](https://stellar.expert/explorer/testnet/tx/4e8526ad1d3b5e59591bfc3d1d556534b9eecc2d8ecda173b34ebc4cfc125f56); and a deposit address
[paid](https://stellar.expert/explorer/testnet/tx/5a86fc3cb57641efe42f49954c67997001619c68cb1414f771e56443ece1d9b3) 11 seconds
after the press.

### Price guard

A small contract, [`contracts-defi/price-guard`](contracts-defi/price-guard/src/lib.rs),
that speaks SEP-40, so a lending app can read it wherever it would read one
oracle. For each asset it reads two or three oracles live (Reflector, RedStone
and Chainlink on testnet), sets aside readings that are stale or too far from
the rest, and answers with the median when more than half agree, or with the
mean when its two sources agree. With fewer than two fresh readings it gives no
price at all. Its sources are fixed when it is deployed, and it has no admin.

**Who needs it.** Lending pools. A Blend pool reads one SEP-40 oracle, chosen when the pool is made
and [never changed](https://docs.blend.capital/pool-creators/selecting-an-oracle). In February 2026
such a pool, YieldBlox's, lost
[more than $10 million](https://blocksec.com/blog/yieldblox-dao-incident-on-stellar-oracle-misconfiguration-enabled-a-10m-drain)
because its oracle passed on a price that an attacker had faked. The guard answers the two calls that
a Blend pool makes, `lastprice` and `decimals`, for XLM, USDC and EURC. It does not price USTRY, the
token of that attack, and no pool uses it yet.

**On mainnet.** Version 0.4.0 has run on Stellar mainnet since 19 December, as
[`CAL4YMA6R5H5BJDJEKESMOW3TYNH2AJRCEV3OHUBYOCW2YQ26YGJIOBJ`](https://stellar.expert/explorer/public/contract/CAL4YMA6R5H5BJDJEKESMOW3TYNH2AJRCEV3OHUBYOCW2YQ26YGJIOBJ),
deployed in
[`dad56af3c575cfa48f906a6881721c9ca29b9122f454d46d009580e78e4ea395`](https://stellar.expert/explorer/public/tx/dad56af3c575cfa48f906a6881721c9ca29b9122f454d46d009580e78e4ea395).
It reads Reflector, RedStone and Chainlink for XLM, USDC, EURC, BTC and ETH,
three sources each ([`mainnet-feeds.json`](contracts-defi/scripts/mainnet-feeds.json)),
and on deployment it accepted all five, each from three fresh readings. It is
named `veil-price-guard` in the mainnet Stellar Registry, and
`scripts/verify.sh mainnet` ends in "All match". Nothing in Veil reads it yet;
the perps markets stay on testnet. To read it, with no account and nothing sent:

```bash
stellar contract invoke --rpc-url https://mainnet.sorobanrpc.com \
  --network-passphrase "Public Global Stellar Network ; September 2015" \
  --source GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF --send=no \
  --id CAL4YMA6R5H5BJDJEKESMOW3TYNH2AJRCEV3OHUBYOCW2YQ26YGJIOBJ \
  -- inspect --asset '{"Other":"BTC"}'
```

**In your own contract** it is one SEP-40 call. This is all it takes with `soroban-sdk` 30, and
the [perps market](contracts-defi/perps/src/lib.rs) reads it the same way:

```rust
use soroban_sdk::{contractclient, contracttype, symbol_short, Address, Env, Symbol};

#[contracttype]
pub enum Asset { Stellar(Address), Other(Symbol) }

#[contracttype]
pub struct PriceData { pub price: i128, pub timestamp: u64 }

#[contractclient(name = "GuardClient")]
pub trait Guard {
    fn lastprice(env: Env, asset: Asset) -> Option<PriceData>;
}

// US dollars with 14 decimals. None when the oracles disagree or are out of date: do not trade.
let btc = GuardClient::new(&env, &guard).lastprice(&Asset::Other(symbol_short!("BTC")));
```

On testnet it prices XLM, USDC, EURC, BTC and ETH.

**Try it.** A read is a simulation: it is free, and nothing is sent.

```bash
stellar keys generate judge --network testnet --fund   # or use any testnet identity you have
stellar contract invoke --network testnet --source judge \
  --id CAPZZTJ7X76JX4MOBT64UROAM4G4T5MASW33EBOWUP4OMYR7AL4PGR4M \
  -- inspect --asset '{"Stellar":"CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"}'
```

It prints each oracle's reading for XLM, the guard's price, and its verdict,
such as `"verdict":"Accepted"`. Prices are in US dollars with 14 decimals, so
`11868885656126` is $0.1187. The readings come in the order of the asset's
sources in `testnet-feeds.json`: Reflector, RedStone, then Chainlink. For USDC, use
`CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`; for EURC,
`CCUUDM434BMZMYWYDITHFXHDMIVTGGD6T2I5UKNX5BSLXLW7HVR4MCGZ`, which has two
sources, Reflector and Chainlink. For BTC and ETH, use `{"Other":"BTC"}` and
`{"Other":"ETH"}`; their RedStone reading comes from RedStone's own contract
for each asset. The refusals, such
as a wild feed being outvoted or no two feeds agreeing, are covered by
`cargo test` in `contracts-defi/`.

**Proof.** The guard, version 0.4.0,
[`CAPZZTJ7X76JX4MOBT64UROAM4G4T5MASW33EBOWUP4OMYR7AL4PGR4M`](https://stellar.expert/explorer/testnet/contract/CAPZZTJ7X76JX4MOBT64UROAM4G4T5MASW33EBOWUP4OMYR7AL4PGR4M),
deployed on 19 December in
[`f95950fc070dc4d3b1b0065b2073e5ccecc4556661969cb1eb10c028ecabcab1`](https://stellar.expert/explorer/testnet/tx/f95950fc070dc4d3b1b0065b2073e5ccecc4556661969cb1eb10c028ecabcab1),
from the build that CI attests ([Name it and prove it](#name-it-and-prove-it)).
It asks Chainlink for its full 18 decimals, so Chainlink cannot drop out by
no longer serving a lower precision, and it answered exactly as 0.3.0 for all
five assets.

<details>
<summary>Earlier versions, all still on testnet</summary>

Version 0.3.0,
[`CANIGO3GGLPI2M4QKTLII65ZDZUM2VNQY2XXANZBRFGNHVCGXL2U5C55`](https://stellar.expert/explorer/testnet/contract/CANIGO3GGLPI2M4QKTLII65ZDZUM2VNQY2XXANZBRFGNHVCGXL2U5C55),
deployed on 18 December in
[`206088fbae018db84d8a7585d67192ea2491bc099abb35d0d057d512a3af4ddf`](https://stellar.expert/explorer/testnet/tx/206088fbae018db84d8a7585d67192ea2491bc099abb35d0d057d512a3af4ddf),
added BTC and ETH, and still prices the BTC and ETH markets, which read it for
good. The 17 December guard, [`CB4TJLB5S2HZPTCNKKMEKW2IXFIWHMBY6EHR7HD2AJHDUT7QZGE54PYD`](https://stellar.expert/explorer/testnet/contract/CB4TJLB5S2HZPTCNKKMEKW2IXFIWHMBY6EHR7HD2AJHDUT7QZGE54PYD),
deployed in [`ba4b0068bf2a0a8cbf02aabc7cba9a32b3929e7acb86a9e5b1badb5e426aac92`](https://stellar.expert/explorer/testnet/tx/ba4b0068bf2a0a8cbf02aabc7cba9a32b3929e7acb86a9e5b1badb5e426aac92),
reads XLM, USDC and EURC, and still prices the XLM market, which reads it for good.
The first guard, [`CDZZ23UU32XXYBBHALJFZ2DVNLMDJ4XFNMTNROXNYTOYYR75KO7NIGC5`](https://stellar.expert/explorer/testnet/contract/CDZZ23UU32XXYBBHALJFZ2DVNLMDJ4XFNMTNROXNYTOYYR75KO7NIGC5), deployed on 16 December in
[`0da56ddec3a238cbb8ddd544e7c8db5492120cdd7a876f93d32619bfaa31427f`](https://stellar.expert/explorer/testnet/tx/0da56ddec3a238cbb8ddd544e7c8db5492120cdd7a876f93d32619bfaa31427f),
is the 17 December one built without SEP-55 metadata, and still answers.

</details>

The sources are listed in [`testnet-feeds.json`](contracts-defi/scripts/testnet-feeds.json),
and the design and limits in [ADR 0010](docs/adr/0010-price-guard.md).

**Pull requests.** [#1602](https://github.com/Miracle656/veil/pull/1602), merged 17 December, and
[#1615](https://github.com/Miracle656/veil/pull/1615), which deployed it again from the attested build, and
[#1622](https://github.com/Miracle656/veil/pull/1622), which added BTC and ETH,
[#1626](https://github.com/Miracle656/veil/pull/1626), which prepared mainnet, and
[#1627](https://github.com/Miracle656/veil/pull/1627), version 0.4.0, deployed on mainnet.

**Not done.** A screen for the guard's USDC and EURC prices. Its readings for
XLM, BTC and ETH show on [the perps screen](#perps-priced-by-the-price-guard),
beside each market it prices. The guard is not audited. It holds no money.

### Deposit from any chain

[`/receive/other-chain`](frontend/wallet/app/receive/other-chain), linked from
Receive (on mainnet only while Veil delivers there) and from Cross-chain in the
DeFi panel. Connect an EVM wallet such
as MetaMask and send USDC from Base Sepolia through Circle's CCTP. Circle burns
it there. Veil brings Circle's attestation to Stellar and pays the Stellar fee,
so the wallet needs no XLM, and Circle's forwarder contract pays the wallet in
that same transaction, so Veil never holds the USDC. A transfer sent some other
way can be pasted in by its hash and delivered.

**Try it.** Be on testnet: a local run starts there, and on the live site
[Perps](https://app.useveilapp.xyz/perps) or Settings switches to it. Without a
wallet, the page has you make one first. To send, you need an EVM wallet on Base
Sepolia holding test USDC ([faucet.circle.com](https://faucet.circle.com)) and
a little Base Sepolia ETH for gas. Without them, paste
`0x7349296eb332d0f83d78ddf58978609ec8659690c9e495d13263290be402fe27` into
"Sent it, but it isn't here?", under "I have the transaction instead". That is
an earlier 15 USDC transfer, so the page answers that it was already delivered:
15.000001 USDC to `GAQMLQ…2JDYLG`.

**Proof.** Two live deposits on 17 December. Each sent 1 USDC from Base Sepolia
and delivered 0.99987 USDC on Stellar; Circle kept 0.00013 as its fee.

- From the terminal, burned on Base Sepolia in
  [`0x9d8df60884413127594a03d981758e86e287a89217f39f88ea4d1d428d47664f`](https://sepolia.basescan.org/tx/0x9d8df60884413127594a03d981758e86e287a89217f39f88ea4d1d428d47664f)
  and delivered on Stellar 15 seconds after it was sent, in
  [`2ff4f699cc6a089cf0f44a45123976a1801162bf152c127b6a1a880986abf595`](https://stellar.expert/explorer/testnet/tx/2ff4f699cc6a089cf0f44a45123976a1801162bf152c127b6a1a880986abf595).
- Through the page, burned in
  [`0x494e991861a1da6f91ca29f00bacc17bc284a0a7691002a3b202730b2ec9c457`](https://sepolia.basescan.org/tx/0x494e991861a1da6f91ca29f00bacc17bc284a0a7691002a3b202730b2ec9c457)
  and delivered 25 seconds after pressing Send, 13 of them after the burn, in
  [`27026a792f0573c50569055cc81939eb4d8ce4618c4948b237add2f88ce03261`](https://stellar.expert/explorer/testnet/tx/27026a792f0573c50569055cc81939eb4d8ce4618c4948b237add2f88ce03261).

Veil's delivery account, which paid both Stellar fees, is
[`GBUJ3VEVGKXFRZ6RXKFMU3D2EJHJ7YE4XXUEIWBXDEHPC7P2XEOO5OLH`](https://stellar.expert/explorer/testnet/account/GBUJ3VEVGKXFRZ6RXKFMU3D2EJHJ7YE4XXUEIWBXDEHPC7P2XEOO5OLH).
Every step is in [CCTP_DEPOSIT.md](docs/CCTP_DEPOSIT.md).

**Code.** [`lib/cctp.ts`](frontend/wallet/lib/cctp.ts),
[`lib/cctpDeposit.ts`](frontend/wallet/lib/cctpDeposit.ts) and the delivery route,
[`app/api/cctp/deliver`](frontend/wallet/app/api/cctp/deliver).

**Pull requests.** [#1606](https://github.com/Miracle656/veil/pull/1606) (the page),
[#1608](https://github.com/Miracle656/veil/pull/1608) (the proof) and
[#1609](https://github.com/Miracle656/veil/pull/1609) (the Cross-chain tile),
merged 17 December.

**On mainnet.** Tried with real money on 22 December 2026, through the live page:
1 USDC from Base reached a Veil wallet in 12 seconds, and a second one a spending
account in 14 seconds. Those transactions lead to the owner's own wallet, so they
are not listed: the proof to check is the two testnet deposits above. The page is open
on mainnet while the server has its own mainnet delivery key and the delivery
account holds at least 5 XLM. It starts with Base alone. Eight more chains
are built in. The owner opens them one at a time with a setting
(`CCTP_MAINNET_CHAINS`), makes one real transfer of 1 USDC from each straight
after, and takes it out again if that fails. It works only at
https://app.useveilapp.xyz, takes 1 to 100 USDC a
transfer, pays at most 0.2 XLM for a delivery, and reads each burn back before
the EVM wallet is asked to sign it. It delivers only for Veil wallets that are on
Stellar with Veil's own settings. A deposit goes to the wallet's spending account
(G…), which Send, Swap and Pay use, when that account takes Circle's USDC and its
key can be had again: from the passkey or, in a wallet opened again with its optional
paper backup, from that. Otherwise it goes to the wallet's own address (C…). A new
wallet is set up there first, and Veil pays for it, at most 0.15 XLM. The setup and the test plan are in
[CCTP_DEPOSIT.md](docs/CCTP_DEPOSIT.md#mainnet).

**Not done.** A real Standard transfer and a deposit to a brand-new wallet on
mainnet, and real transfers from any chain but Base and Base Sepolia. On the Android
app, Other chains brings in USDC that was sent from a computer.

### No seed phrase, no fees

**Before the hackathon,** Veil already signed people up with a passkey, and paid
some of their fees, for its v1 wallet. It also had a quantum-ready v2 wallet on
OpenZeppelin's smart accounts, which needs both a passkey and an ML-DSA-65 key
to sign ([#1571](https://github.com/Miracle656/veil/pull/1571), 8 December),
and a page to test it, `/v2-test` ([#1575](https://github.com/Miracle656/veil/pull/1575),
9 December).

**New: Veil's fee payer for v2 wallets.** [`/api/v2/relay`](frontend/wallet/app/api/v2/relay)
submits a v2 wallet's transactions and pays their fees, from creating the
wallet on, so its owner never needs XLM for fees. It pays only for a v2
wallet's own calls: creating it, changing its signers, allowances or list of
recipients, and transfers of XLM, USDC or EURC that the wallet signs. It
refuses any other contract, and anything that would use its own signature for
more than the fee.

**Try it.** On `/v2-test`, make a test passkey and run steps 1 to 3. Step 2
creates a wallet and step 3 pays from it. Each shows its network fee as paid by
Veil, and the wallet's balance goes down by exactly what it sent.

**Proof** (16 December). A wallet created in
[`58b660325c088c53a36d445ef5affe8cb83d0988d4c242cc61fefedc80edfee3`](https://stellar.expert/explorer/testnet/tx/58b660325c088c53a36d445ef5affe8cb83d0988d4c242cc61fefedc80edfee3),
and its payment of 1 XLM,
[`736242806f6d9c486107817313ad99837cf9bef560ccbf8204098101fe7dbfe8`](https://stellar.expert/explorer/testnet/tx/736242806f6d9c486107817313ad99837cf9bef560ccbf8204098101fe7dbfe8).
In both, the account that paid the fee is Veil's fee payer,
[`GAFKJMDQKILSZXEPPGEIYRV4ZX6HJ6VGNSTB4GN4GFFJLULWXZNBQKGV`](https://stellar.expert/explorer/testnet/account/GAFKJMDQKILSZXEPPGEIYRV4ZX6HJ6VGNSTB4GN4GFFJLULWXZNBQKGV),
not the wallet. The refusals were tried against testnet too; see
[V2_FEE_RELAY.md](docs/V2_FEE_RELAY.md).

**Code.** [`lib/v2/relayPolicy.ts`](frontend/wallet/lib/v2/relayPolicy.ts) decides
what is paid for; [`lib/v2/relay.ts`](frontend/wallet/lib/v2/relay.ts) and
[`lib/v2/feePayer.ts`](frontend/wallet/lib/v2/feePayer.ts) submit and pay.

**Pull request.** [#1605](https://github.com/Miracle656/veil/pull/1605), merged 17 December.

**Not done.** Veil's main sign-up still makes v1 wallets. v2 wallets, and this
fee payer, are on testnet only.

### Paid API, your choice of dollar

**Before the hackathon,** Veil's wallet could pay x402 APIs in USDC, with a demo
API and a page to try it, `/pay-per-use`
([#1530](https://github.com/Miracle656/veil/pull/1530) and
[#1531](https://github.com/Miracle656/veil/pull/1531), 29 November).

**New:** the demo API also takes EURC. Its price is set in US dollars and
converted at the euro rate from Veil's price guard, so it takes EURC only while
the guard's oracles agree. When they don't, it asks for USDC alone.

**Try it.** Open `/pay-per-use`, on the live site press "Try it with test money",
make a wallet if you have none, and choose "EURC (euros)". The wallet's spending account needs an EURC trustline, which the page
offers to add, and test EURC from [faucet.circle.com](https://faucet.circle.com)
(Stellar Testnet). Testnet has no market that sells EURC.

**Proof.**
[`59f52ff19018727e7d5c68f24e7ffdf6bc1080a6b01e8752b0d28400eb29b479`](https://stellar.expert/explorer/testnet/tx/59f52ff19018727e7d5c68f24e7ffdf6bc1080a6b01e8752b0d28400eb29b479)
(17 December) paid 0.0009357 EURC at 1 EURC = 1.0687 USD. Sent again, the same
payment was refused, and nothing was charged. Details are in
[X402_PAYER.md](docs/X402_PAYER.md).

**Code.** [`lib/priceGuard.ts`](frontend/wallet/lib/priceGuard.ts) reads the
guard; [`lib/x402Seller.ts`](frontend/wallet/lib/x402Seller.ts) and
[`app/api/x402/demo`](frontend/wallet/app/api/x402/demo) set the price.

**Pull request.** [#1603](https://github.com/Miracle656/veil/pull/1603), merged 17 December.

**Not done.** Mainnet. The path is built there for USDC alone, has not been run with
real money, and is switched off.

### Name it and prove it

**New:** the price guard is published in the Stellar Registry, on testnet and on
mainnet, and named
`veil-price-guard`, under the Registry's open `unverified` namespace. One
script, [`contracts-defi/scripts/verify.sh`](contracts-defi/scripts/verify.sh),
rebuilds the guard from this source and checks that four SHA-256 hashes match:
its own build, the hash recorded in
[`expected-hashes.json`](contracts-defi/expected-hashes.json), the wasm the
guard runs on testnet or mainnet, and the wasm that network's Registry holds
under that name. A CI
job tests and rebuilds the guard on every change, on GitHub's Linux machines,
and gets the same hash as the build that was deployed.

The wasm also names this repository in its metadata, as
[SEP-55](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0055.md)
asks (`source_repo=github:Miracle656/veil`), and CI attests each build that
lands on `main` with GitHub's build provenance. So the contract on chain leads
to the commit and the run that built it. verify.sh checks that too.

**Try it.** From `contracts-defi/`, with the toolchain recorded in
`expected-hashes.json` (Rust 1.100.1 with the `wasm32v1-none` target, Stellar
CLI 30.0.1), run `scripts/verify.sh`. It needs no account, only reads and sends nothing.
Its last line says whether everything matches. The attestation alone, with no
toolchain:

```bash
stellar contract info build --network testnet --contract-id CAPZZTJ7X76JX4MOBT64UROAM4G4T5MASW33EBOWUP4OMYR7AL4PGR4M
```

More in [contracts-defi/README.md](contracts-defi/README.md#prove-it).

**New:** the [perps markets](#perps-priced-by-the-price-guard) are built, recorded
and checked the same way. `scripts/verify-perps.sh judge` rebuilds their wasm, compares
its hash with `expected-hashes.json` and with the wasm each of the three markets runs on
testnet, `fe3b13ebe5002a530cecbdd06e220c9405feccd1ea1fb24613915c90a937ce0a`,
checks that each market reads the guard and the settings recorded for it, and checks the attestation. CI
attests it with the guard's when it lands on `main`. The markets are not in the Registry.

**Proof.** The Registry holds `veil-price-guard` version 0.4.0, published on 19 December in
[`7fa99ca26488e7259170ab6f4d36c6e0f3532e1d2f425d7938d8239395d6183a`](https://stellar.expert/explorer/testnet/tx/7fa99ca26488e7259170ab6f4d36c6e0f3532e1d2f425d7938d8239395d6183a),
and its name points to guard 0.4.0 since
[`9d130ed8e4540a2bd6767b4c4b7462cb4c066858703b7625f465d2a7669c2bcf`](https://stellar.expert/explorer/testnet/tx/9d130ed8e4540a2bd6767b4c4b7462cb4c066858703b7625f465d2a7669c2bcf).
For 0.4.0, CI's Linux build gave the deployed hash,
`9a06ebebee72b0277c3937597a205bea199f3840dcda61149991a48ac4cebe5d`, in run
[50505630171](https://github.com/Miracle656/veil/actions/runs/50505630171) on
#1627, and GitHub's attestation comes from run
[50506247368](https://github.com/Miracle656/veil/actions/runs/50506247368), on
`main` at commit `12f34ced867e58b21bae78316580c0fc3fe168c1`. A later run on `main`,
[50509561639](https://github.com/Miracle656/veil/actions/runs/50509561639), built the
same wasm and attested it too, so the command above may show that run. On 19 December,
verify.sh ended in "All match" on testnet and then on mainnet, where the Registry
([`CDGXRABY27IUZ5Q5TCA3ALKMJL3QQYUHSD2K5M3APXPSJLCDPVZBZ6OJ`](https://stellar.expert/explorer/public/contract/CDGXRABY27IUZ5Q5TCA3ALKMJL3QQYUHSD2K5M3APXPSJLCDPVZBZ6OJ))
holds `veil-price-guard` 0.4.0, published in
[`18439cd111e7681495a1338df2b3f9128357ac96d35f9753cca446fc1bf177e6`](https://stellar.expert/explorer/public/tx/18439cd111e7681495a1338df2b3f9128357ac96d35f9753cca446fc1bf177e6),
and the name was registered in
[`82fad170f2a13795bd23d3932a64249e858c7a3a29f5cbc9411c027c4d97a6c8`](https://stellar.expert/explorer/public/tx/82fad170f2a13795bd23d3932a64249e858c7a3a29f5cbc9411c027c4d97a6c8).

<details>
<summary>The same proof for versions 0.1.0 to 0.3.0</summary>

Version 0.3.0 was published on 18 December in
[`8ceec1d2f42bc159ecaff27243ef82c20721b66b68fdf68d1afb229616708257`](https://stellar.expert/explorer/testnet/tx/8ceec1d2f42bc159ecaff27243ef82c20721b66b68fdf68d1afb229616708257)
and named in
[`524610310c1dbf48cfc744006b779aa6fae2ad6ebeaf60c51ec4ca13851680d3`](https://stellar.expert/explorer/testnet/tx/524610310c1dbf48cfc744006b779aa6fae2ad6ebeaf60c51ec4ca13851680d3).
Version 0.2.0 was published on 17 December in
[`6ce687421263f130f25e057d6aa2d5a4521a3022fc0fa4ee521a77be474f6b86`](https://stellar.expert/explorer/testnet/tx/6ce687421263f130f25e057d6aa2d5a4521a3022fc0fa4ee521a77be474f6b86)
and named in
[`7ca31f35897329b4b982c4af711d3133238e4b0efdbbe48b00940a266a1ddc91`](https://stellar.expert/explorer/testnet/tx/7ca31f35897329b4b982c4af711d3133238e4b0efdbbe48b00940a266a1ddc91).
Version 0.1.0 and the name were first set on 16 December, in
[`9241d6d83d945d2d26544be4320a2dff8315f5c7338ab7120832da9add4b9097`](https://stellar.expert/explorer/testnet/tx/9241d6d83d945d2d26544be4320a2dff8315f5c7338ab7120832da9add4b9097)
and
[`ec5c0486e7a275ee3a1856712ce799aafa1e0a92e8649f65a6e2dab1c107b87a`](https://stellar.expert/explorer/testnet/tx/ec5c0486e7a275ee3a1856712ce799aafa1e0a92e8649f65a6e2dab1c107b87a).
For 0.2.0, CI's Linux build gave the deployed hash,
`4531e4b9fce0c33dd318a5e55b75d40cced2d2154e3e5b6d75a04dc35b83cc43`, in run
[50045710276](https://github.com/Miracle656/veil/actions/runs/50045710276).
GitHub's attestation for that hash comes from run
[50051778226](https://github.com/Miracle656/veil/actions/runs/50051778226), on
`main` at commit `bf734104c843eb43e55af513f21b640bb9e7abb5`, on a GitHub-hosted
runner. On 17 December, verify.sh passed all five checks. For 0.3.0, CI's Linux
build gave the deployed hash,
`0ccd56cce4bf7aa98da61e82ad0e32b5866bc62cd95e04ad9be6d9aa07a6db49`, in run
[50188427997](https://github.com/Miracle656/veil/actions/runs/50188427997) on
#1622, and on 18 December verify.sh found the four hashes and the Registry's name
in agreement. GitHub's attestation for 0.3.0 comes from run
[50191948394](https://github.com/Miracle656/veil/actions/runs/50191948394), on
`main` at commit `0b933977a696305db958b350972a2e2b5712ef1a`; with it,
verify.sh and verify-perps.sh both end in "All match".

</details>

**Pull requests.** [#1604](https://github.com/Miracle656/veil/pull/1604) (the
Registry and verify.sh) and [#1607](https://github.com/Miracle656/veil/pull/1607)
(CI), merged 17 December, [#1615](https://github.com/Miracle656/veil/pull/1615)
(SEP-55), [#1622](https://github.com/Miracle656/veil/pull/1622) (0.3.0),
[#1626](https://github.com/Miracle656/veil/pull/1626) (the mainnet scripts) and
[#1627](https://github.com/Miracle656/veil/pull/1627) (0.4.0).

**Not done.** The scripts and the attestation cover the price guard and the
perps markets, not the v2 wallet's contracts. Only the guard is in the Registry.

### Agent wallet with real limits

**Before the hackathon,** a v2 wallet could give a second key an allowance with
a daily spending limit ([#1573](https://github.com/Miracle656/veil/pull/1573),
9 December), and Veil's v1 assistant could spend from an allowance that the
wallet contract enforces ([#1519](https://github.com/Miracle656/veil/pull/1519),
27 November).

**New,** all merged on 17 December:

- **A list of who the agent may pay.** A policy contract,
  [`contracts-v2/recipient-allowlist-policy`](contracts-v2/recipient-allowlist-policy):
  the agent's key may pay only the addresses on its list, and only the owner's
  passkey can change the list ([#1597](https://github.com/Miracle656/veil/pull/1597)).
- **A screen to set it up.** [`/agent-limits`](frontend/wallet/app/agent-limits),
  opened with Agent limits in the DeFi panel, gives an agent its own key,
  with a daily limit and a list of shops
  ([#1610](https://github.com/Miracle656/veil/pull/1610)).
- **Buying over x402.** The agent buys from each shop's paid API, signing with
  its own key, with no prompt. The three shops (Cafe, Bookshop and Market) are
  stand-ins: throwaway testnet accounts made for your visit, each selling a line of
  text for 1 XLM through an API that Veil runs. The payments are real testnet
  transactions. The reference x402 facilitator can't settle a
  payment from a smart account that pays under an allowance, so Veil runs its
  own, and Veil's fee payer pays the fees
  ([#1612](https://github.com/Miracle656/veil/pull/1612),
  [X402_FACILITATOR.md](docs/X402_FACILITATOR.md)).
- **An assistant that shops with the key.** Veil's assistant, running on Claude,
  turns a request in words, such as "get me lunch and something to read", into
  purchases, which the page pays with the agent's key. The key stays in the
  browser. Claude isn't told the limit or the list, so every refusal is
  the wallet contract's own ([#1613](https://github.com/Miracle656/veil/pull/1613),
  [AGENT_ASSISTANT.md](docs/AGENT_ASSISTANT.md)).

**Try it.** On `/agent-limits`, make a test wallet, give the agent its key with
a limit and one shop, and have it buy. A shop that isn't on the list, or a
purchase over the limit, is refused by the wallet contract. Add the shop with
your passkey, and the agent can buy there. On the live site, press "Get me lunch and something to
read" and then "Ask": Claude buys lunch at the Cafe for 1 XLM, and the wallet refuses the Bookshop,
in about 15 seconds. On your own machine that needs `ANTHROPIC_API_KEY`; see
[How to run](#how-to-run). Without Veil's fee payer, choose "Pays directly": the test wallet's own
account pays.

**Proof.**

- The policy contract,
  [`CCPLZA6467XVIBGTDUYOML7C7ADGOEZYPSOIH45ZO5M7WER66M5RDGSC`](https://stellar.expert/explorer/testnet/contract/CCPLZA6467XVIBGTDUYOML7C7ADGOEZYPSOIH45ZO5M7WER66M5RDGSC),
  deployed on 15 December in
  [`c92d0e4875297a57c3d3cffb815e6f4ed1c9b0eb4f1845497d636de7a8369e29`](https://stellar.expert/explorer/testnet/tx/c92d0e4875297a57c3d3cffb815e6f4ed1c9b0eb4f1845497d636de7a8369e29).
- A purchase over x402, 1 XLM to a shop, settled by Veil's facilitator:
  [`26370144fb936b2b57472d1494d9b2272b69d39bfc04b8800876b8a03cc45057`](https://stellar.expert/explorer/testnet/tx/26370144fb936b2b57472d1494d9b2272b69d39bfc04b8800876b8a03cc45057).
- A purchase Claude chose, 1 XLM to a shop:
  [`bf727d5b8159057c3d82c173bf60048143540806783d47f271596401b6566f6b`](https://stellar.expert/explorer/testnet/tx/bf727d5b8159057c3d82c173bf60048143540806783d47f271596401b6566f6b).
- Two payments that the wallet refused, sent on purpose on 30 December, so that the ledger shows it.
  They come from a throwaway wallet whose agent may spend 3 XLM a day at one shop:
  [1 XLM to another shop](https://stellar.expert/explorer/testnet/tx/c7dd6d7145d3ad2427bee2eae4c4695c4ed85e4c511463f606da3d547b9e7ead),
  refused by the list (error 4203), and
  [5 XLM to its own](https://stellar.expert/explorer/testnet/tx/2981129ac635dbe9ebd72fce66c8f51db5f0682a3c3b28cc0ccdb0e7ad832692),
  refused by the limit (error 3221). `npm run v2:e2e` in `sdk/` sends two more like them.
- Every step of each run: each payment with its transaction, and each refusal with
  its reason. In the app a refusal has no transaction, because the wallet's own rules refuse the
  payment when it is simulated, and nothing is sent:
  [ADR 0009](docs/adr/0009-recipient-allowlist.md) (under "Through the screen
  on testnet"), [X402_FACILITATOR.md](docs/X402_FACILITATOR.md) and
  [AGENT_ASSISTANT.md](docs/AGENT_ASSISTANT.md).

**Code.** [`lib/v2/agentLimits.ts`](frontend/wallet/lib/v2/agentLimits.ts),
[`lib/x402Facilitator.ts`](frontend/wallet/lib/x402Facilitator.ts),
[`lib/agentAssistant.ts`](frontend/wallet/lib/agentAssistant.ts) and
[`app/api/agent-limits/assistant`](frontend/wallet/app/api/agent-limits/assistant).

**Not done.** MPP and mainnet. The Android app has this screen too, with test
money. Veil's main chat assistant doesn't hold such a key; only this screen's
assistant does. The contract with the list of recipients is not audited.

### Yield router

[`/yield`](frontend/wallet/app/yield/page.tsx), opened with Yield in the DeFi panel,
puts places that pay on the same test dollar side by side, by estimated rate:
Blend's v2.1 lending pool and DeFindex's USDC vault. **How Veil knows**, under each
place, opens its labels: how much is lent out, how big it is, its safety fund, its
oracle, who can change it, and whether its code is the published one, each with the
read behind it. You put money in, move all of it from one place to the other, or take
it out. A move is two transactions, approved with the passkey once, with no contract
of Veil's in between. The screen states facts and never says where to put money.

**Of Blend's two test pools, new money goes only into v2.1.** DeFindex's vault is another
team's, and its own strategy lends in Blend's older v2 pool: the screen says so under its
name. The web wallet itself puts nothing into that older pool, and money already there can
be taken out or moved. The Android app, build 40, is from before this change and still
offers that pool for test money.

**Try it.** Open [/yield](https://app.useveilapp.xyz/yield), press "Try it with test
money" and make a wallet. "Get USDC (Blend test) first" buys Blend's own test USDC with
test XLM. Then choose "DeFindex USDC vault", press "Max" and put it in. The page then says that
Blend's pool earns more: "Move" takes it there, with one passkey and two transactions, and
"Withdraw" takes it all out. Each step links its transactions.

**Proof.** Through the screen, on 30 December, with a new wallet and a software passkey:

- 20 USDC into the DeFindex vault, in
  [`89e54a5bf8d119a828fe166404605aaf34d3acb781ca84c56af95208c453690c`](https://stellar.expert/explorer/testnet/tx/89e54a5bf8d119a828fe166404605aaf34d3acb781ca84c56af95208c453690c).
- Moved into Blend's v2.1 pool: out of the vault in
  [`a2a860103810ea1f3d81531b0832eb373901f81a9c2d9546f67aefc93b8e93a9`](https://stellar.expert/explorer/testnet/tx/a2a860103810ea1f3d81531b0832eb373901f81a9c2d9546f67aefc93b8e93a9),
  and into the pool in
  [`ffdc26be312b543f176b8e81286ca0079c00c164f5f2a698c118f00c3ce37092`](https://stellar.expert/explorer/testnet/tx/ffdc26be312b543f176b8e81286ca0079c00c164f5f2a698c118f00c3ce37092).
- 20 more straight into the pool, in
  [`cb120daeef06ab73ead1808f145f0b73d41cb2e3239c80201cd73bf29d3cf010`](https://stellar.expert/explorer/testnet/tx/cb120daeef06ab73ead1808f145f0b73d41cb2e3239c80201cd73bf29d3cf010).
- All of it out again a few minutes later, 40.0000076 USDC with the interest, in
  [`d93b238dc78e7cd59e05b0c1d44d09f81370daff6114ec2bf875592f883cf4e2`](https://stellar.expert/explorer/testnet/tx/d93b238dc78e7cd59e05b0c1d44d09f81370daff6114ec2bf875592f883cf4e2).

The pool is [`CB3447A446DY3USGWPIDXTNQHF5EX24XDQA2EN6TAZP62JTPBTNOA52Q`](https://stellar.expert/explorer/testnet/contract/CB3447A446DY3USGWPIDXTNQHF5EX24XDQA2EN6TAZP62JTPBTNOA52Q)
and the vault [`CBMVK2JK6NTOT2O4HNQAIQFJY232BHKGLIMXDVQVHIIZKDACXDFZDWHN`](https://stellar.expert/explorer/testnet/contract/CBMVK2JK6NTOT2O4HNQAIQFJY232BHKGLIMXDVQVHIIZKDACXDFZDWHN).
How the rates are worked out, every read, and the first run of 18 December are in
[YIELD_ROUTER.md](docs/YIELD_ROUTER.md); why it is built this way is in
[ADR 0012](docs/adr/0012-yield-router.md).

**On mainnet** it lends 1 to 100 USDC a deposit through Blend's Fixed v2.1 pool, on
Yield and on Earn, and is closed to the public for now. Taking money out is always
open. It was tried with real money on 22 December 2026: 1 USDC, in and out again. Those
transactions lead to the owner's own wallet, so they are not listed: the proof to check is
the testnet run above.

**Code.** [`lib/yield`](frontend/wallet/lib/yield),
[`lib/defindex.ts`](frontend/wallet/lib/defindex.ts) and
[`components/yield`](frontend/wallet/components/yield).

**Pull requests.** [#1625](https://github.com/Miracle656/veil/pull/1625) (testnet) and
[#1659](https://github.com/Miracle656/veil/pull/1659) (mainnet).

**Not done.** With real money: a part taken out, a move, a deposit from Earn, or more
than 1 USDC. No BLND rewards, and no moves that Veil makes by itself.

### Deposit addresses

Give each customer or invoice an address of its own, and see which one was paid.
Since Protocol 30 a contract can have 2^64 addresses (W…, CAP-84), and a Veil
wallet is a contract. So the "one contract" here is **the person's own wallet**: the
money lands in it, and nothing is deployed. One shared Veil contract would make
Veil hold other people's money, so we did not build that.

**With real money, and for a wallet that the Android app set up**, the addresses stand on the
wallet's spending account (M…, CAP-27). More wallets can pay those, and what they are paid
can be used at once. The page decides which kind it is.

**On mainnet** it is open to everybody since 26 December 2026, and was tried with 1 USDC of
real money. That transaction leads to the owner's own wallet, so it is not listed: the proofs to
check are the testnet ones below. The spending
account has to be on Stellar first, with about 2 XLM, and USDC turned on in Assets to be paid
in it. Veil's own Send pays a link at most 10 XLM, USDC or EURC at a time while this is new.

**No wallet?** Open [this pay page](https://app.useveilapp.xyz/pay/WBHAKQDDK3FBOHL7BUK7QNGCUOOASQBZZVT25AAI642TP6GPZAE62QS563TXEHXCMODGK?n=testnet&asset=XLM&for=A+try+from+the+README&from=6521135)
and press **Pay with test money**. It takes about 15 seconds. It asks for no set
amount, so it can be paid again and again.

**Try it all in a minute.** Open
[app.useveilapp.xyz/receive/addresses](https://app.useveilapp.xyz/receive/addresses).

1. Press **Try it with test money**, then **Create wallet**, and approve it with your
   passkey. You come back to the same page. If you have a test wallet already, from
   Perps for example, or you run Veil yourself, there is no such button: unlock or
   create the wallet, and open the page again.
2. Write a name, "Kemi", press **XLM**, write 5, and press **Make address**.
3. Press **Pay page**. It is public: open its link in another browser if you like, no
   wallet is needed. Press **Pay with test money**. After about 15 seconds it says
   Paid, and so does the wallet, by itself.

Or pay it from a Veil wallet: **Pay with Veil** on the pay page opens Send with it all
filled in, and makes you a test wallet first if you have none. Send takes a pasted pay
link too.

Or pay it with your own key: the pay page has the Stellar CLI command filled in.

**Proof.** On testnet, on 23 December, in a browser with a new wallet,
[`CCIUJN53FOEYBGZTSEPD3NT2Y26C6IG7SGR3GSU6FJRE5P2XYNIF3YLU`](https://stellar.expert/explorer/testnet/contract/CCIUJN53FOEYBGZTSEPD3NT2Y26C6IG7SGR3GSU6FJRE5P2XYNIF3YLU):
- 5 XLM to "Ada", with the button on the pay page, Paid 13.4 s after the press:
  [`7cb86638a23a1a4fb62b6fc376ebc32dbd8db065930446e362528f145990ad8c`](https://stellar.expert/explorer/testnet/tx/7cb86638a23a1a4fb62b6fc376ebc32dbd8db065930446e362528f145990ad8c)
- 2.5 USDC to "Bola", with the pay page's command in the Stellar CLI:
  [`8456fc85428b8665a3d64694d5a504d2e973e5a7f314b18dd7884ecaba6da60b`](https://stellar.expert/explorer/testnet/tx/8456fc85428b8665a3d64694d5a504d2e973e5a7f314b18dd7884ecaba6da60b)
- 8 of 20 XLM to "Chidi", Part paid:
  [`89a5a9342f0544e9c7d07e32ac07288c76364affa4641b63204084b2bda009ec`](https://stellar.expert/explorer/testnet/tx/89a5a9342f0544e9c7d07e32ac07288c76364affa4641b63204084b2bda009ec)
- 3 XLM to a number on nobody's list. It is in the wallet, and has no name:
  [`a75a307f53d1834471ac85442806d39fc2868a50532318d55a6fc3371cf859fc`](https://stellar.expert/explorer/testnet/tx/a75a307f53d1834471ac85442806d39fc2868a50532318d55a6fc3371cf859fc)
- From Veil's own Send, to another new wallet: 5 XLM to "Kemi", from the pay link and
  a wallet made on the way, [`b3c763134bb93bee26f99e48f825a65227f7aa1ad8f86e01f1407333c5c88db7`](https://stellar.expert/explorer/testnet/tx/b3c763134bb93bee26f99e48f825a65227f7aa1ad8f86e01f1407333c5c88db7),
  and 2.5 USDC to "Bola", from the pasted link,
  [`6f9e5666067080c320ccbaaccb0cbcaf55f92dc92deefb55f83284c186d05b07`](https://stellar.expert/explorer/testnet/tx/6f9e5666067080c320ccbaaccb0cbcaf55f92dc92deefb55f83284c186d05b07)

Horizon names the address that was paid, with no part of Veil in between:

```bash
curl -s https://horizon-testnet.stellar.org/transactions/7cb86638a23a1a4fb62b6fc376ebc32dbd8db065930446e362528f145990ad8c/effects | grep contract_muxed
```

**Code.** [`sdk/src/muxedContract.ts`](sdk/src/muxedContract.ts),
[`lib/muxedDeposits.ts`](frontend/wallet/lib/muxedDeposits.ts),
[`lib/muxedPayment.ts`](frontend/wallet/lib/muxedPayment.ts),
[`app/receive/addresses`](frontend/wallet/app/receive/addresses/page.tsx) and
[`app/pay`](frontend/wallet/app/pay/[address]/page.tsx). The whole run, and who can pay
such an address today: [docs/DEPOSIT_ADDRESSES.md](docs/DEPOSIT_ADDRESSES.md). Why it
is built this way: [ADR 0014](docs/adr/0014-deposit-addresses.md).

**Pull requests.** [#1715](https://github.com/Miracle656/veil/pull/1715), and
[#1726](https://github.com/Miracle656/veil/pull/1726) for paying one from Veil's own Send.

**Not done.** W addresses on mainnet: few wallets can pay one yet. Veil's own Send does, on
the test network. To spend what came in to one, the owner first moves it to the spending
account on Home, with the passkey, and Stellar's RPC keeps which one was paid for about 7
days, so the wallet has to be opened once a week. None of that holds for M addresses. Some
wallets and exchanges cannot pay an M address, or may leave its number out: then the money
arrives without a name. A match is a label: anybody can pay any address any amount. The names
are kept in one browser, and can be saved to a file.

<a name="a-market-stellar-lacks-perps"></a>

### Perps, priced by the price guard

This is our entry for the idea "A market Stellar lacks". Perps themselves already run on Stellar,
and from passkey wallets too: [Zenex](https://docs.zenex.trade/account/wallets-and-funds) has an
XLM-USD market on mainnet, and testnet projects such as Polaris have them as well. What ours adds is
the price. Every open, close and liquidation uses the [price guard](#price-guard)'s, which it gives
only when at least two of its oracles agree. When they don't, nothing trades, and no market has an
admin who could change that. Each trade takes one passkey confirmation.

[`/perps`](frontend/wallet/app/perps/page.tsx), opened with Perps in the DeFi
panel, lets you go long or short on XLM, BTC or ETH in US dollars, from 1x to
10x, with test USDC as collateral. A contract,
[`contracts-defi/perps`](contracts-defi/perps/src/lib.rs), holds the money, one
contract per market, each on testnet. Traders trade against each market's pool,
which Veil funded with test USDC, 300 at first and 4,000 more on 30 December 2026. The guard
prices every open, close and
liquidation; when it has no agreed price, nothing trades. A trade costs 0.10%
to open and again to close, and 0.03% a day while it is open. When a
position's value falls to 1% of its size (2% on BTC, 3% on ETH), anyone can
liquidate it. The contract has no admin and cannot be
upgraded. Its design and limits are in [ADR 0011](docs/adr/0011-perps.md).

**Try it.** Open [`/perps`](https://app.useveilapp.xyz/perps) on the live site and
press "Try it with test money", or [run the wallet](#how-to-run), which starts on
testnet. Make a wallet with your passkey, and you are back on Perps. "Get 10 test USDC" buys test USDC on the testnet
exchange with your spending account's test XLM. Then open a position and close
it; each asks for your passkey, and the screen links each transaction. The
markets can be read from the terminal, for free, with the `judge` identity made under
[Price guard](#price-guard) or any other testnet identity:

```bash
stellar contract invoke --network testnet --source judge \
  --id CCDQA4JPAD7GCNVDOGJS3MCCYMFYI5YY64MKHUJEWZBK7DEC3BF25U26 -- market   # XLM
stellar contract invoke --network testnet --source judge \
  --id CB4HQA33YHLCW57ELDOY6X2UJ7OXOYEVKUQLAA7BRYGIESWRF57SZYHC -- market   # BTC
stellar contract invoke --network testnet --source judge \
  --id CASV6TODLODPBEQQ2HUSG272YJ2M7GFXHQMWATRKQIDOBOZQXNLIC2HR -- market   # ETH
```

Each prints the pool, what the pool holds back for open positions, the settings,
and the guard's price of the market's asset, with 14 decimals.

**Proof.**
- The XLM market, [`CCDQA4JPAD7GCNVDOGJS3MCCYMFYI5YY64MKHUJEWZBK7DEC3BF25U26`](https://stellar.expert/explorer/testnet/contract/CCDQA4JPAD7GCNVDOGJS3MCCYMFYI5YY64MKHUJEWZBK7DEC3BF25U26),
  deployed on 17 December in
  [`9db95bd5e633b5557fdae3fdfecbbff53283ba58079e6023b170e94aa4342c4d`](https://stellar.expert/explorer/testnet/tx/9db95bd5e633b5557fdae3fdfecbbff53283ba58079e6023b170e94aa4342c4d).
  Its pool was funded in
  [`3aa0eff33aa920ba50d81579726a05b838b4169c6f2147ac71e1fcb1a3e75999`](https://stellar.expert/explorer/testnet/tx/3aa0eff33aa920ba50d81579726a05b838b4169c6f2147ac71e1fcb1a3e75999).
- Through the screen, with a new passkey wallet on 17 December: a 5x long of 2
  USDC opened in
  [`37b17fddc93f8a41b116329fafc1b50c5056b88ec593b532374a75ba8ab75e6d`](https://stellar.expert/explorer/testnet/tx/37b17fddc93f8a41b116329fafc1b50c5056b88ec593b532374a75ba8ab75e6d)
  and closed for 1.98 USDC in
  [`77c852caf589604a38d79fec95cb02a09865a11d4307855d248c2fafc1de6c38`](https://stellar.expert/explorer/testnet/tx/77c852caf589604a38d79fec95cb02a09865a11d4307855d248c2fafc1de6c38);
  a 10x short of 1 USDC opened in
  [`116f2f65a485af2898f92270e7d5155ee07767fcb73b401d6ed7c6a400d4148f`](https://stellar.expert/explorer/testnet/tx/116f2f65a485af2898f92270e7d5155ee07767fcb73b401d6ed7c6a400d4148f)
  and closed for 0.98 USDC in
  [`60f2e370ff57ae7108856a0e07bb1eedcdeb233c526d4ddc66931472dafe6848`](https://stellar.expert/explorer/testnet/tx/60f2e370ff57ae7108856a0e07bb1eedcdeb233c526d4ddc66931472dafe6848).
- The BTC market, [`CB4HQA33YHLCW57ELDOY6X2UJ7OXOYEVKUQLAA7BRYGIESWRF57SZYHC`](https://stellar.expert/explorer/testnet/contract/CB4HQA33YHLCW57ELDOY6X2UJ7OXOYEVKUQLAA7BRYGIESWRF57SZYHC), and the ETH market,
  [`CASV6TODLODPBEQQ2HUSG272YJ2M7GFXHQMWATRKQIDOBOZQXNLIC2HR`](https://stellar.expert/explorer/testnet/contract/CASV6TODLODPBEQQ2HUSG272YJ2M7GFXHQMWATRKQIDOBOZQXNLIC2HR),
  deployed on 18 December in
  [`cdbc19e3cef66d65b445aad8404d50fb4a3a153d0129695e6824b81a012d85b5`](https://stellar.expert/explorer/testnet/tx/cdbc19e3cef66d65b445aad8404d50fb4a3a153d0129695e6824b81a012d85b5)
  and
  [`f0bd2695c690b01ecfa2dd75c4e860b05461ab88cf7f97d9b62a9d160735384d`](https://stellar.expert/explorer/testnet/tx/f0bd2695c690b01ecfa2dd75c4e860b05461ab88cf7f97d9b62a9d160735384d),
  are priced by guard 0.3.0. Their pools were funded with 300 test USDC each in
  [`0609931cc83c09becbe7617810555f94ff4e8856ba598e30d352cea7c2a62ea2`](https://stellar.expert/explorer/testnet/tx/0609931cc83c09becbe7617810555f94ff4e8856ba598e30d352cea7c2a62ea2)
  and
  [`2d090d6576eaa51025ec66924298d396cf609685e95f14059e7c57787c1d6d1f`](https://stellar.expert/explorer/testnet/tx/2d090d6576eaa51025ec66924298d396cf609685e95f14059e7c57787c1d6d1f).
- From the terminal on 18 December: on BTC, a 5x long of 5 USDC opened in
  [`ff1616b7fce01bbeea8ead45a0ebdf8d97674698635461a4a55c54d5c65b11a6`](https://stellar.expert/explorer/testnet/tx/ff1616b7fce01bbeea8ead45a0ebdf8d97674698635461a4a55c54d5c65b11a6)
  and closed for 4.95 USDC in
  [`a6d7918bcb74b5f0ffa888e2019252adebc46f6eff21f87163a8f51b4f878c6f`](https://stellar.expert/explorer/testnet/tx/a6d7918bcb74b5f0ffa888e2019252adebc46f6eff21f87163a8f51b4f878c6f);
  on ETH, a 5x short of 5 USDC opened in
  [`4c62e751f9bee712aedcbf638e201ea4d9d0d99241ca43a1b0baea68f2a71dae`](https://stellar.expert/explorer/testnet/tx/4c62e751f9bee712aedcbf638e201ea4d9d0d99241ca43a1b0baea68f2a71dae)
  and closed for 4.95 USDC in
  [`9b2894fb3d07a0fd461a245ae159023da4b2e3a843ada36590f07d76a7739161`](https://stellar.expert/explorer/testnet/tx/9b2894fb3d07a0fd461a245ae159023da4b2e3a843ada36590f07d76a7739161).
- `cargo test` in `contracts-defi/` runs the market's 30 tests. One is a random
  walk of 300 trades and price moves that checks after every step that the
  books balance and the pool can pay every open position.

**Code.** [`contracts-defi/perps`](contracts-defi/perps/src/lib.rs),
[`lib/perps.ts`](frontend/wallet/lib/perps.ts) and
[`app/perps`](frontend/wallet/app/perps/page.tsx).

**Pull requests.** [#1616](https://github.com/Miracle656/veil/pull/1616),
[#1622](https://github.com/Miracle656/veil/pull/1622) for the BTC and ETH markets, and
[#1623](https://github.com/Miracle656/veil/pull/1623) for them on the screen.

**Not done.** Mainnet. No closing part of a position,
no funding payments between longs and shorts, no shares for people who add to
the pool, and no bot that liquidates. The guard accepts a Reflector reading up to 15
minutes old and a RedStone or Chainlink one up to 25 hours old, which a real
market would have to deal with ([ADR 0011](docs/adr/0011-perps.md#what-it-does-not-do)).
Not audited.

### Quantum-safe account: not entered

Veil's v2 wallet already verified ML-DSA-65 signatures, alongside the passkey,
before the hackathon ([#1571](https://github.com/Miracle656/veil/pull/1571),
8 December). The fee payer and the agent's key above run on that wallet, but we
don't enter this idea.

### Not started

Checkout for the CLI, Put tokenized assets to work, Agent payments dashboard,
Confidential token wallet, One update whole fleet, and the other two Wild ideas.

### Also built, outside the ideas

- **Links with money in them,** for somebody who has no wallet yet
  ([#1739](https://github.com/Miracle656/veil/pull/1739)). Whoever opens one makes a
  wallet with their passkey and takes the money, in one transaction from their own
  browser, with no server in between. The Android app makes them, and the web wallet
  opens them (`/m`, and `/mt` with test money). On testnet, one was made in
  [`2a34b2cd5031431351c02e442775aad2b86e5b576cad55ddb76503850dc7e485`](https://stellar.expert/explorer/testnet/tx/2a34b2cd5031431351c02e442775aad2b86e5b576cad55ddb76503850dc7e485)
  and taken by a new wallet in
  [`d961a7d72e5d9449bfa88f38a33b9fc591fb086465ce3dcb89c00e9474d93918`](https://stellar.expert/explorer/testnet/tx/d961a7d72e5d9449bfa88f38a33b9fc591fb086465ce3dcb89c00e9474d93918).
- **Liquidity pools,** made new, with only pools between tokens Veil has checked
  ([#1667](https://github.com/Miracle656/veil/pull/1667)), and **Swap,** which measures
  each price against the market ([#1742](https://github.com/Miracle656/veil/pull/1742)).
- **The new Android app,** the [latest release](https://github.com/Miracle656/veil/releases/latest),
  with the DeFi tools above in it.
- Security upgrades, design work and fixes.

## How to run

The quickest way is the live site, with nothing to install: see "Try it, on the
live site" under [Built for Full Orbit](#built-for-full-orbit). To run the wallet
yourself, with every testnet page working, you need Node.js 22 and Chrome. (Node.js
20.9 or later runs it too; `npm install` then warns that some packages ask for 22.) The
contract checks also need
[Stellar CLI](https://developers.stellar.org/docs/tools/cli/install-cli) 30.0.1 or later,
and [Rust](https://rustup.rs) with its WebAssembly target:
`rustup target add wasm32v1-none`.

```bash
git clone https://github.com/Miracle656/veil.git
cd veil/frontend/wallet
npm install
npm run setup:testnet
npm run dev
```

Then open http://localhost:3000. The wallet starts on testnet.

`npm run setup:testnet` makes two throwaway testnet accounts, funds each with
Friendbot, and writes their secret keys to `frontend/wallet/.env.local`, which
git ignores. It never replaces a key that is already set, and it prints no
secret. These are the only settings the pages above need on testnet:

| Variable | Set by | What it does | Without it |
|---|---|---|---|
| `V2_RELAYER_SECRET_KEY` | `setup:testnet` | Veil's fee payer: pays v2 wallets' fees on `/v2-test` and `/agent-limits`, and the fees of Veil's x402 facilitator | `/api/v2/relay` answers 503, and `/v2-test` pays from a throwaway account instead |
| `CCTP_RELAYER_SECRET_KEY` | `setup:testnet` | Pays the Stellar fee to deliver USDC sent from Base Sepolia | Deliveries are off, and the page says so |
| `ANTHROPIC_API_KEY` | you, if you want it | "Ask Veil's assistant to shop" on `/agent-limits` | That section says the assistant isn't set up |
| `NEXT_PUBLIC_V2_TEST` | you, only before `npm run build` | `1` puts `/v2-test` and `/agent-limits` in a production build. `npm run dev` always has them | In a production build those two pages answer 404 |

To check the server side, open these. Each should answer with an account
address, not a 503:

- http://localhost:3000/api/v2/relay
- http://localhost:3000/api/x402/facilitator/supported
- http://localhost:3000/api/cctp/deliver

http://localhost:3000/api/agent-limits/assistant answers `"ready":true` once
`ANTHROPIC_API_KEY` is set.

**If testnet's fees look high,** that is testnet. On 22 December 2026 it stored
more than its target size, and above it Stellar raises the price of storing data
steeply: opening a perps position took up to 283 XLM in fees. That evening the
target was raised, and the same took 0.31 XLM. It is test money, with no value,
and the pages say so while it is high. Mainnet is not affected.

**Passkeys.** The v2 wallet derives its second key from the passkey, through the
WebAuthn PRF extension, so `/v2-test` and `/agent-limits` need a passkey that
supports PRF. Step 1 of `/v2-test` checks yours. Our recorded runs used Chrome
with a virtual passkey that supports PRF (the DevTools Protocol's
`WebAuthn.addVirtualAuthenticator` with `hasPrf: true`).

**No passkey with PRF?** The same contracts run from the terminal, with a
software key in place of the passkey. From the repository root:

```bash
cd sdk && npm install
VEIL_V2_FACTORY=CC3GFER4VCPVFK6E6BHJRO3WTKYFI4E2NBOUPABL47R65ST6SLPLOOIJ \
VEIL_V2_WEBAUTHN=CCVDH26B5FAZJZ6AOLTJN3IQ73VJC4I3LXUCJIEH3MNHHEYAH4R7FXUO \
VEIL_V2_ED25519=CCBOPMTDGUKCQLVJHOL4KVAH6PID4AYM7GZ4JLKKEEJUKTBBLJHEYNPD \
VEIL_V2_MLDSA=CAWZUF7MHV7BFP4ALC6XE2R3BODOXHAVSHNDNKVRQFOVS7JZERYU2RBF \
VEIL_V2_SPENDING_LIMIT=CBG7FI7SAMPTGHHDPELVBXX5WGKABBOGVFUZIQPMGIX5U3UXRMIN6WG6 \
VEIL_V2_RECIPIENT_ALLOWLIST=CCPLZA6467XVIBGTDUYOML7C7ADGOEZYPSOIH45ZO5M7WER66M5RDGSC \
npm run v2:e2e
```

It creates wallets, an allowance and a list of recipients on testnet, funds
them with Friendbot, and prints a report that ends in `OK`. Its
`recipientList` block shows `unlistedRefused: true` and `selfAddRefused: true`:
the agent's key couldn't pay an address off its list, or add one to it.

**The live site.** The same pages are deployed at
[app.useveilapp.xyz](https://app.useveilapp.xyz). "Try it with test money", or the
network switch in Settings, takes you to testnet. The steps where Veil pays fees
work there only when https://app.useveilapp.xyz/api/v2/relay answers with an
address. If it answers 503, `/v2-test` and "Pays directly" on `/agent-limits`
still work, paid by a throwaway test account. For the rest, run the wallet
locally as above.

### Tests

Each line starts from the repository root.

```bash
cd frontend/wallet && npm run typecheck && npm test   # the web wallet
cd contracts-defi && cargo test                       # the price guard and the perps market
cd contracts-v2 && stellar contract build && cargo test   # the v2 contracts; the tests load the built wasm
cd contracts && cargo test --workspace                # the v1 contracts
```

On 30 December 2026 CI [ran](https://github.com/Miracle656/veil/actions/runs/52731444503) 6,156 tests
for the web wallet (it had 2,283 on 10 December, at
[`b635b59`](https://github.com/Miracle656/veil/tree/b635b599f6c0dbd689e8b0e6f376fd62819a7c84)),
1,776 for the phone app, 606 for the SDK, 253 for the v1 contracts and 219 for the agent package.
The price guard and the perps market have
[66](https://github.com/Miracle656/veil/actions/runs/50509561639).

CI runs the web wallet's and the v1 contracts' tests on every pull request to
`main`, and the DeFi contracts' on every change to them. The v2 contracts' tests
run locally only, for now.

## Testnet contracts and accounts

| What | Address | Since |
|---|---|---|
| Price guard 0.4.0, named in the Registry | [`CAPZZTJ7X76JX4MOBT64UROAM4G4T5MASW33EBOWUP4OMYR7AL4PGR4M`](https://stellar.expert/explorer/testnet/contract/CAPZZTJ7X76JX4MOBT64UROAM4G4T5MASW33EBOWUP4OMYR7AL4PGR4M) | 19 Dec, new |
| Perps market, BTC/USD | [`CB4HQA33YHLCW57ELDOY6X2UJ7OXOYEVKUQLAA7BRYGIESWRF57SZYHC`](https://stellar.expert/explorer/testnet/contract/CB4HQA33YHLCW57ELDOY6X2UJ7OXOYEVKUQLAA7BRYGIESWRF57SZYHC) | 18 Dec, new |
| Perps market, ETH/USD | [`CASV6TODLODPBEQQ2HUSG272YJ2M7GFXHQMWATRKQIDOBOZQXNLIC2HR`](https://stellar.expert/explorer/testnet/contract/CASV6TODLODPBEQQ2HUSG272YJ2M7GFXHQMWATRKQIDOBOZQXNLIC2HR) | 18 Dec, new |
| Price guard 0.3.0, read by the BTC and ETH markets | [`CANIGO3GGLPI2M4QKTLII65ZDZUM2VNQY2XXANZBRFGNHVCGXL2U5C55`](https://stellar.expert/explorer/testnet/contract/CANIGO3GGLPI2M4QKTLII65ZDZUM2VNQY2XXANZBRFGNHVCGXL2U5C55) | 18 Dec, new |
| Perps market, XLM/USD | [`CCDQA4JPAD7GCNVDOGJS3MCCYMFYI5YY64MKHUJEWZBK7DEC3BF25U26`](https://stellar.expert/explorer/testnet/contract/CCDQA4JPAD7GCNVDOGJS3MCCYMFYI5YY64MKHUJEWZBK7DEC3BF25U26) | 17 Dec, new |
| Price guard 0.2.0, read by the XLM market | [`CB4TJLB5S2HZPTCNKKMEKW2IXFIWHMBY6EHR7HD2AJHDUT7QZGE54PYD`](https://stellar.expert/explorer/testnet/contract/CB4TJLB5S2HZPTCNKKMEKW2IXFIWHMBY6EHR7HD2AJHDUT7QZGE54PYD) | 17 Dec, new |
| Price guard, first deployment | [`CDZZ23UU32XXYBBHALJFZ2DVNLMDJ4XFNMTNROXNYTOYYR75KO7NIGC5`](https://stellar.expert/explorer/testnet/contract/CDZZ23UU32XXYBBHALJFZ2DVNLMDJ4XFNMTNROXNYTOYYR75KO7NIGC5) | 16 Dec, new |
| Recipient allowlist policy | [`CCPLZA6467XVIBGTDUYOML7C7ADGOEZYPSOIH45ZO5M7WER66M5RDGSC`](https://stellar.expert/explorer/testnet/contract/CCPLZA6467XVIBGTDUYOML7C7ADGOEZYPSOIH45ZO5M7WER66M5RDGSC) | 15 Dec, new |
| Veil's fee payer for v2 wallets | [`GAFKJMDQKILSZXEPPGEIYRV4ZX6HJ6VGNSTB4GN4GFFJLULWXZNBQKGV`](https://stellar.expert/explorer/testnet/account/GAFKJMDQKILSZXEPPGEIYRV4ZX6HJ6VGNSTB4GN4GFFJLULWXZNBQKGV) | 16 Dec, new |
| Veil's account for CCTP deliveries | [`GBUJ3VEVGKXFRZ6RXKFMU3D2EJHJ7YE4XXUEIWBXDEHPC7P2XEOO5OLH`](https://stellar.expert/explorer/testnet/account/GBUJ3VEVGKXFRZ6RXKFMU3D2EJHJ7YE4XXUEIWBXDEHPC7P2XEOO5OLH) | 16 Dec, new |
| v2 wallet factory | [`CC3GFER4VCPVFK6E6BHJRO3WTKYFI4E2NBOUPABL47R65ST6SLPLOOIJ`](https://stellar.expert/explorer/testnet/contract/CC3GFER4VCPVFK6E6BHJRO3WTKYFI4E2NBOUPABL47R65ST6SLPLOOIJ) | 8 Dec, before |
| v1 wallet factory | [`CAUK4MWO3TTFM6PLURSH2GPK3AB747SZGABKTCVLKCU7W2MGKHKP35GA`](https://stellar.expert/explorer/testnet/contract/CAUK4MWO3TTFM6PLURSH2GPK3AB747SZGABKTCVLKCU7W2MGKHKP35GA) | 4 May, before |
| WebAuthn verifier | [`CCVDH26B5FAZJZ6AOLTJN3IQ73VJC4I3LXUCJIEH3MNHHEYAH4R7FXUO`](https://stellar.expert/explorer/testnet/contract/CCVDH26B5FAZJZ6AOLTJN3IQ73VJC4I3LXUCJIEH3MNHHEYAH4R7FXUO) | 8 Dec, before |
| Ed25519 verifier | [`CCBOPMTDGUKCQLVJHOL4KVAH6PID4AYM7GZ4JLKKEEJUKTBBLJHEYNPD`](https://stellar.expert/explorer/testnet/contract/CCBOPMTDGUKCQLVJHOL4KVAH6PID4AYM7GZ4JLKKEEJUKTBBLJHEYNPD) | 8 Dec, before |
| ML-DSA-65 verifier | [`CAWZUF7MHV7BFP4ALC6XE2R3BODOXHAVSHNDNKVRQFOVS7JZERYU2RBF`](https://stellar.expert/explorer/testnet/contract/CAWZUF7MHV7BFP4ALC6XE2R3BODOXHAVSHNDNKVRQFOVS7JZERYU2RBF) | 8 Dec, before |
| Spending limit policy | [`CBG7FI7SAMPTGHHDPELVBXX5WGKABBOGVFUZIQPMGIX5U3UXRMIN6WG6`](https://stellar.expert/explorer/testnet/contract/CBG7FI7SAMPTGHHDPELVBXX5WGKABBOGVFUZIQPMGIX5U3UXRMIN6WG6) | 9 Dec, before |

The records of the v2 and DeFi contracts are
[`contracts-v2/deployments.json`](contracts-v2/deployments.json) and
[`contracts-defi/deployments.json`](contracts-defi/deployments.json).

## Live on Stellar mainnet

Of the entry, the price guard, the [deposits from Base](docs/CCTP_DEPOSIT.md#mainnet) and
the [deposit addresses](docs/DEPOSIT_ADDRESSES.md#on-mainnet) run on mainnet.
[Yield](docs/YIELD_ROUTER.md#mainnet) is built for it too, and closed to the public there
for now. Yield, the deposits and the deposit addresses add no contract of Veil's. The v1
wallet was on mainnet before the hackathon.

| What | Where | Since |
|---|---|---|
| Price guard 0.4.0 | [`CAL4YMA6R5H5BJDJEKESMOW3TYNH2AJRCEV3OHUBYOCW2YQ26YGJIOBJ`](https://stellar.expert/explorer/public/contract/CAL4YMA6R5H5BJDJEKESMOW3TYNH2AJRCEV3OHUBYOCW2YQ26YGJIOBJ): named `veil-price-guard` in the Stellar Registry, checked by `contracts-defi/scripts/verify.sh mainnet` ([Name it and prove it](#name-it-and-prove-it)) | 19 Dec, new |
| Factory of the v1 wallets | [`CCZ3JLRESNLDADGXWNEH4YQ4NXUUAHRJNCWZHYG6QB4KTDYHOH6OQ7BK`](https://stellar.expert/explorer/public/contract/CCZ3JLRESNLDADGXWNEH4YQ4NXUUAHRJNCWZHYG6QB4KTDYHOH6OQ7BK) | before |
| A payment approved with a passkey | [`626e110b61b709afb2d85c14517e7678b95b07e4d49c34a6caff8ee51148ebcc`](https://stellar.expert/explorer/public/tx/626e110b61b709afb2d85c14517e7678b95b07e4d49c34a6caff8ee51148ebcc): a WebAuthn assertion verified on chain by `__check_auth` | 23 Aug, before |
| A swap through Soroswap's aggregator | [`5e29e3d8cdd27ba25f510e5dbf412e9e6592dabdf761508266a8752bfd096f4f`](https://stellar.expert/explorer/public/tx/5e29e3d8cdd27ba25f510e5dbf412e9e6592dabdf761508266a8752bfd096f4f): 1 XLM to Circle USDC through a live third-party DEX | 23 Aug, before |
| Web wallet | [app.useveilapp.xyz](https://app.useveilapp.xyz): passkeys bound to an owned domain | before |

The v1 contracts' bytecode matches this repository byte for byte, at the commit it was built
from, [`ccebd01a`](https://github.com/Miracle656/veil/tree/ccebd01a9b71c9857e6cd1e05dbdf6d45ea38ba2).
There, `contracts/expected-hashes.json` records the SHA-256 of each artifact from a
reproducible Docker build (`rust:1.85.0-bookworm`), and the same hash can be read from
the ledger. On `main`, that file holds the hashes of the code as it is now.

```bash
# 1. Pull the bytecode running on mainnet, and hash it.
#    The Stellar CLI has no RPC of its own for mainnet, so name one. This one is public.
stellar contract fetch \
  --id CCZ3JLRESNLDADGXWNEH4YQ4NXUUAHRJNCWZHYG6QB4KTDYHOH6OQ7BK \
  --rpc-url https://mainnet.sorobanrpc.com \
  --network-passphrase "Public Global Stellar Network ; September 2015" \
  --out-file factory.wasm
sha256sum factory.wasm
# 3a6756d28de795177be28c2359347e57ea4c244cbe609b86facec00ef1abb853

# 2. Rebuild the same artifact, in Docker, from the commit that was deployed.
git checkout ccebd01a9b71c9857e6cd1e05dbdf6d45ea38ba2
./scripts/reproducible-build.sh
```

Both produce `3a6756d28de795177be28c2359347e57ea4c244cbe609b86facec00ef1abb853`.
The wallet contract the factory deploys verifies the same way, as
`b485f817469402ba4ccc24ea30077308f69589cbe0897db49087b15f58659ea5`.
`npm ci && npm run verify:deployed`, from the repository root, checks the ledger
against `contracts/deployments.json` in one step. It reads the deployed commit from
git's history, so it needs a full clone, without `--depth`. A weekly workflow
(`.github/workflows/deployed-hashes.yml`) runs the same check.

### Real use

Veil is used with real money. When Veil takes its fee, the fee is in the same transaction
as the payment or swap, so anybody can count those on the public ledger: 220 transactions
by 29 accounts, from 12 October 2026, the day of the first fee, to 30 December 2026. Our own
accounts and our testers' are among the 29, and 12 of the 29 came back in another month. There are
more of them each month: 13 in October, 14 in November and 21 in December. 189 of the 220 are
payments in USDC. Count them yourself from the repository root, with Node.js 20.9 or later and nothing to
install:

```bash
node scripts/mainnet-use.mjs
```

The real number is higher. Money received, payments from or to a wallet contract (`C…`) and
most swaps carry no fee, so they are not counted. 197 of the 220 are from before 14 December
2026: the count shows that Veil is in use, not what we built for the hackathon.

**How Veil earns.** From that fee: at most half a percent of a payment, but at least 0.02 USDC or
0.15 XLM, and never more than 5 USDC or 35 XLM
([platformFee.ts](frontend/wallet/lib/platformFee.ts)). It is on the screen before the payment is
approved. Receiving is free.

**How it spreads.** Somebody who opens a [pay link](#deposit-addresses) to pay from Veil, or a
[link with money in it](#also-built-outside-the-ideas), and has no wallet yet, makes one on the way.

## Before the hackathon

Veil was a working wallet before 14 December 2026. None of this is part of the
entry.

- **The v1 wallet.** Passkey smart-wallet contracts ([`contracts/`](contracts)),
  the web wallet, the Android app and a TypeScript SDK ([SDK.md](docs/SDK.md)),
  live on Stellar mainnet. How they fit together is in
  [V1_OVERVIEW.md](docs/V1_OVERVIEW.md).
- **Services.** Lens, a price feed behind x402;
  [Wraith](https://github.com/gloam-labs/wraith), an indexer for incoming
  Soroban transfers; and Veil's chat assistant ([`packages/agent`](packages/agent)).
- **The v2 wallet, on testnet.** OpenZeppelin smart accounts with a passkey and
  an ML-DSA-65 key ([#1571](https://github.com/Miracle656/veil/pull/1571),
  8 December), allowances with a spending limit
  ([#1573](https://github.com/Miracle656/veil/pull/1573), 9 December), and
  `/v2-test` ([#1575](https://github.com/Miracle656/veil/pull/1575), 9 December).
- **x402.** Paying x402 APIs from the wallet, with `/pay-per-use` in USDC
  ([#1530](https://github.com/Miracle656/veil/pull/1530) and
  [#1531](https://github.com/Miracle656/veil/pull/1531), 29 November), and the
  assistant's allowance ([#1519](https://github.com/Miracle656/veil/pull/1519),
  27 November).

## Repository map

```
contracts/          the v1 wallet and factory (Soroban, Rust), on mainnet
contracts-v2/       the v2 wallet: OpenZeppelin smart account, verifiers, spending limit, recipient list (testnet)
contracts-defi/     the price guard (mainnet and testnet) and the perps market (testnet)
frontend/wallet/    the web wallet (Next.js); every page named above lives here
frontend/mobile/    the Android app (Expo); its newest code is on the branch feat/android-app
frontend/website/   useveilapp.xyz
frontend/docs/      docs.useveilapp.xyz
sdk/                invisible-wallet-sdk, the TypeScript SDK (docs/SDK.md)
packages/agent/     Veil's chat assistant
docs/               one document per feature, and design records in docs/adr/
examples/           starter apps for the SDK
```

## More

- [AGENTS.md](AGENTS.md): the same map, with the commands and conventions, for
  coding agents.
- [docs/adr/](docs/adr): design records, one per decision.
- [SECURITY.md](SECURITY.md) and the
  [contracts' threat model](docs/CONTRACTS_THREAT_MODEL.md).

## License

[MIT](LICENSE)
