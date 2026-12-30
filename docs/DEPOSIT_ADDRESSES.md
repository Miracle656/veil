# Deposit addresses: one wallet, an address for each customer

Status: open to everybody, with test money and, since 26 December 2026, with real money, in the web wallet at
`/receive/addresses` and `/pay/<address>`. What holds with real money is in
[On mainnet](#on-mainnet).
Built: 23 December 2026, for Stellar Hacks: Full Orbit (idea 14, "One contract, a
million deposit addresses").
Why it is built this way: [ADR 0014](adr/0014-deposit-addresses.md).

Somebody who is paid by many people needs to know which payment is whose. With a
Veil wallet they give each customer or invoice an address of its own. Every one
of them pays the same wallet, straight away, and the wallet says which one was
paid. Nothing is deployed for it, and nobody holds the money in between.

It is for a person or a small shop that sends invoices, sells to people it does
not meet, or wants to tell tips from rent. It is not a service that takes
deposits for other people.

**There are two kinds, and nobody has to know it.** W stands on the wallet's own contract,
and is what this was built for: one contract, and an address for everybody. M stands on the
wallet's spending account. [Which one when, and why](#the-other-kind-on-the-spending-account).
[Who can pay each](#who-can-pay-one-and-who-cannot-yet).

## What an address is

A **muxed contract address** starts with W and has 69 characters. It holds two
things: the wallet's own contract address (C…), and a number of 64 bits. It came
with Stellar's Protocol 30 ([CAP-84](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0084.md);
the text form is [SEP-23](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0023.md)).

When a Stellar Asset Contract's `transfer` pays one:

- the balance goes to the plain contract, whatever the number is;
- the number is written in the payment's event, as `to_muxed_id`;
- the wallet's contract is not called. It need not even be on chain yet: every
  payment in [the run below](#the-run-on-the-wallets-contract) came in before the wallet's contract was
  there.

So the number is a label on a payment. The balance does not know it.

### The other kind: on the spending account

A **muxed account address** starts with M. It holds the wallet's spending account
(G…) and a number, and it is older: [CAP-27](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0027.md),
on Stellar since 2020. What it is paid lands in the spending account, where it can
be sent and swapped at once. Nothing has to be moved first.

A person never chooses between the two, and the page does not make them. One
function decides (`kindOfNew` in `lib/depositKind.ts`):

| Where | The wallet | A new address |
|---|---|---|
| Mainnet | any | M |
| Testnet | set up by this website, or not on Stellar yet | W |
| Testnet | set up by the Android app, with another passkey, or with other settings | M |
| Testnet | Stellar does not answer | none yet: the page says so, and asks again |

The website can move nothing out of a wallet contract that the Android app set up.
So on such a wallet a W address would take money to a place where it cannot be used
on the website. An address that is on a list already stays what it is. The list says
of a W address on such a wallet that only the app can move what comes in to it.

**Before one is made**, the browser must have the key of the spending account, and the
account must be on Stellar and able to hold what is asked for. If not, the page says
what is missing and leads to it, and the form is as it was when the person comes back. The
pay page looks the account up too, and shows nothing to pay until it can take the payment:
the network would refuse it. A payment that came in before is still said to be paid.

**The key.** On mainnet, when neither the passkey nor the 12 words make the key of the
spending account again, the form and the address say so. Such an address can be paid for
years, and the money would be lost with that browser's data. A W address is made only after
the wallet was looked up once more, as the phone app may have set it up meanwhile. An
address on another account than this browser's is not shown to be given away.

**What came in** is read from Horizon, by the number it names: `to_muxed_id` on a payment
and on both path payments, `into_muxed_id` on an account that is closed into this one, and
`destination_muxed_id` in the `asset_balance_changes` of a contract call. Opening an account
cannot carry a number. Horizon keeps an account's payments for far longer than 7 days, so
nobody has to come back every week. Only XLM, and USDC and EURC of their known issuers,
count. When Horizon is more than about two minutes behind the network, its answer counts
as none: "Waiting for the payment" would be a guess, and somebody could pay twice.

## What a person sees

**The owner**, at Receive, then **Deposit addresses** (`/receive/addresses`):

1. A name that only the owner sees ("Kemi", "Invoice 104"). If they like, an asset
   (XLM, USDC or EURC), an amount, and a few words to the payer. It asks for no
   passkey, as nothing is signed or sent.
2. The address, its QR, and a pay link to copy or share.
   On a phone the buttons come before the QR, because the link is what to send.
3. The list. Each address is Waiting, Part paid, Paid, or Paid more than asked.
   One that asks for no amount says "Came in", because more can always come. Each
   payment shows its payer and links its transaction. The page looks again about
   every 6 seconds while it is seen.
   An address that has all it asked for is finished, and opens as a receipt
   (`components/deposit/Receipt.tsx`): the amount, who paid and when, and the
   transaction, and by how much it is more than was asked for. The QR, the address and
   the pay link are not there, as somebody could pay twice with them. **Show the address
   again** brings them back, and says that it was paid already. An address that asks for
   no amount is made to be paid again, so it keeps them.
4. Home and Activity show the payment under its name.

Before the first address, an example says what they are for: two payments to one
address for everybody, beside the same two to an address each
(`components/deposit/BeforeAfter.tsx`). It stands above the form, and is gone once there
is a list. On mainnet a visitor with no wallet sees it too, before they are asked for one,
and **Try it with test money** leads to the same page on the test network.

**The payer** opens the pay link. They need no wallet and no passkey. The page
says what is asked for, on which network, and to which address. It turns to Paid
by itself, and says so to whoever opens the link later. Until it knows what came in,
while a payment from here is on its way, and once it is paid, it shows no QR, no whole
address and no command. Only on mainnet, after 10 seconds without an answer, do they
come, with a warning. An address that asks for no amount never turns to Paid: it shows
what came in so far and can be paid again, so that nobody takes another person's
payment for their own. On testnet it has a
button, **Pay with test money**: the page makes a throwaway account with
Friendbot and pays from it. **Pay with Veil** opens Send with everything filled in, on
the link's network. Whoever has no wallet there makes one on the way, and comes back to
the payment. The rest of the page is for other wallets: the QR, the whole address, and
the Stellar CLI command filled in.

The link is `/pay/<W address>?n=testnet&asset=XLM&amount=5&for=<words>&from=<ledger>`.
The owner's private name is never in it. What the page reads from a link is
checked first (`readPayLink`): a damaged link shows no address and nothing to pay.

## How it works

| Part | Where |
|---|---|
| Making and reading a W address, with no imports. A text that does not encode back to itself is refused | `sdk/src/muxedContract.ts` (`@veil/muxed-contract` in the web wallet) |
| The list, the pay link, the file | `frontend/wallet/lib/depositAddresses.ts` |
| Which of the two kinds is made | `lib/depositKind.ts`, `hooks/useAddressKind.ts`, by how the wallet is set up (`lib/walletSetup.ts`) |
| Making and reading an M address | `lib/spendingAddress.ts` |
| What a spending account can take now | `lib/spendingReady.ts`, `hooks/useSpendingAccount.ts` |
| Reading what came in | `lib/muxedDeposits.ts`, and `lib/accountDeposits.ts` for M |
| Making, signing and sending a payment to a W address | `lib/muxedPayment.ts`, for Send and for the pay page |
| What differs by network: fees, limits, how often it looks | `lib/depositNetworks.ts` |
| Whether the wallet that is paid is on Stellar | `lib/depositPayee.ts`, `hooks/useDepositPayee.ts` |
| Paying with test money | `lib/payWithTestMoney.ts` |
| What Send makes of a W address or a pay link | `lib/depositToPay.ts`, `app/send`, `components/deposit/SendTo.tsx` |
| Whether mainnet is open | `lib/depositsOpen.ts` |
| The owner's screen | `app/receive/addresses`, `components/deposit/`, `hooks/useDeposits.ts` |
| The pay page | `app/pay/[address]`, `components/deposit/pay/` |
| Names in Home, in Activity and on the page of an asset | `lib/depositActivity.ts` |
| What stands where this website cannot sign for the wallet's contract: passkeys, paper backup, guardian, allowance | `components/SetUpElsewhere.tsx`, by `isNotFromHere` in `lib/walletSetup.ts` |

**The number** is random, 64 bits, never 0 and never counted up. So one address
says nothing about how many there are, or what another one is.

**Reading.** Stellar's RPC cannot search for a number. Veil asks `getEvents` for
every `transfer` of XLM, USDC and EURC, by their own contracts on that network, to
the wallet. It then keeps the events whose `to_muxed_id` is a number. Another
token, or a number that is text or bytes, is ignored. Each event counts once, by
its id, and amounts are added as whole numbers of the smallest unit.

**Sending.** The Stellar SDK that Veil uses (14.6.1) cannot build, read or sign a
transaction that holds a W address. So the payment is built and simulated to the
plain contract, and then the W address is written over it in the finished bytes. A
test holds the bytes that the Stellar CLI makes for the same payment, and Veil's
are equal to them.

Before it is signed, the finished bytes are read again and compared with what was
asked for: one transfer, of that amount, in that asset's own contract, from that
account, to that wallet with that number in both of its places, with nobody else's
agreement and an end to its time. Anything else is not signed.

On testnet a payment bids 0.1 test XLM at most for its place in a ledger, and pays what the others
in that ledger make it cost. With the smallest bid, 0.00001 XLM, one of ours was taken by
the network and never reached a ledger: see [the run from Send](#the-run-from-veils-own-send).

## Send

Veil's own Send takes a W address, or its whole pay link, in the field where any other
address goes: typed, pasted, scanned, or from a photo of a QR. A link fills in the
address, the asset and the amount, and shows its note as the sender's words. A link
that is wrong in any part fills in nothing. Under the field stands whose wallet the
address pays, or that it is an address of one's own. Another amount or asset can be
paid than was asked for, and Send then says what was asked for.

What stands on the review is what is signed. The payment goes from the spending
account, through `lib/muxedPayment.ts`, after the passkey. A payment whose number was
lost on the way would come in without a name, so it is not signed unless the number is
in its two places. There is no memo, and no Veil fee.

**Never the same payment twice without a word.** `lib/depositsPaid.ts` writes a payment
down in this browser just before it is sent. While nobody knows what became of it, Send
and the pay page say so, link to it, and do not offer to pay that address again. They look
it up until it is in a ledger, or until its 90 seconds are over by the network's own
clock. When another tab pays the address while a payment stands on the check, or while it is
being approved, the second one is not sent. When a link asks for an amount, Send also looks
once whether it came in already. It says "This was paid already", or fills in the rest alone.

**The fee, on testnet.** A payment costs the payer 0.0007 to 0.0163 XLM in the runs below. But what is
signed allows about 10.1 XLM. What a contract stores on testnet can cost more by the time
the payment reaches a ledger, and one that allows too little fails. The whole of it must
be in the account as the payment is made, and what is not used comes back in the same
ledger. So Send keeps about 11 XLM out of what can be sent to a W or a C address there, and says so.

**One network at a time.** A link for the other network than the wallet is on fills in
nothing. Send offers to go there, and comes back to the same payment. A W address or its
link for mainnet is refused, in words.

The payer's history names the W address, from the number that Horizon gives.

## Paying an address that starts with M

An **M address** is the same idea on an ordinary account (G…): the account and a
number of 64 bits in one text ([CAP-27](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0027.md)).
Anybody can give one out, exchanges too. Veil's Send pays them on testnet and on
mainnet, for everybody: typed, scanned, from the contacts or from the history.

- It is one classic payment with the M address as its destination
  (`lib/spendingPayment.ts`). Before it is signed the finished bytes are read again:
  account, number, asset with issuer, amount, sequence, deadline, fee, and nothing beside them.
- Veil's own fee is worked out before the check: it is there only when the account covers the
  payment, that fee and the network's bid for both. The check shows what is signed.
- A request that names its asset, from another app or in a link, opens on that asset, XLM too.
- The account must be on Stellar and must be able to hold the asset. Otherwise Send
  says what is missing and signs nothing: a payment that opens an account cannot carry a number.
- It takes no memo, as the number says who paid. One that was typed before is taken
  out, with a word. A memo that came in the same request stops the payment until the person removes it.
- One that may still go through is not paid again until that is known.
- A person can pay an address of their own from the same account. It is a real payment with
  its number, and a way to see an address work with the one wallet they have. The money goes
  out and comes back, so Send says that only the network fee is spent, and takes no fee of
  Veil's. The list shows the address as paid, from the same account. Home and Activity show
  it under its name, from yourself, with no plus before the amount.
- A pay link of one (`/pay/M…`) is a deposit address of Veil's, and follows
  [the same rules](#on-mainnet) as the others.

Paid on testnet on 24 December 2026, from a production build in a browser. The
account that was paid asks for a memo (SEP-29), and `to_muxed_id` on Horizon has the number:

| Paid by | What | Transaction |
|---|---|---|
| Send, typed | 3.1234567 XLM | `8979c430595b154ec747c64c68c2b589daf08c1179c9482273dbc9d57bd5915b` |
| Send, after a memo was typed | 0.5 USDC | `d7c5c7f40ccf73fe11d3e2783ba221ac7a6292357d31994d3b3b2f9cc0f05c59` |
| Send, from the pay page | 7 XLM | `8bda73b92f2c3a30ec32cec1359df18ee4db2c69f669d4f30d263923d00b8973` |
| The pay page's test money | 5 XLM | `2ef73781ba16bdd7fb612327264a8e674a496e1fe90cdef41052d5e10070843b` |
| The pay page's test money | 1.25 USDC | `15d1161c7f4ab70f7c02c5bf12f1acf067c1261069380c0aa3d20c69c5b972e1` |

## On mainnet

It is open to everybody since 26 December 2026, for M addresses. It was tried with real money first: 1 USDC came in
under its name, with the right sum. `DEPOSITS_ON_MAINNET` in `lib/depositsOpen.ts` is the one
line that opens and closes it. The owner's page, the pay page, Receive and Send ask the same
function (`depositsAreOpen`). When it is closed, the owner's page offers the test network, and
the pay page and Send refuse a link for mainnet.

### What each person meets there

| | What Veil does |
|---|---|
| The spending account is not on Stellar yet | No address is made, as a payment to it would be refused. The page says to send it about 2 XLM first, and **Look again** goes on without loading the page |
| It has not turned on USDC or EURC | The form says which assets it can take, and leads to Assets and back with what was typed. An address that asks for another one is not made |
| Its key is in this browser alone, or of an older kind | The form, the address and the receipt say so |
| The wallet came back with its passkey, with its 12 words, or was made by the phone app | A new address stands on the spending account that this browser has the key of. When the key is not here, the page asks for the passkey, or for the 12 words |
| The browser is cleared, or the wallet is opened somewhere else | The names are gone, unless they were saved to a file. The addresses still work and the money is in the account. The page says so beside the list |
| The payer's wallet or exchange refuses an M address | The pay page says which ones can pay, and to use Veil or ask for another way |
| It leaves the number out | The money arrives in the account without a name, and is in Activity. The pay page and the owner's page cannot match it, so both say this beforehand: the payer is told what to check before sending, and not to pay again |
| Less, more, twice, or in another coin | Part paid with what is still to come, or by how much it is more. Another coin is listed apart, and does not count |
| The link is for the other network | The link decides what is shown. **Pay with Veil** says that it moves the wallet to that network, and Send fills in nothing until it is there |
| The wallet is moved to the other network | The page is loaded again. Each network has its own list, and an address stays on the one it was made on |

**How the two networks are kept apart.** A payment is made for one network, which is
handed in and never looked up again. Its passphrase, its RPC, the contracts and issuers of
its assets and its fees all follow from that. The RPC is asked which network it is before
anything is signed. What is signed names its network, and is sent there and nowhere else.
A signature over mainnet's passphrase counts for nothing on testnet, and the other way
round. Every number that differs is in `lib/depositNetworks.ts`.

**New addresses there are M alone.** The kind that starts with W is closed on mainnet, by
`CONTRACT_ADDRESSES_ON_MAINNET` in `lib/depositsOpen.ts`. Its code
stays, and is tested. What follows about W addresses on mainnet is for when that changes.

**Real money only goes to what is on Stellar.** The pay page looks up what is behind the address
first, and until it is found there is no address, no QR and no button. Send does the same
on its form, and once more just before it signs. When the network does not answer, nothing
can be paid.

**While it is new**, Send pays a pay link at most 10 XLM, 10 USDC or 10 EURC at a time
(`mostAtOnce` in `lib/depositNetworks.ts`). A larger one is paid in parts, and the owner's form
and the pay page say so. Anybody can pay any amount from elsewhere.

### What it costs on mainnet

Read there on 23 December 2026, with dry runs that send nothing, from accounts that hold
all three assets to a wallet that is on Stellar:

| | Fee for the work and the storage |
|---|---|
| A payment to a wallet that has held the asset before | 0.0011 XLM |
| A wallet's first payment in an asset | 0.0443 XLM: the network charges for the new balance |

- The simulated event has the number, as `to_muxed_id`, for all three assets.
- The bid for a place in a ledger was 200 stroops (0.00002 XLM) for 99 of 100 contract
  calls in one reading, 5,000 in another, minutes later, and 500,000 for some minutes the
  same day, while 95 of 100 still bid 200. Veil bids 0.01 XLM, as it does for everything on
  mainnet, or twice what 99 of 100 bid when that is more, and never more than 0.1 XLM. The
  others in the ledger decide how much of it is paid.
- Veil signs for what was simulated, a quarter more, and 0.01 XLM. With the usual bid that
  is 0.021 or 0.075 XLM in all, and with the highest 0.111 or 0.165. What is not used is not
  paid. All of it must be in the account, so Send keeps 0.2 XLM free, and says so before the
  passkey.
- **Never more than 0.5 XLM.** That is three times the most of these. Above it Veil refuses,
  and says so.
- Moving what came in to the spending account took 0.012 to 0.023 XLM in dry runs, without
  the check of the passkey, which they leave out. Putting a wallet on Stellar took 0.079 XLM.
  The screens say "usually less than" 0.05 and 0.2 XLM.

The bytes that Veil signs were compared with the Stellar CLI's (30.0.1) for the same
payments, in all three assets: the same transaction, the same hash and the same signature.
They were signed with a key that never held anything, and never sent.

### When a provider does not answer

- The site's proxy (`/api/rpc/mainnet`) leaves a provider that does not answer after 6
  seconds, or 12 for events, and asks the next. The page waits 15 for all of it. The last
  provider has 20 seconds, and so has each one for what is sent, as it always was: the next
  could refuse what a slow one has taken.
- **A lost answer is not a refusal.** When a try to send got no answer and the next one is
  refused, the first may have been taken. The proxy says so in a header when it happened
  behind it. The payment is then looked up until its time is over by the network's own clock,
  and until that is known Veil does not pay the address again.
- An address is not made on mainnet without the network's last ledger, which its link carries
  as `from`. Without it, whoever pays would wait for a week of ledgers to be read.

### Reading events on mainnet

- **7 days there too.** The four public RPCs behind Veil's own (`lib/rpcFailover.ts`) all
  say 120,960 ledgers, which was 7.0 days. A provider that is configured in front of them
  can keep another number, and is to be asked (`getHealth`) before W addresses are opened there.
  M addresses are read from Horizon, which keeps payments for far longer.
- One look for what is new is one request, with an answer of about 200 bytes. Everybody's
  wallet shares the RPC there, so the owner's page and the pay page look every 15 seconds,
  and not every 6 and every 3 as on testnet.
- **Going far back is slow.** The RPCs give up on 5,000 to 10,000 ledgers after 10 seconds
  of work, so Veil asks mainnet for 2,000 at a time. In our tries it read the last hour in
  one request and under a second, a day in 9 requests and 12 to 15 seconds, and three days
  in one to two minutes. So the owner's page says to stay until it shows its last look, and
  the page of a link that is some days old takes that long to say whether it was paid. After
  10 seconds it says so, and can be paid all the same (`waitToKnowMs`). What was read is kept, and the next look goes on from there. Home alone, which looks for 20
  seconds, is not enough after some days away.

## Check it yourself

You need the [Stellar CLI](https://developers.stellar.org/docs/tools/cli/install-cli),
30.0.1 or later. What an address holds:

```bash
stellar strkey decode WCIUJN53FOEYBGZTSEPD3NT2Y26C6IG7SGR3GSU6FJRE5P2XYNIF2O7YYSYLDVLDDVA2I
```

It prints the contract's id and the number, `4321420105638830877`.

Pay one of your own. The pay page gives the command filled in; this is its form,
with test XLM. The amount is in the smallest unit, 7 decimals, so this is 5 XLM:

```bash
stellar keys generate payer --network testnet --fund
stellar contract invoke --network testnet --source-account payer \
  --id CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC -- transfer \
  --from payer --to <the W address> --amount 50000000
```

Horizon names the address that was paid, by itself and without Veil:

```bash
curl -s https://horizon-testnet.stellar.org/transactions/7cb86638a23a1a4fb62b6fc376ebc32dbd8db065930446e362528f145990ad8c/effects \
  | grep contract_muxed
```

It prints `contract_muxed`, the W address above, and `contract_muxed_id`, the
number. Veil itself does not read Horizon for this.

## Who can pay one, and who cannot yet

### An address that starts with M

| Payer | |
|---|---|
| Veil's own Send | Yes, on testnet and mainnet, in anything the account can hold. [Tried](#the-run-on-the-spending-account) in XLM and USDC on testnet. One with real money, of 1 USDC, came in under its name |
| The pay page's own button | Yes, on testnet, in XLM and USDC |
| Stellar CLI, Stellar Lab, and any program that uses a Stellar SDK | Yes: one classic payment. Tried with the JavaScript SDK |
| xBull, Albedo | By their public code (read on 18 December 2026). We have not tried them |
| Kraken | It says that it sends XLM to one ([its help page](https://support.kraken.com/articles/360000184543-memo-for-stellar-lumens-xlm-deposits)). We have not tried it |
| Other wallets and exchanges | Some refuse it, and some may leave the number out. The pay page says so |

### An address that starts with W

| Payer | |
|---|---|
| Stellar CLI from 30.0.1 | Yes, from an account (G…). Used in the run below |
| The pay page's own button | Yes, on testnet, in XLM and USDC. Not EURC: a new test account cannot get any by itself |
| Stellar Lab | Its code takes a W address in a token's `transfer` ([laboratory#2254](https://github.com/stellar/laboratory/pull/2254)). We have not tried it |
| Freighter from 5.52.0 | By its [release notes](https://github.com/stellar/freighter/releases/tag/5.52.0). We have not tried it |
| xBull, Albedo | Not yet: their public code takes G, M and C addresses only (read on 18 December 2026) |
| Exchanges, anchors, SEP-7 payment links | Not yet. We found no exchange that sends to one. SEP-6, SEP-24 and SEP-7 do not name this kind of address |
| Veil's own Send | Yes, on the test network, from the spending account (G…). [Tried](#the-run-from-veils-own-send) in XLM and USDC. EURC goes the same way, and only our tests have paid in it |
| A contract (C…), such as a Veil wallet's own | We have only asked the test network with a dry run of the CLI, which signs and sends nothing. It accepted XLM from a Veil wallet's contract to a W address, and the event had the number. Veil has no button for it |

So today a W address is for a payer with one of the first four, or with Veil. That is why the
owner's screen says to send the pay link, which says how to pay, and not the
address alone.

## The run on the spending account

On testnet, 24 December 2026, on the wallet's production build in Chromium, with virtual
passkeys. The wallet was set up through the factory with the Android app's settings, in
[`779d9ce7…`](https://stellar.expert/explorer/testnet/tx/779d9ce7172b666ed37d585867fa2030f59706cef0d7428c853ca7dfce08a0f4).
Its new addresses start with M. Horizon names the number of each payment, and none has a memo:

| What | Came in | Transaction |
|---|---|---|
| "Kemi" asks for 5 USDC. A second Veil wallet opens the pay link and presses **Pay with Veil** | 5 USDC: Paid | [`95fd30fa6cf9fff574795aefcd4b1e26e3cc9a46328e6e06e62983219e6fadd1`](https://stellar.expert/explorer/testnet/tx/95fd30fa6cf9fff574795aefcd4b1e26e3cc9a46328e6e06e62983219e6fadd1) |
| 4 of those 5 USDC sent on from the website, with nothing moved first |  | [`417704afad137be61b4937e8aba9be1a3143759926831e12f510706838759122`](https://stellar.expert/explorer/testnet/tx/417704afad137be61b4937e8aba9be1a3143759926831e12f510706838759122) |
| "Bola" asks for 7 XLM. **Pay with test money** on the pay page | 7 XLM: Paid | [`79c72e7b6077e68b2bd15e80d220a6075895bfb18921731db093b8a2980462d8`](https://stellar.expert/explorer/testnet/tx/79c72e7b6077e68b2bd15e80d220a6075895bfb18921731db093b8a2980462d8) |
| "Chidi" asks for 10 XLM. A payment made with the Stellar SDK | 4 XLM: Part paid | [`b76aef904003a7ad3723121bbb7a52f5e362636679e379b77c274db4ee24c796`](https://stellar.expert/explorer/testnet/tx/b76aef904003a7ad3723121bbb7a52f5e362636679e379b77c274db4ee24c796) |
| "Tunde" asks for 5 XLM. The token contract's `transfer` | 5 XLM: Paid | [`97487b9ffbd29d37c81465a45455402eb295385afeab95687d79058888d630c0`](https://stellar.expert/explorer/testnet/tx/97487b9ffbd29d37c81465a45455402eb295385afeab95687d79058888d630c0) |
| "Ngozi" asks for 2 USDC. A path payment from XLM | 2 USDC: Paid | [`083b2877799de79775a82e2b84943a84ca71d44c668658c1412485ee68a6a651`](https://stellar.expert/explorer/testnet/tx/083b2877799de79775a82e2b84943a84ca71d44c668658c1412485ee68a6a651) |
| "Musa" asks for 5 XLM, and is paid twice. The first | 5 XLM | [`f0dc0a6a9390d18c0dcb3c50bbf8cf261f979fcdc6b9e03a13e75b686187d47c`](https://stellar.expert/explorer/testnet/tx/f0dc0a6a9390d18c0dcb3c50bbf8cf261f979fcdc6b9e03a13e75b686187d47c) |
| The second | 10 XLM: Paid more than asked | [`65e69e03c0e870954310e9c9473eb956872f236c324547d07984a41658a81913`](https://stellar.expert/explorer/testnet/tx/65e69e03c0e870954310e9c9473eb956872f236c324547d07984a41658a81913) |
| "Zainab" asks for 3 USDC. Another asset called USDC, which the account was made to hold | Still Waiting. An account that does not hold it is not paid at all (`op_no_trust`) | [`51311085adacbfa80be9dcca40e165b5885082caa5890b7f706476289d5759d6`](https://stellar.expert/explorer/testnet/tx/51311085adacbfa80be9dcca40e165b5885082caa5890b7f706476289d5759d6) |
| "My own try" asks for 1 USDC, paid from the same account | 1 USDC: Paid, from the same account. The balance stayed 3 USDC, and the page of USD Coin shows it with no minus | [`a486a1e70458a0a14b8c17166a7d0a5b5a47bb53cb7b2e01f72cb487df7c59c7`](https://stellar.expert/explorer/testnet/tx/a486a1e70458a0a14b8c17166a7d0a5b5a47bb53cb7b2e01f72cb487df7c59c7) |
| Another app asks for 5 XLM through Veil Connect, to an M address of a second account. The paying wallet lists USDC first | 5 XLM, and the app is told this hash | [`f26d58090088369a65d1bbbc1280f13044bb0ccf86df05d6748d96d1106e5736`](https://stellar.expert/explorer/testnet/tx/f26d58090088369a65d1bbbc1280f13044bb0ccf86df05d6748d96d1106e5736) |

Home and Activity showed each under its name, and Home had nothing to move. In the same run a
wallet that this website set up still got W addresses. One was paid by the pay page's button
([`35c1d11f…`](https://stellar.expert/explorer/testnet/tx/35c1d11f4f30fd57bb2543450e7fceea629a84c881a0389e1d585606738a7f76)) and one by
Veil's Send from the first wallet
([`291e46a4…`](https://stellar.expert/explorer/testnet/tx/291e46a4d8b4502f7e1bab5f70d42ff2c350c1ef810fa6009181fa12709b97d9)). Then
**Move to spending wallet** brought all 8 XLM over
([`c3af4c96…`](https://stellar.expert/explorer/testnet/tx/c3af4c9669b19f0b5a5f59383f5bf70bcae836c096d7aeecdb17e460ffc6185c)).

## The run on the wallet's contract

On testnet, 23 December 2026, on the wallet's production build in Chromium, with
a virtual passkey and a new wallet,
[`CCIUJN53FOEYBGZTSEPD3NT2Y26C6IG7SGR3GSU6FJRE5P2XYNIF3YLU`](https://stellar.expert/explorer/testnet/contract/CCIUJN53FOEYBGZTSEPD3NT2Y26C6IG7SGR3GSU6FJRE5P2XYNIF3YLU):

| What | Came in | Transaction |
|---|---|---|
| "Ada" asks for 5 XLM. The pay link, opened in a second browser with no wallet, and **Pay with test money** | 5 XLM: Paid on both screens, 13.4 s after the press for the payer and 15.4 s for the owner | [`7cb86638a23a1a4fb62b6fc376ebc32dbd8db065930446e362528f145990ad8c`](https://stellar.expert/explorer/testnet/tx/7cb86638a23a1a4fb62b6fc376ebc32dbd8db065930446e362528f145990ad8c) |
| "Invoice 104" asks for any amount. The same button | 10 XLM: Came in | [`2e1db2882103430a3d98cbd176513fdb3b6e4cac7fda1d72136613180efc3837`](https://stellar.expert/explorer/testnet/tx/2e1db2882103430a3d98cbd176513fdb3b6e4cac7fda1d72136613180efc3837) |
| "Bola" asks for 2.5 USDC. The pay page's command, in the Stellar CLI | 2.5 USDC: Paid | [`8456fc85428b8665a3d64694d5a504d2e973e5a7f314b18dd7884ecaba6da60b`](https://stellar.expert/explorer/testnet/tx/8456fc85428b8665a3d64694d5a504d2e973e5a7f314b18dd7884ecaba6da60b) |
| "Chidi" asks for 20 XLM. The same way, 8 of it | 8 XLM: Part paid, 12 XLM still to come | [`89a5a9342f0544e9c7d07e32ac07288c76364affa4641b63204084b2bda009ec`](https://stellar.expert/explorer/testnet/tx/89a5a9342f0544e9c7d07e32ac07288c76364affa4641b63204084b2bda009ec) |
| The number 424242, which is on nobody's list | 3 XLM: shown with no name, under "Paid to an address that is not on this list" | [`a75a307f53d1834471ac85442806d39fc2868a50532318d55a6fc3371cf859fc`](https://stellar.expert/explorer/testnet/tx/a75a307f53d1834471ac85442806d39fc2868a50532318d55a6fc3371cf859fc) |
| "Bola" once more | 0.5 USDC: Paid more than asked | [`dad436bf987d7b0247c03412e647d3565aa1630bbb3d88a5c3e69cbe08ed2d9d`](https://stellar.expert/explorer/testnet/tx/dad436bf987d7b0247c03412e647d3565aa1630bbb3d88a5c3e69cbe08ed2d9d) |

Afterwards the wallet's contract held 26 XLM and 3 USDC, read with the token
contracts' own `balance`: all of it, the 3 XLM with no name too. Activity named Ada,
Invoice 104, Bola and Chidi, and showed the 3 XLM as "Received". The wallet's
contract went on chain only then, in [`eeb5e3eeb2d56c7c2f8cb5f86a253b694165fb2b532a311fbae125a5be431f0c`](https://stellar.expert/explorer/testnet/tx/eeb5e3eeb2d56c7c2f8cb5f86a253b694165fb2b532a311fbae125a5be431f0c).

Then: the wallet locked by itself after 5 minutes, and unlocking with the passkey
went back to the list. A reload kept it. The list was saved to a file, the
browser's storage cleared, the wallet brought back with its passkey, and the file
read: the four names were back, and what came in was read from the network again.

**Once more, after the corrections.** Two readers had tried to break it. When their
faults were corrected, the whole story was run again the same day, with a new wallet,
[`CBHAKQDDK3FBOHL7BUK7QNGCUOOASQBZZVT25AAI642TP6GPZAE62MIT`](https://stellar.expert/explorer/testnet/contract/CBHAKQDDK3FBOHL7BUK7QNGCUOOASQBZZVT25AAI642TP6GPZAE62MIT):

- "Ada", 5 XLM with the button. Paid after 13.9 s for the payer and 16.9 s for the
  owner: [`cb6b9b60bef543cbed6640e4321e59675d4be85e1c4c969c27f2f8c099b6276e`](https://stellar.expert/explorer/testnet/tx/cb6b9b60bef543cbed6640e4321e59675d4be85e1c4c969c27f2f8c099b6276e)
- "Invoice 104", any amount, 10 XLM with the button, after 10.8 s:
  [`a3d4eef09195a2d5d906a9ad336e008c42ae68d8ca71a7b75c9095aa295544a8`](https://stellar.expert/explorer/testnet/tx/a3d4eef09195a2d5d906a9ad336e008c42ae68d8ca71a7b75c9095aa295544a8).
  A browser that opened the link afterwards was still offered to pay. This run showed
  one more fault: the page did not always know its own payment. It was corrected, and
  another open address paid: [`c5a890d16f37a11845a5d521ed13b267644d3b78536030e2ae96355590bf4c76`](https://stellar.expert/explorer/testnet/tx/c5a890d16f37a11845a5d521ed13b267644d3b78536030e2ae96355590bf4c76)
- From the CLI: 2.5 USDC to "Bola", [`da3f8c3200c176e6490d38aeb059a1df4e030ce3182787616f6be82a2ff5cace`](https://stellar.expert/explorer/testnet/tx/da3f8c3200c176e6490d38aeb059a1df4e030ce3182787616f6be82a2ff5cace);
  8 of 20 XLM to "Chidi", [`215cb6b54b01238b7079623d9af151097cd1e4be74b4d5a1c01e69e790da705d`](https://stellar.expert/explorer/testnet/tx/215cb6b54b01238b7079623d9af151097cd1e4be74b4d5a1c01e69e790da705d);
  3 XLM to number 424242, [`c083b2e5b3efde912459457f2b5f6479fe00706208d6fe9a67c1bab928b6d1d8`](https://stellar.expert/explorer/testnet/tx/c083b2e5b3efde912459457f2b5f6479fe00706208d6fe9a67c1bab928b6d1d8);
  0.5 USDC more to "Bola", [`115fa368aa0231f5cb15f24a667d1678e26f2506fb340d44f356e6422e2ccc56`](https://stellar.expert/explorer/testnet/tx/115fa368aa0231f5cb15f24a667d1678e26f2506fb340d44f356e6422e2ccc56).
- The list was saved, the browser's list cleared, and the file read back: the four
  names and all five payments to them were there, and none was announced as new.
- **Move to spending wallet**, on Home, with the passkey. The wallet's contract went on
  chain, [`fe1b28ed6d80d9563fe4598f032922d773c3a71be87e1239ee1f16445f836584`](https://stellar.expert/explorer/testnet/tx/fe1b28ed6d80d9563fe4598f032922d773c3a71be87e1239ee1f16445f836584),
  and sent all 26 XLM to the spending account,
  [`1b254f2891d2345ec19a2de9a939930ecb95a64620d4cdebf5b304ff02ca2a65`](https://stellar.expert/explorer/testnet/tx/1b254f2891d2345ec19a2de9a939930ecb95a64620d4cdebf5b304ff02ca2a65).
- The answers of the RPC to the purchase of test USDC were cut off
  ([`92b41518b22cb948745a8937356452710c91f4750e4a84593c398ec9561fa3a2`](https://stellar.expert/explorer/testnet/tx/92b41518b22cb948745a8937356452710c91f4750e4a84593c398ec9561fa3a2)): the pay
  page said that nothing was paid, and offered to try again. With the network cut for
  half a minute after a payment was sent, it asked not to be loaded again, went on by
  itself, and paid once.

The same day, with other new wallets:

- three more payments of XLM with the button were Paid on the payer's page after
  10.4, 13.5 and 13.9 s. One of USDC, which the test account first buys on the
  testnet exchange: [`1d9e9373e8c7d73aabd93b0bf167691ec43c3090e72cd62a917499c294214dd2`](https://stellar.expert/explorer/testnet/tx/1d9e9373e8c7d73aabd93b0bf167691ec43c3090e72cd62a917499c294214dd2).
- from the page on mainnet, through **Try it with test money**, a new wallet and
  a first address, to Paid on both sides: 27.5 s, and 27.8 s after the corrections, with
  nobody reading or typing.
- the largest number there is, 18446744073709551615, at a contract that is not on
  chain: [`177cae051baab0f7919efddd932ba86194fae7f331c414d022bbcd839f7e8323`](https://stellar.expert/explorer/testnet/tx/177cae051baab0f7919efddd932ba86194fae7f331c414d022bbcd839f7e8323).

## The run from Veil's own Send

On testnet, 23 December 2026, on the wallet's production build in Chromium, with two
virtual passkeys. Wallet 1, which was paid, was new:
`CCQ77H6I55N23M7SR2JLQK6LI2NDEPUBORXXYPS6EYTOC4IPGXJSMGBV`. Its contract was not set up
on chain yet, so the explorer has no page for it. The payments below are held at that
address.

| What | Came in | Transaction |
|---|---|---|
| "Kemi" asks for 5 XLM. A browser with no wallet opens the pay link, presses **Pay with Veil**, makes wallet 2, and comes back to Send with everything filled in | 5 XLM: Paid in wallet 1 10.3 s after the press, and on the pay page | [`b3c763134bb93bee26f99e48f825a65227f7aa1ad8f86e01f1407333c5c88db7`](https://stellar.expert/explorer/testnet/tx/b3c763134bb93bee26f99e48f825a65227f7aa1ad8f86e01f1407333c5c88db7) |
| "Bola" asks for 2.5 USDC. Wallet 2 pastes the pay link into Send. Its test USDC came from Veil's own Swap, in [`a8af1f435a99c0ac570849d9abe5701ac19bc647d695e75ab6e1c912f0f9910c`](https://stellar.expert/explorer/testnet/tx/a8af1f435a99c0ac570849d9abe5701ac19bc647d695e75ab6e1c912f0f9910c) | 2.5 USDC: Paid in wallet 1 after 7.3 s | [`6f9e5666067080c320ccbaaccb0cbcaf55f92dc92deefb55f83284c186d05b07`](https://stellar.expert/explorer/testnet/tx/6f9e5666067080c320ccbaaccb0cbcaf55f92dc92deefb55f83284c186d05b07) |
| Wallet 1 pays 3 XLM to an address of its own, "Chidi" | 3 XLM, from its spending account to its wallet | [`654e28d2b444f5305cbc6e11f6a6b50e30a969f06a8b91cc16fa243c1954a858`](https://stellar.expert/explorer/testnet/tx/654e28d2b444f5305cbc6e11f6a6b50e30a969f06a8b91cc16fa243c1954a858) |

Horizon names each W address, as `contract_muxed`. Wallet 2's Home and Activity show both
payments with the W address, and the details of the first show it whole, with the wallet it
pays.

On mainnet, where W addresses are closed, with an account made up for it, Send refused the bare W address in words, with
the button to go on switched off. The same amount to a plain address switched it on. The
test link filled in nothing. No payment was sent.

**One that did not arrive.** In a run just before, with the smallest bid, 2.5 USDC to "Bola"
was taken by the network and never reached a ledger. When its time was over Send said "Sent,
not confirmed yet", with the transaction to look at, and did not pay again. No money had
moved. That is why a payment bids more now. The pay page's own button, which had the same small
bid, was tried again with the new one: Paid after 10.3 s, [`8f45a23579da3aa0ce85d060924d129c6eef077f10a2039babbb4a7b90e981be`](https://stellar.expert/explorer/testnet/tx/8f45a23579da3aa0ce85d060924d129c6eef077f10a2039babbb4a7b90e981be).

**What two readers found, and how it is now.** They could make Send pay twice: when the
answers to sending were lost, the pay page offered the same payment again at once. These
were run after the corrections, on the same build as the table above:

| What | What came of it | Transaction |
|---|---|---|
| 5 XLM is sent, and the test keeps it back from the network, as a dropped connection would | The pay page and a second Send both say that it is not confirmed yet, with nothing to press. Sent on about 17 seconds later, both windows find it by themselves. Horizon has one payment. Pasted once more, the link says "This was paid already" | [`3c95ff0eb9ccfc53795f9443b8e8e63d713edd613d4429e2606a6435db80d4f4`](https://stellar.expert/explorer/testnet/tx/3c95ff0eb9ccfc53795f9443b8e8e63d713edd613d4429e2606a6435db80d4f4) |
| Every answer to sending 4 XLM is lost, but the network has it | Sent, after 5.8 s | [`a7db1d287d40fbc816d3cb1a0a27a3d144a69e25b4ac5694e8ccbf97ec1ee266`](https://stellar.expert/explorer/testnet/tx/a7db1d287d40fbc816d3cb1a0a27a3d144a69e25b4ac5694e8ccbf97ec1ee266) |
| 2 XLM for a link that asks for 5 | "You were asked for 5 XLM. This pays 2 XLM.", on the form and on the check | [`a5dc73a80410b458f146fbd7983da83a28105debb4118ba4dbae02e36e8e90b0`](https://stellar.expert/explorer/testnet/tx/a5dc73a80410b458f146fbd7983da83a28105debb4118ba4dbae02e36e8e90b0) |
| The same link pasted again | The 3 XLM still to come are filled in. The pay page says Paid | [`b4c2794d4506929e4eb3ea7ae2a0b34e05f971d367f67006a36adc0d48218675`](https://stellar.expert/explorer/testnet/tx/b4c2794d4506929e4eb3ea7ae2a0b34e05f971d367f67006a36adc0d48218675) |
| **Max**, from an account with 30 XLM | 17.99998 XLM. It failed every time before | [`2ac1c63f6504c67f4a8c10be56dbd795a51fa6a5dc65251db719ee3370e40fc2`](https://stellar.expert/explorer/testnet/tx/2ac1c63f6504c67f4a8c10be56dbd795a51fa6a5dc65251db719ee3370e40fc2) |
| **Max** to a plain C address, the same | 17.99998 XLM | [`dd63d915b80632ba8650e6bcf10db74b113ce82baedfaffb10feac3865733279`](https://stellar.expert/explorer/testnet/tx/dd63d915b80632ba8650e6bcf10db74b113ce82baedfaffb10feac3865733279) |
| "1,5" typed as the amount | 1.5 XLM. It was 15 before | [`039f75f6d7a51259a2ef5ae0afa110fb8a1dd5d85f49d290eccee231031de31e`](https://stellar.expert/explorer/testnet/tx/039f75f6d7a51259a2ef5ae0afa110fb8a1dd5d85f49d290eccee231031de31e) |

Not tried from Send with a real payment: EURC, and a scanned QR.

## What it does not do

**There is no shared Veil contract.** "One contract, a million deposit addresses"
can also be read as one contract that takes everybody's deposits and keeps count
of whose is whose. Then Veil, or its contract, would hold other people's money,
and somebody would have to move it on. Here the one contract is the person's own
wallet, which they have already. The money is theirs from the moment it lands.

**A match is a label, not a proof.** Anybody can pay any number any amount, and
can make up a number. The screens say what came in, and never that a debt is
settled.

**It is not private.** Anybody can read the wallet's address from a W address,
and see on Stellar what came in to every number. The screens say so.

**It does not spend.** What a W address is paid lands in the wallet's contract, as any
payment to its C address does. To send it on, Home moves it to the spending account, with the
passkey and a little XLM in that account. What an M address is paid is in the spending account
already.

## Limits

- **W addresses are closed on mainnet**: see [On mainnet](#on-mainnet). Protocol 30 is
  live there too. Few wallets can pay such an address yet, and none has been paid with real
  money.
- **About 7 days, for W addresses.** The network's RPC forgets events after about a week. Veil
  keeps what it has seen on the device, so opening Home or the list once a week is
  enough on testnet. On mainnet it takes the list, and [some minutes](#reading-events-on-mainnet). What came in while nobody looked for longer is in the wallet, without its
  name, and the page says that once.
- **The names are on one device.** The list is in the browser's storage and
  nowhere else. It can be saved to a file and read back. The file holds the list,
  not the payments. Error reports, which are off until somebody switches them on,
  leave out what was pressed, because a label can hold a name.
- **Three assets**: XLM, USDC and EURC, by their contracts on that network.
- **Not from an asset's own issuer.** Stellar records that payment as a `mint`, not
  a `transfer`, and Veil reads transfers. Checked on testnet with an asset of our
  own: [`23452d8bc2dbb701c3b63c4366e1042b8cb5210d4d23c7d239025b6c18c5d31b`](https://stellar.expert/explorer/testnet/tx/23452d8bc2dbb701c3b63c4366e1042b8cb5210d4d23c7d239025b6c18c5d31b). The money is in the wallet, without a name.
- **5,000 payments** a wallet are kept on the device. Anybody can send crumbs, so when
  there are more, the smallest ones to numbers that are not on the list go first. On a
  spending account the ones that go are added up for each address on the list, so that an
  address that was paid stays paid.
- **The pay page forgets a payment with test money when it is loaded again.** Until the
  network shows that payment, a few seconds, it offers to pay once more. It never
  pays by itself.
- **The test network starts again now and then**, and then the links above go
  nowhere.
