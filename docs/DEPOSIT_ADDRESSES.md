# Deposit addresses: one wallet, an address for each customer

Status: on testnet, in the web wallet at `/receive/addresses` and `/pay/<address>`.
Closed on mainnet for now: see [Limits](#limits).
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

## What an address is

A **muxed contract address** starts with W and has 69 characters. It holds two
things: the wallet's own contract address (C…), and a number of 64 bits. It came
with Stellar's Protocol 30 ([CAP-84](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0084.md);
the text form is [SEP-23](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0023.md)).

When a Stellar Asset Contract's `transfer` pays one:

- the balance goes to the plain contract, whatever the number is;
- the number is written in the payment's event, as `to_muxed_id`;
- the wallet's contract is not called. It need not even be on chain yet: every
  payment in [the run below](#the-run) came in before the wallet's contract was
  there.

So the number is a label on a payment. The balance does not know it.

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
   every 6 seconds while it is seen. An address that has all it asked for shows its
   payment first, and no longer asks to send the link.
4. Home and Activity show the payment under its name.

Before the first address, an example says what they are for: two payments to one
address for everybody, beside the same two to an address each
(`components/deposit/BeforeAfter.tsx`). It stands above the form, and on mainnet
above the way to the test network. It is gone once there is a list.

**The payer** opens the pay link. They need no wallet and no passkey. The page
says what is asked for, on which network, and to which address. It turns to Paid
by itself, and says so to whoever opens the link later. One that asks for no amount
never does: it shows what came in so far and can be paid again, so that nobody takes
another person's payment for their own. On testnet it has a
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
| Reading what came in | `lib/muxedDeposits.ts` |
| Making, signing and sending a payment to a W address | `lib/muxedPayment.ts`, for Send and for the pay page |
| Paying with test money | `lib/payWithTestMoney.ts` |
| What Send makes of a W address or a pay link | `lib/depositToPay.ts`, `app/send`, `components/deposit/SendTo.tsx` |
| The one line that decides mainnet | `lib/depositsOpen.ts` |
| The owner's screen | `app/receive/addresses`, `components/deposit/`, `hooks/useDeposits.ts` |
| The pay page | `app/pay/[address]`, `components/deposit/pay/` |
| Names in Home and Activity | `lib/depositActivity.ts` |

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

A payment bids 0.1 test XLM at most for its place in a ledger, and pays what the others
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

**Test network only.** On mainnet Send says that a deposit address cannot be paid. A
link for the test network offers to go there, and comes back to the same payment.
`lib/muxedPayment.ts` signs over testnet's passphrase alone, whatever the rest of the
wallet says.

The payer's history names the W address, from the number that Horizon gives.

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

## The run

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
[`CCHLFNXHNC7WF4LDRVICYOU4G3UYLSHVZU5W4FPACBIK4EFPYS5MP3GM`](https://stellar.expert/explorer/testnet/contract/CCHLFNXHNC7WF4LDRVICYOU4G3UYLSHVZU5W4FPACBIK4EFPYS5MP3GM).

| What | Came in | Transaction |
|---|---|---|
| "Kemi" asks for 5 XLM. A browser with no wallet opens the pay link, presses **Pay with Veil**, makes wallet 2, and comes back to Send with everything filled in | 5 XLM: Paid in wallet 1 5.8 s after the press, and on the pay page | [`ce720453e0759df16b12bdf3dd2d500eb08166aee6a2dad6c41a5366f9570131`](https://stellar.expert/explorer/testnet/tx/ce720453e0759df16b12bdf3dd2d500eb08166aee6a2dad6c41a5366f9570131) |
| "Bola" asks for 2.5 USDC. Wallet 2 pastes the pay link into Send. Its test USDC came from Veil's own Swap, in [`51161a864a994148640682570ec727077bb3cc9cd3fe6c6d24952198e892763a`](https://stellar.expert/explorer/testnet/tx/51161a864a994148640682570ec727077bb3cc9cd3fe6c6d24952198e892763a) | 2.5 USDC: Paid in wallet 1 after 7.3 s | [`a47e4de884a52982a00a2e362d7c48308dce66afe9610d6d152d1f3861ef5a43`](https://stellar.expert/explorer/testnet/tx/a47e4de884a52982a00a2e362d7c48308dce66afe9610d6d152d1f3861ef5a43) |
| Wallet 1 pays 3 XLM to an address of its own, "Chidi" | 3 XLM, from its spending account to its wallet | [`92ce1af314ace3335a08f9862e632034e24a75ef64ccbc81dead914400b1b7f9`](https://stellar.expert/explorer/testnet/tx/92ce1af314ace3335a08f9862e632034e24a75ef64ccbc81dead914400b1b7f9) |

Horizon names each W address, as `contract_muxed`. Wallet 2's Home and Activity show both
payments with the W address, and the details of the first show it whole, with the wallet it
pays.

On mainnet, with an account made up for it, Send refused the bare W address in words, with
the button to go on switched off. The same amount to a plain address switched it on. The
test link filled in nothing. No payment was sent.

**One that did not arrive.** In a run just before, with the smallest bid, 2.5 USDC to "Bola"
was taken by the network and never reached a ledger. When its time was over Send said "Sent,
not confirmed yet", with the transaction to look at, and did not pay again. No money had
moved. That is why a payment bids more now. The pay page's own button, which had the same small
bid, was tried again with the new one: Paid after 13.3 s, [`b652a765e25aa2c3a4ab0cbacec1ac9995405279fc1e118ccbcf4cad364dce56`](https://stellar.expert/explorer/testnet/tx/b652a765e25aa2c3a4ab0cbacec1ac9995405279fc1e118ccbcf4cad364dce56).

Not tried from Send with a real payment: EURC, a scanned QR, and the rest of a part-paid link.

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

**It does not spend.** The money lands in the wallet's contract, as any payment to
its C address does. To send it on, Home moves it to the spending account, with the
passkey.

## Limits

- **Testnet only.** `DEPOSITS_ON_MAINNET` in `lib/depositsOpen.ts` is false. On
  mainnet Receive has no such row, `/receive/addresses` shows the example and
  offers the test network, and a pay link for mainnet is refused. Protocol 30 is
  live on mainnet too; it is closed because few wallets can pay such an address
  yet, and it has not been tried with real money.
- **About 7 days.** The network's RPC forgets events after about a week. Veil
  keeps what it has seen on the device, so opening Home or the list once a week is
  enough. What came in while nobody looked for longer is in the wallet, without its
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
  there are more, the smallest ones to numbers that are not on the list go first.
- **The pay page forgets a payment of its own when it is loaded again.** Until the
  network shows that payment, a few seconds, it offers to pay once more. It never
  pays by itself.
- **The test network starts again now and then**, and then the links above go
  nowhere.
