# Money links

Somebody sends money as a link. Whoever opens it first takes the money, with or
without a wallet. The website opens links at `/m` and `/mt`; the app makes them,
opens them, and lists the ones that were made.

## What a link is

A link is a small Stellar account of its own. Its key is made of the code in the link.
The account holds the money and some XLM. Whoever has the link empties the
account into their own and closes it, in one transaction that they send
themselves. No server of Veil's takes part, and nobody else's XLM.

```
https://app.useveilapp.xyz/m#<code>            real money, 54 characters
https://app.useveilapp.xyz/mt#<code>           test money
https://app.useveilapp.xyz/m#<code>.<note>
```

The code is always 25 letters and digits, so a double tap takes all of it: base58
of 16 secret bytes and 2 bytes that show whether it was cut or changed. It belongs
to one network. A note of 80 characters at most may follow after a dot, with `_`
for a space and percent signs for what is no letter, digit or hyphen. A note that
was cut never stops the money from being taken.

The code and the note stand after the `#`, which a browser never sends to a
server. The amount is not in the link: it is read from the ledger.

`frontend/wallet/lib/linkCode.ts` makes and reads the code, for the website and
the app. The test vectors are in `frontend/mobile/shared/__tests__/linkCode.test.ts`.

XLM and Circle's USDC of the network can be sent, from 1 to 1,000 XLM or from
0.01 to 100 USDC in one link. No other coin is put in or taken out.

## What goes in

| | USDC | XLM |
|---|---|---|
| For somebody who may have no wallet | 3.5 XLM beside the money | 1.5 XLM beside it |
| For somebody who has a wallet | 0.6 XLM, and 2 XLM kept | 0.6 XLM, and 1.5 XLM kept |

What goes in beside the money stays with whoever takes the link. It opens their
account (1 XLM, and 0.5 for the coin), and pays the fee. While the account of a
new person is being opened, the link's own account still has to keep its reserve,
so 3 XLM is not enough and 3.5 is.

For somebody who has a wallet, the sender's account keeps the reserve of the
link's account (`beginSponsoringFutureReserves`). It comes back by itself when
the link is taken or taken back.

## The transactions

`frontend/wallet/lib/moneyLink.ts` makes all of them. The app has a copy of it
(`frontend/mobile/shared/lib/moneyLink.ts`, by `scripts/copy-shared.mjs`).

**Making one** is one transaction of the sender's spending account: open the
link's account, turn the coin on, put the money in, and name the sender as a
second signer. The account's home domain holds the number of that transaction in
base 36, as a note for the sender's own app.

**Its code and its key** are made from the sender's spending key and that number:

```
secret = HKDF-SHA256(the 32 bytes of the spending key,
                     salt "veil:link:salt:v1",
                     info "veil:link:code:v1:" + network + ":" + number, 16 bytes)
check  = the first 2 bytes of SHA-256("veil:link:check:v1:" + passphrase + secret)
key    = SHA-256("veil:link:key:v1:" + passphrase + secret)
```

So neither is kept anywhere, the same link can be shown again from any phone with
the wallet on it, and the same transaction made twice is the same link: Stellar
takes one of the two.

**Taking one** is one transaction of the link's account, which pays its fee. It
takes the sender's signature off, opens the taker's account when there is none,
turns the coin on when it is off, sends all of the money, and closes the account
into the taker's. Of two people only the first can take it, and the other pays
nothing. What it needs is reckoned before anybody is asked for a passkey.

**Taking it back** is the same transaction, into the sender's account and signed
with the spending key alone. It works at any time until somebody has taken it.

**What became of it** is asked of the ledger, never of an answer alone: while the
link's account is there nothing was taken, and when it is closed its last
operation says into which account it went.

## In the app

| What | Where |
|---|---|
| Making, the list, showing again, taking back | `services/moneyLink.ts` |
| Looking into a link, and taking it | `services/takeLink.ts` |
| Limits, notes, the link on two lines | `lib/moneyLinkRules.ts` |
| The code and the key of a link that is shown | `lib/signer.ts`: the spending key stays there |
| A link that is opened | `lib/deepLinks.ts`: its key is held in memory only, and the route never has the code |
| Which links open the app | `app.config.ts`: exactly `/m` and `/mt`, and all of `/claim/…` |

The open links are found with `GET /accounts?signer=<spending account>`. An
account counts as a link only when this wallet makes its key again. The phone
keeps a list without any key or code: amount, note, when, and what became of each.

`node scripts/live-testnet.mjs "money link"` in `frontend/mobile` makes, takes
and takes back every kind on testnet, with keys made for the run.

## Older links

`/claim/<balance id>?network=…&note=…#s=S…` is a claimable balance that the key
in the link may claim, and its sender too once its time is over. No more are
made. They are opened, taken and taken back in the same places:

- When the account of the link's key is open with 3.5 XLM, anybody can take it,
  with the balance claimed inside the taking.
- When it is not open, somebody with an account opens it with 2.2 XLM of their
  own (1.5 for a link of XLM), and has it back in the next ledger.
- The sender can open it: "Get it ready" under Money links puts the 3.5 XLM in.
  Only the key in the link moves that XLM. So a sender who wants all of it back
  opens the link, at any time. "Take it back" under Money links claims the
  balance with the spending key alone, once its time is over, and leaves the XLM
  in the link, unless the link was never shared and is still on the phone.
