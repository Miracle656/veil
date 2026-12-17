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
4. A payment emits no event from this policy. An x402 facilitator refuses a
   payment whose simulation shows contract events other than the token's own
   transfer. The spending limit still emits one; see "Not built".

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

## Measured on testnet (2026-12-15)

| Step | Fee |
|---|---|
| Granting an allowance with both policies | 0.093 XLM |
| First payment to a listed merchant | 0.159 XLM: 4.0 M instructions, 2.0 KB transaction |
| First payment under an allowance without a list, same run | 0.137 XLM: 3.4 M instructions, 1.7 KB transaction |
| The owner adding a recipient | 0.009 XLM |

The list adds about 0.02 XLM and 0.7 M instructions to a payment. Testnet
fees move from day to day, so compare figures from one run.

## Not built

- App screens to choose and edit recipients.
- Paying through an x402 facilitator from the wallet under these policies. The
  spending-limit policy emits `spending_limit_enforced`, which stock
  facilitators reject (x402 issue #3764). Veil's own facilitator, or a patched
  one, is needed.
- A limit across tokens or in a currency value, as in ADR 0008.
