# ADR 0009: A recipient list on v2 allowances

Status: accepted, on testnet. Nothing here is on mainnet.
Date: 2026-12-15

## Decision

An allowance (ADR 0008) can also be limited to a list of recipients. Veil's
own policy contract, `contracts-v2/recipient-allowlist-policy`, goes next to
the spending-limit policy on the allowance rule. OpenZeppelin's account
requires every policy on a rule to pass, so a payment must be both within the
limit and to a listed address.

| Part | Value |
|---|---|
| Installed on | A `CallContract(<token>)` rule only, like the spending limit |
| Passes | `transfer(from, to, amount)` where `to`, or the base address of a muxed `to`, is on the list |
| Refused | Any other recipient, any other function (`approve` included), a call with no authenticated signer |
| List | 1 to 20 addresses when granted, none repeated; kept per wallet and per rule |
| Changed by | `add_recipient` and `remove_recipient`, which need the wallet's own authorization |
| Events | On install, add, remove and uninstall. None on a payment. |

## Why our own contract

OpenZeppelin stellar-accounts 0.8.0, the audited release the v2 wallet is
built on, ships three policies: simple threshold, weighted threshold and
spending limit. Upstream, a "recipient guard" policy appears to have been
merged around 2 December 2026, after 0.8.0. The next release, v0.9.0-rc.1
(4 December), is described by its authors as not yet audited and not ready
for use in production. Moving the whole wallet to a release candidate for one
policy is the larger risk. So this is a small policy written
against the 0.8.0 `Policy` trait, in the shape of the library's spending limit.

## What it is for

- The assistant paying for APIs and data from a short list of providers.
- A subscription that should only ever pay one merchant.
- A second device with a shopping budget that cannot be sent to a stranger.

## What it does not do

1. **It does not check what is bought** or whether the merchant delivers. It
   decides who may be paid, and the spending limit decides how much.
2. **It does not protect against theft of the owner's keys.** Rule 0 has no
   list, as in ADR 0008.
3. **A listed address is trusted as a whole.** A muxed recipient counts as its
   base address, so listing an exchange's account lets the key pay any
   customer ID under it. List the narrowest address there is.
4. **An empty list pays no one.** Removing the last recipient pauses the
   allowance; it does not remove it.

## Rules that must hold

1. Put a list next to a spending limit on the same rule. A list alone limits
   who, not how much. The contract accepts a list on its own; the SDK's
   `allowanceGrantArgs` always includes the limit.
2. Only the wallet's own two keys can change a list. An allowance rule is
   pinned to its token, so the limited key cannot authorize a call to the
   policy contract. This is tested in the contracts and on testnet.
3. List base addresses. The SDK refuses a muxed (M...) address.
4. A payment emits no event from this policy. A stock x402 facilitator
   refuses a payment whose simulation shows contract events other than the
   token's own transfer, and the spending limit still emits one. Veil's own
   facilitator reads only the token's events (docs/X402_FACILITATOR.md).

## Audit status

Veil's own code; nobody has audited it. It uses the `Policy` trait and the
types of OpenZeppelin stellar-accounts 0.8.0, which are in that release's
audit scope.

## Built

Built during Stellar Hacks: Full Orbit, on 15 December 2026.

- `contracts-v2/recipient-allowlist-policy` (13.9 KB), deployed on testnet
  (see `contracts-v2/deployments.json`).
- Contract tests in `contracts-v2/tests/src/allowlist.rs`:
  - only listed recipients are paid, and the limit still applies;
  - muxed account addresses and muxed contract addresses count as their
    base address;
  - the owner changes the list only with both keys, and the limited key
    cannot change it at all;
  - the owner is not limited by the list;
  - on its own, the list still refuses anything but a transfer, `approve`
    included;
  - a list must be sound (not empty, no repeats, at most 20) and go on a
    rule for one token;
  - the list is removed with its rule;
  - the account accepts the SDK's encoding of a grant with both policies.
- SDK: `allowanceGrantArgs({ recipients })`, `allowanceRecipientArgs` and
  `MAX_ALLOWANCE_RECIPIENTS` in `sdk/src/v2/allowance.ts`.
- `npm run v2:e2e` with `VEIL_V2_SPENDING_LIMIT` and
  `VEIL_V2_RECIPIENT_ALLOWLIST` set. It grants an allowance with both
  policies, pays a listed merchant, and is refused paying an unlisted one. It
  is also refused when the limited key adds a recipient itself. The owner then
  adds that recipient, the key pays it, and the owner removes the allowance.

The screen was built on 17 December 2026, also during the hackathon.

