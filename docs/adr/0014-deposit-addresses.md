# ADR 0014: Deposit addresses: the person's own wallet, not a shared contract

Status: accepted. Open to everybody on testnet and, since 26 December 2026, on mainnet for addresses
on the spending account (M…).
Date: 2026-12-23

## Decision

A Veil wallet hands out as many deposit addresses as its owner likes, one for each
customer or invoice ([docs/DEPOSIT_ADDRESSES.md](../DEPOSIT_ADDRESSES.md)). Each is
a muxed contract address (W…, CAP-84): the wallet's own contract, and a number.
Five choices shape it:

1. **The one contract is the person's own wallet.** Veil deploys nothing for it.
2. **The number is random and means nothing.** Its name is on the owner's device.
3. **What came in is read from the RPC's events by the browser**, not by a server
   or an indexer.
4. **The Stellar SDK is not given a W address.** Veil writes and reads that form
   itself.
5. **One constant opens and closes it on mainnet.** It is open to everybody there since
   26 December 2026.
6. **A payment is for one network, which is handed in.** What differs by network is in
   one file.

## Why

### The person's own wallet, not a shared contract

- **A shared contract would hold other people's money.** One contract that takes
  everybody's deposits needs a record of who owns what, a way to take money out,
  and somebody who can change it or not. Each of those can go wrong with money that
  is not ours. It would also need an audit.
- **There is nothing for it to do.** Protocol 30 gives every contract 2^64
  addresses, and a Veil wallet is a contract. The transfer pays the wallet itself,
  so there is no second step in which money is swept to its owner, and no fee for
  one.
- **What it costs.** The wallet's address can be read from every deposit address,
  so two payers can see that they paid the same person. A shared contract would
  show that less plainly, and would still show it on chain when the money is taken
  out.

### A random number, and a name kept on the device

- **Counting up would talk.** Address 104 tells its payer that there are about 103
  others, and lets anybody guess the next. A random number of 64 bits does neither.
- **A name on chain or on a server is a record of who pays whom.** It stays in the
  browser. The price is that a cleared browser forgets it, so the list can be saved
  to a file and read back.

### The browser reads the events

- **Horizon and the indexer do not serve.** Horizon names the number in an effect,
  but its feed for one contract would have to be read whole, and SDF says that
  Horizon will be deprecated. Veil's indexer, Wraith, does not keep the number.
- **The RPC forgets after about 7 days.** A server that reads all the time would not
  miss a payment, and it would know every wallet that uses this. What was seen is
  kept on the device instead, and the page says when it may have missed some.
- **Only known tokens count.** Any contract can write an event that names a wallet.
  So only events of the network's own XLM, USDC and EURC contracts are read.

### Our own reading and writing of W

- Veil is on version 14.6.1 of the Stellar SDK, which throws on a W address. Version
  17 knows it. Moving the whole wallet, with real money in it, three major versions
  for one testnet feature was not worth its risk this month.
- The form is small and fixed by SEP-23, and its two published examples are in the
  tests, as are the bytes the Stellar CLI makes for a payment to one.
- When the SDK is moved up, `sdk/src/muxedContract.ts` and the last step of
  `lib/muxedPayment.ts` can go.

### One network, handed in

- **A payment for the wrong network must not be possible**, and not only unlikely. So the
  code that pays never asks which network the wallet is on. It is given one. The
  passphrase, the RPC, the assets and the fees follow from it, the RPC is asked whether it
  is that network, and the signed payment carries the network it is sent to.
- **Testnet's fees must not reach mainnet.** Testnet's room for a fee, 10 XLM, is worth
  nothing there and is real money here. Each network has its own numbers, side by side in
  `frontend/wallet/lib/depositNetworks.ts`, and mainnet's have a limit above which nothing
  is signed.
- **The finished bytes are read again before they are signed.** They are changed after the
  Stellar SDK has made them, so what the SDK checked is not what is signed.
- **On mainnet the wallet that is paid is looked up first.** Real money only goes to a
  wallet that is on Stellar. On testnet an address works before that, which is part of what
  there is to try.

### A public page that can pay

- Few wallets can pay a W address yet. An address alone would leave most people with
  a text that their wallet refuses. The pay link says what is asked for, who can pay
  it and how, and shows when it was paid.
- "Pay with Veil" hands the payment to Send, for somebody who has a Veil wallet or makes
  one on the way. It is the same code that pays, and a passkey signs it.
- "Pay with test money" is for somebody who wants to see it work, with no wallet. It
  checks that the network is testnet before anything else, and signs for testnet
  alone. Its key is made on the page and never stored.
- The link is anybody's to write. Its words are shown as the sender's, as plain
  text, never in the page's title, and a link that is wrong in any part shows no
  address.

## Added on 23 December 2026: addresses on the spending account

The website cannot move money out of a wallet contract that the Android app set up. On the
website such a wallet got W addresses, was paid, and its owner could not use the money
there. So there is a second kind, a muxed account address (M…, CAP-27) on the spending
account. It is the only one that is made on mainnet. On testnet it is made for a wallet
that the website cannot move money out of, and the others keep W. The rule is one
function, and an address never changes from one kind to the other.

The idea of the W kind stays what it was: one contract, the person's own, with an address for
everybody. It works on testnet, and mainnet can learn it by one constant
(`CONTRACT_ADDRESSES_ON_MAINNET`) when more wallets can pay it.

The M kind gives up "one contract", and gives money that can be used at once, a cheaper
payment, more wallets that can pay it, and a history that is not gone after 7 days.

What else was decided with it:

- **Not a choice on the screen.** The person would have to know how their wallet was set up.
  When Stellar does not say how, nothing is made: a guess could take money to where it cannot
  be used.
- **Read from Horizon, and not from the RPC's events.** Horizon names the number on every
  kind of payment and keeps it for far longer. The reason against it above was the feed of a contract.
- **One classic payment, checked again before it is signed.** Send pays such an address for
  everybody on both networks, as exchanges give them out too.
- **An address of one's own can be paid from the same account.** It moves nothing, and the
  ledger has the payment with its number. So a person can try an address with one wallet.
  The screens say that it came from the same account.

## What it does not do

- **Prove who paid, or why.** Anybody can pay any number.
- **Hide anything.** See [ADR 0006](0006-stealth-payments-veil-wallet.md) for
  payments that do.
- **Send real money to a W address.** That kind is closed on mainnet.
- **Match a payment from an asset's own issuer**, which Stellar records as a mint.

## Opened on mainnet

`DEPOSITS_ON_MAINNET` in `frontend/wallet/lib/depositsOpen.ts` is true, and deposit addresses
are open to everybody there since 26 December 2026, after an address was paid there with real
money. The owner's page, the pay page, Receive and Send all go by it. The limit for one payment
from a pay link (`mostAtOnce` in `lib/depositNetworks.ts`) stays at 10 until the owner changes it.

W addresses stay closed there (`CONTRACT_ADDRESSES_ON_MAINNET`). Before that changes: pay one
with real money, and ask the RPC that is configured for mainnet how many ledgers of events it
keeps.