- `/agent-limits` in the web wallet (testnet), opened by the "Agent limits"
  card in DeFi mode. Logic in `frontend/wallet/lib/v2/agentLimits.ts`. On a
  test wallet made for the visit, the owner sets a daily limit and picks the
  shops, adds and removes shops or any other address, and takes the key away,
  each with one passkey prompt. The agent then tries to pay each shop and to
  change its own list, with no prompt, and the screen shows what the wallet
  decided. It names each refusal from the contract's own error code:
  not on the list (4203), over the limit (3221), not a call the key may sign
  (3002), and no key any more (3000).
- Veil's fee payer (`docs/V2_FEE_RELAY.md`) now also pays for `add_recipient`
  and `remove_recipient`, when the wallet named in the call signs it. Before,
  it paid only for calls to the wallet itself, and a list change is a call to
  this policy.
- The screen is offered where `/v2-test` is: in development, and in a
  production build only with `NEXT_PUBLIC_V2_TEST`. Elsewhere the card opens
  the feature's own page, which says so.

## Measured on testnet (2026-12-15)

| Step | Fee |
|---|---|
| Granting an allowance with both policies | 0.093 XLM |
| First payment to a listed merchant | 0.159 XLM: 4.0 M instructions, 2.0 KB transaction |
| First payment under an allowance without a list, same run | 0.137 XLM: 3.4 M instructions, 1.7 KB transaction |
| The owner adding a recipient | 0.009 XLM |

The list adds about 0.02 XLM and 0.7 M instructions to a payment. Testnet
fees move from day to day, so compare figures from one run.

## Through the screen on testnet (2026-12-17)

A run of `/agent-limits` on localhost with a test passkey, limit 3 XLM a day.
Veil's fee payer paid every fee; the wallet's balance went from 20 XLM to
17 XLM, exactly the three payments it made.

| Step | Result |
|---|---|
| Create the test wallet | `50259cffb8fefff6ec8d4013e1c50f4d2cf5455c5ae3eb7a074490ad88caf304`, 0.0675 XLM |
| Give the agent a key: 3 XLM a day, Cafe only | `19e6bd41c95931e1e78af0df24886e507e2796d0fb4bbb2f02b72540f6a4a1c3`, 0.2676 XLM |
| The agent pays Cafe 1 XLM | `56102e7aaf19d0a6c89436f0a723552eb05e12be1193c6b861b65286b8bff050`, 0.2270 XLM |
| The agent pays Bookshop, not on the list | Refused: not on the list |
| The agent adds Bookshop to its own list | Refused: not a call its key may sign |
| The owner adds Bookshop | `a5b36ace6971a868e68b319cd3331098e4b21a8b086717904da1480237f84af5`, 0.0117 XLM |
| The agent pays Bookshop 1 XLM | `16e371c37b1a27da4d886cfb7be10e17e1d8c7a4d4b1c27d8e02869b1a006928`, 0.0184 XLM |
| The owner removes Cafe | `599e5c7457656f60567dd26f2b1b92a1bed96fdd50c1e7cce34611420a4f2ac2`, 0.0024 XLM |
| The agent pays Cafe | Refused: not on the list |
| The agent pays Bookshop 1 XLM, its third | `4f3eab560279383520e54e7cc9e2d0e487ff578c9513447c8f487cab28fc6010`, 0.0184 XLM |
| The agent pays Bookshop again | Refused: over the limit |
| The owner adds a pasted address | `01f55105cea5c158e572175218868026a75f72d633578b16cd5bd2cb36dee9e1`, 0.0117 XLM. A muxed address was refused on the screen first. |
| The owner takes the key away | `af2bdc516d737c6fdff4ac2d61f1480e0b36a4bf7aa74cf22752db2f1582e2a8`, 0.0039 XLM |
| The agent pays Bookshop | Refused: no key any more |

## Buying over x402 (2026-12-17)

On `/agent-limits` the agent can also buy from each shop's paid API over x402,
under the same key, limit and list. Veil's own x402 facilitator settles those
payments: stock facilitators refuse the spending limit's
`spending_limit_enforced` event (x402 issue #3764). The facilitator, its checks
and a testnet run, in which the wallet refused four of seven purchases and
settled three, are in docs/X402_FACILITATOR.md. Built on 17 December 2026,
during the hackathon.

## The assistant decides (2026-12-17)

On the same screen you can ask Veil's assistant, which runs on Claude, in
words. It decides what to buy. The page buys over x402 with the agent's key,
which never reaches the server. Claude is not told the limit or the list, so
the wallet's refusals are the chain's, not the model's. The design, its checks
and a testnet run, in which the wallet settled three of Claude's purchases and
refused two, are in docs/AGENT_ASSISTANT.md. Built on 17 December 2026, during
the hackathon.

## Not built

- Veil's main assistant, the chat at `/agent`, holding a key like this. Only
  the screen's assistant uses one, with a key made for the visit.
- The screen in the mobile app.
- Paying under these policies through a stock x402 facilitator. They refuse the
  spending limit's event until x402 PR #3399 or a fix like it is released.
- A limit across tokens or in a currency value, as in ADR 0008.
