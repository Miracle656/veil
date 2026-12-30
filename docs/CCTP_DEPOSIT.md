# Deposits from another chain

A person with USDC on another chain can move it into their Veil wallet without
holding any XLM. Their own EVM wallet, such as MetaMask, burns the USDC on the
source chain through Circle's CCTP V2. Circle attests the burn. Veil hands the
attested message to Circle's `CctpForwarder` on Stellar, which mints the USDC
and pays it to the wallet. Veil pays that last transaction's fee.

On testnet it takes USDC from nine EVM test chains (below). On mainnet it takes
it from the chains the server has open, Base alone unless the owner opens more.
It was tried there with real money on 22 December 2026 ([Mainnet](#mainnet)).
The page is `/receive/other-chain`, linked from Receive on testnet, and on
mainnet once Veil delivers there.

## How a deposit travels

1. **On the source chain**, the person's EVM wallet approves Circle's
   `TokenMessengerV2` to take the USDC, then calls `depositForBurnWithHook`:
   destination domain 27 (Stellar), and Circle's `CctpForwarder` as both the
   mint recipient and the destination caller. The hook data names the Stellar
   address to pay: 24 zero bytes, a 4-byte version (0), a 4-byte length, then
   the address as text (G, M or C).
2. **Circle attests** the burn. Fast transfers (finality 1000) are attested
   quickly for a fee that Circle quotes in basis points: 1.3 from Base Sepolia
   when this was built. Standard transfers (2000) are free and wait for the
   source chain's blocks to be final. Where that takes seconds, Circle offers
   no Fast, and the page shows one speed.
3. **On Stellar**, Veil calls `CctpForwarder.mint_and_forward(message,
   attestation)`. Anyone may call it, and whoever does pays the fee. The
   forwarder mints the USDC and pays the address in the hook, in the same
   transaction, so nothing stays with it.

USDC has 6 decimals in a CCTP message and 7 on Stellar, so the amount that
arrives is `(amount - feeExecuted) × 10` Stellar units.

From the burn until Veil has delivered it, the browser remembers the source
chain and the burn's transaction hash, in a list kept per wallet and network
(`lib/unfinishedTransfers.ts`). The page waits 30 minutes, then offers each
one to deliver later, and again whenever it is next opened there. Forgetting
one only clears it from the list: "Find my transfer" can still find it
([below](#one-sent-from-somewhere-else)). Removing the wallet from the browser
clears them all.

Circle's Stellar guide sets both the mint recipient and the destination caller
to the forwarder, and Veil delivers only messages that do. The page always
builds the burn itself, so a person never types these fields.

## The person's EVM wallet

`lib/evmWallets.ts` finds the wallets in the browser and asks them things.

- **Which one.** Each wallet is asked to say who it is (EIP-6963).
  `window.ethereum` is whichever extension got there last, so it is used only
  when none answers. With several, the person picks one, and the choice is kept
  in the session. Every question goes to the connected wallet, never to
  `window.ethereum` again. Another extension can give the same name, icon and id
  as MetaMask. Veil cannot tell which is the real one, so it shows both, and
  picks neither.
- **What needs the person** (connecting, changing chain, the two
  transactions) is asked once and has no time limit. After 1.5 seconds the page
  names the wallet, says what to do there, and offers to stop. MetaMask's side
  panel does not show a connection request over an open swap, by its own
  design, so the words point at its toolbar icon.
- **Stopping** never takes a request back, as no wallet offers that. A late
  connection is ignored. An approval, a transfer or a chain change left in the
  wallet holds everything else back until that same request is answered there:
  no wallet is asked to connect, change chain or send, and the page says why.
  Leaving the page, or the idle lock, with a request still open leaves it the
  same way, and the page still says so on return. After an approval left like
  that, no burn is asked for. A transfer that is confirmed late is listed as not
  arrived. All this is kept in the tab's memory: reloading or closing the tab
  forgets it.
- **Just before the approval and just before the burn**, the wallet is asked for
  its chain and account again. On another chain, or with another account than the
  one shown, it stops there and that transaction is not asked for.
- **What needs nobody** (the chain, the account, the balance, the allowance, a
  receipt) has 12 seconds. The balance is read again on `accountsChanged` and
  `chainChanged`.

MetaMask answers a closed window as a refusal (4001), and no longer tells a page
that it is locked, so the words for each cover both.

## One sent from somewhere else

A transfer started on the page finishes by itself, or is listed with the form.
One sent to this wallet from another phone, browser or app is not known to the
page. Under "Sent it, but it isn't here?" the person presses **Find my
transfer**, and nothing has to be looked up or pasted. If the passkey has not
been used in this session, it is asked for first
([below](#when-the-passkey-has-not-been-used)).

1. The EVM wallet is asked to connect and to be on the chain, as for sending.
   Nothing else is ever asked of it here: no signature, no transaction. When
   nothing is found, the person can press **Use another account**, and the EVM
   wallet asks them which account Veil may see (`wallet_requestPermissions`): it
   may otherwise go on giving the one before. That has not been tried in a real
   MetaMask yet.
2. `lib/findTransfers.ts` reads, through that wallet's own provider, the burns
   the connected account made. Each is a `DepositForBurn` event of Circle's
   `TokenMessengerV2`, with the USDC contract and the account that sent it as
   indexed topics, so `eth_getLogs` answers for that account alone. It keeps the
   burns to Stellar whose mint recipient and destination caller are both the
   forwarder and whose hook names this wallet's address or its spending account:
   the five newest at most, and the page says so when it leaves one out.
3. `lib/bringInFound.ts` asks about each one through the route, once. For one to
   the spending account it names the wallet and sends its passkey's public key,
   every time, as mainnet delivers there only for the wallet it goes with. One to
   the wallet's own address is asked about as a pasted one is. One that Circle has attested is delivered then. When all have been
   asked about, those still on their way are waited for together, for 30 minutes.
   One question every four seconds goes round them, so one that is slow holds up
   no other, and five make no more questions than one: 900 an hour, under the
   route's 1,200. When Veil gives no answer the next question waits longer, up to
   30 seconds.
4. One that Veil says is on its way, or whose wallet has to be set up first, is
   added to the list of transfers that have not arrived, so stopping, or leaving
   the page, loses none. So is one that the spending account cannot take now, with
   the reason on its line, to be brought in once it can. Nothing else is. When there is no answer about one, it is
   asked about once more after two seconds, and then the page says "Not checked",
   as it may have arrived long ago.

**Stop looking** ends the look. What was found by then is asked about once, and
nothing is waited for. Leaving the page stops the look and every wait on it.

Every transfer is one line: the amount, when it left, and whether it was brought
in now, was here already, is on its way, was not checked, or why it was not
brought in. A transaction is one line, as Veil delivers one transfer of a
transaction. If it holds more, the line gives their sum and says so.

**What it cannot find.** The event names the account that called Circle's
contract. A bridge app may send through a contract of its own, and then that is
the one named, not the person's account. Veil can still deliver such a transfer
by its transaction, if it goes through the forwarder. So when nothing is found
the page says that one sent through a bridge app may not show, and unfolds the
way with the transaction.

It looks back seven days, turned into blocks by the chain's own pace. How many
blocks one question may cover is up to the wallet's provider and differs a lot,
so it asks for all of it first, and after each refusal for less: 50,000 blocks,
10,000, 2,000, then 500, newest first. It asks at most 40 times, the refused
ones included, so it may not get all the way back. Read against a public Base
RPC that allows 50,000 blocks, with Base at five blocks a second, it found a real
transfer to a Veil wallet and got four and a half days back. The page always says
which account and chain it looked in and how far back it got. When nothing could be
read at all it says that, and never that there is no transfer. The wallet has to
be on the chain, and still give the same account, after every answer. A question
about the chain, the account or the newest block that fails is asked once more, so
that one passing failure does not lose what was found.

The event is in Circle's published source (`circlefin/evm-cctp-contracts`,
`src/v2/TokenMessengerV2.sol`). Its topic is the hash of that signature, and it
is the one in a real burn on Base mainnet, whose log is a test in
`lib/__tests__/findTransfers.test.ts`.

Under "I have the transaction instead" the transaction hash can be pasted, with
three steps for finding it. Those are in the words of MetaMask's help pages of
22 December 2026, which call it the Transaction ID. This also delivers a
transfer to another address. The page asks which chain it left from only while
more than one is open.

### When the passkey has not been used

The passkey makes the spending account's key, and the key is kept only for the
session. In a new tab, after a lock, or when the passkey was dismissed, the page
cannot know which spending account is this wallet's. So it asks for the passkey,
and says why:

- **Find my transfer**, and **Deliver it now** on a listed transfer, ask for it on
  that tap, before anything else.
- A **pasted** transfer is asked about first. When Veil answers that it is for a
  G address, the page says which, and offers "Use your passkey" and "Not now".

Without it the page goes on, and says what it could not look at. Find looks for
transfers to the wallet address alone, says that it did not look for those to the
spending account, and never that there is none to this wallet. A pasted or listed
one that is refused is said to be for that address, and that Veil could not check
whether that is the spending account. A passkey that is refused has no other key
made in its place (`ensureFeePayer` in `lib/feePayer.ts`).

Some keys no passkey brings back: a random one, or one made from the phrase. When
such a key is not in this browser, the page says the same, gives that as the
reason, and points to Recover.

## Where it can come from

The person picks the chain in a dialog (`SOURCE_CHAINS` in `lib/cctpChains.ts`).
USDC addresses are from Circle's list. On 17 December each route was read on
both chains, with nothing sent:

- on the source chain, Circle's messenger names Stellar's for domain 27
  (`remoteTokenMessengers`), and its minter lets that USDC be burned
  (`burnLimitsPerMessage`);
- on Stellar, the minter names the source chain's messenger
  (`get_remote_token_messenger`) and mints testnet USDC for that chain's
  (`get_local_token`). A domain that does not exist answers null to both.

| Chain | Domain | Chain id | Circle's Fast fee | Standard takes | A real transfer |
|---|---|---|---|---|---|
| Base Sepolia | 6 | 84532 | 1.3 bps | about 20 minutes | Yes (below) |
| Ethereum Sepolia | 0 | 11155111 | 1 | about 20 minutes | Not yet |
| Arbitrum Sepolia | 3 | 421614 | 1.3 | about 20 minutes | Not yet |
| OP Sepolia | 2 | 11155420 | 1.3 | about 20 minutes | Not yet |
| Polygon Amoy | 7 | 80002 | no Fast | seconds | Not yet |
| Avalanche Fuji | 1 | 43113 | no Fast | seconds | Not yet |
| Unichain Sepolia | 10 | 1301 | 1.5 | about 20 minutes | Not yet |
| Linea Sepolia | 11 | 59141 | 11 | 6 to 32 hours | Not yet |
| World Chain Sepolia | 14 | 4801 | 1.3 | 20 to 80 minutes | Not yet |

The fees are Circle's sandbox quotes that day; the page asks for them live. An
EVM wallet that does not know a chain is offered it, and is asked where it is
before anything is sent.

## Where it lands

The page chooses before the burn, and shows the choice:

- **The spending account (G…)**, if it already trusts testnet USDC
  (`GBBD47IF…LFLA5`). Send, Swap and Pay spend from there.
- **Otherwise the wallet address (C…)**, which needs no trustline. The
  dashboard shows USDC held there and offers to move it to the spending
  account.

Paying a G account without the trustline would fail, and the transfer would
wait undelivered, so the page never aims at one.

### On mainnet

The same choice, with more to hold before the spending account is the place. It
is worked out afresh each time Send is pressed, and the route reads the account
again just before the burn is asked for, and once more after an approval.

1. **The account can be paid.** It is on Stellar, and has a trustline for
   Circle's mainnet USDC (`GA5ZSEJY…KZVN`) that is fully authorised, with room
   for 100 USDC under its limit, the most one transfer may bring, after what is
   already promised to open offers.
2. **This browser can sign for it now, and its key can be had again**
   (`keepableSpendingAccount` in `lib/feePayer.ts`):

   | How the key is made | Does the USDC land there? |
   |---|---|
   | `prf-raw`: by the passkey, as the phone app makes it | Yes, while the key is in this session |
   | `prf-hkdf`: by the passkey, as this website used to | No |
   | `phrase`: by the 12-word recovery phrase | Yes |
   | `random`: at random, kept only in this browser | No |
   | `legacy`: not bound to the passkey, so it is for fees | No |

   The passkey makes the `prf-hkdf` key again too. But a browser that does not
   remember which of the two a wallet uses looks for the `prf-raw` account first,
   and opens that one when both are on Stellar. So such a wallet's deposits go to
   the wallet address.

   How a key was made is kept next to the key itself, for each network, with the
   address it is about. A key without that, or with another key's, is not used.
   The mode that Settings shows is one for both networks, and does not decide this.

   A phrase makes its key from the words with one plain space between them, as it
   makes the wallet's own (`lib/recovery.ts`). Until 22 December it used the phrase
   as it was typed, so spaces of another kind, copied from a document, gave another
   spending account. Recover looks for that one, opens it when it is on Stellar,
   and then no deposit is aimed at it, as the same words typed plainly do not give
   it. One that is not on Stellar holds nothing, and is not opened or mentioned.
3. **The wallet it goes with is one Veil can sign for**, by the checks
   [below](#what-is-built). It may be one the Android app made. One that is not on
   Stellar yet is set up first, as for a deposit to the wallet itself.

Then the check names the account in full, as "Your spending account", and
nothing needs moving afterwards. For a wallet made in the Android app the page
does not ask about the phone. It says that the app can use the USDC too if
Receive there shows the same address: the app can have another spending account,
and the page cannot tell.

Otherwise the deposit goes to the wallet address (C…), as before. When only the
account stands in the way, the page says what would change that. With USDC off:
turning it on in Assets, for which 0.5 XLM is set aside, makes the next deposit
land there. For a wallet made in the Android app, that offer comes before the
question about the phone. When it is the key that does not qualify, nothing is
offered, as turning USDC on would change nothing.

## What Veil checks before it pays

`POST /api/cctp/deliver` with `{ sourceDomain, transactionHash }`:

| Check | If it fails |
|---|---|
| The body names a source chain Veil delivers from, and a transaction hash | 400 |
| Circle has seen the burn, and attested it | 202 `waiting`, with Circle's reason. The page asks again every 5 seconds |
| The message is a CCTP V2 burn (`lib/cctp.ts` reads it) | 422 |
| It goes to Stellar: destination domain 27, Stellar's token messenger as the header's recipient | 422 |
| Its mint recipient and destination caller are both the forwarder | 422 |
| Its hook names a valid Stellar address | 422 |
| Its nonce is unused on Stellar (`MessageTransmitter.is_nonce_used`) | 200 `already-delivered`: nothing is sent, nothing is paid |
| It has not expired (`expirationBlock`, a Stellar ledger) | 422: Circle must attest it again |
| The simulation succeeds in enforce mode, as Veil's account signs only the fee | 422 |
| The fee is at most 2,000 test XLM: storage on testnet can cost thousands of times what it does on mainnet (V2_FEE_RELAY.md) | 422 |
| Limits: 30 deliveries an hour from one caller, 300 an hour from everyone, and 1,200 lookups an hour from one caller | 429 |
| Pace: 6 questions at once from one caller and then 1 a second, and 15 calls to Circle at once from the server and then 5 a second | 503, `code: 'busy'`: the page keeps waiting, and asks again in a few seconds |

Circle takes 40 questions a second, and blocks a caller past that for five
minutes. So the calls to Circle go through a brake, one for each network, as
each has its own service. Burns that Circle has already answered about have as
many calls again of their own. The same question asked by several people within
3 seconds is asked of Circle once.

That is testnet's list. Mainnet runs the same checks against its own
contracts, and adds a floor on the delivery account's XLM, a minimum amount, a
check of the recipient, a memory of failed deliveries, a lower fee cap, and a
new attestation for an expired message ([Mainnet](#mainnet)).

A delivery answers `{ status: 'delivered', hash, recipient, amount, feeXlm }`.

`GET /api/cctp/deliver` gives the fee payer's address, the source chains and
Circle's Fast fee for each, kept for five minutes because Circle limits how
often it is asked. While Circle may not be asked, the fee is the last one
known, or null. The page asks Veil rather than Circle for the fee: the
wallet's security policy lets its pages reach only a fixed list of hosts, and
Circle's is not one of them.

## Turning it on

Set `CCTP_RELAYER_SECRET_KEY` (server only) to a funded testnet account. Use a
different account from `V2_RELAYER_SECRET_KEY`, so the two never race for a
sequence number. `CCTP_RELAYER_RPC_URL` is optional. Unset, the route answers
503 and the page says Veil is not delivering here. Mainnet has its own key
([Mainnet](#mainnet)).

## Mainnet

Tried with real money on 22 December 2026, through the live page. 1 USDC from
Base reached a Veil wallet in 12 seconds, and a second one a spending account in
14 seconds ([below](#the-first-real-transfers)). Still to try: the Standard
speed, a deposit to a brand-new wallet, and every other chain.

The page is open on mainnet, for every mainnet wallet, while the server has its
mainnet delivery key and the delivery account holds at least 5 XLM. It is closed
otherwise.

### What is built

- **One route for both networks.** `/api/cctp/deliver` takes
  `?network=mainnet` or `?network=testnet`. Without it, it is testnet. Anything
  else gets 400, with `code: 'bad-network'`. Each network has its own Circle
  contracts, attestation service, source chains, delivery key, fee cap, hourly
  limits and queue. The page's calls in `lib/cctpDeposit.ts` take the network
  too, testnet unless said.
- **The chains the server has open.** `lib/cctpChains.ts` knows nine mainnet
  chains ([below](#circles-contracts-and-the-chains)). `CCTP_MAINNET_CHAINS`
  says which of them are open, and Base alone is while it is not set. The page
  and Receive offer the chains the route lists, and no others. The dialog, the
  DeFi overview and the Cross-chain page also show the rest of the nine below
  them, greyed and marked "Soon". Those rows are words, not buttons: no mouse,
  finger or key can choose one, and a screen reader hears "not available yet".
  A chain the route starts to list moves up by itself. While mainnet is closed,
  or Veil cannot be reached, no chain is marked "Soon".
- **Only at https://app.useveilapp.xyz.** The site a wallet is set up for is
  that one. The route answers the recipient check and wallet setup only when the
  request's `Origin` header is exactly that address (403, `code: 'wrong-site'`).
  At any other address the page shows no mainnet form, and links to the main
  one. A transfer already burned is delivered whoever asks. For development, a
  `localhost` page is let through too, unless `NODE_ENV` is `production`: it is
  there to look at the page, not to send from.
- **1 to 100 USDC a transfer.** The amount is the burn's, before Circle's Fast
  fee. The page burns nothing outside these limits. The route delivers nothing
  under 1 USDC (422, `code: 'below-minimum'`). It does deliver more than 100
  USDC sent some other way: refusing would only strand the person's own money.
- **Only to a Veil wallet that is there and that Veil can sign for, or to the
  spending account that goes with one.** A v1
  wallet keeps the site and the origin its passkey is used with. So before any
  money goes to a wallet, the route reads it from the ledger and checks that:
  - it is a wallet address (C…) whose contract runs the v1 Veil wallet's wasm,
    `b485f817469402ba4ccc24ea30077308f69589cbe0897db49087b15f58659ea5`;
  - its site is `app.useveilapp.xyz`, and its origin is the web wallet's,
    `https://app.useveilapp.xyz`;
  - it has a signer, and when the wallet's passkey is sent along, that passkey
    is one of its signers. Before a burn it has to be sent: a browser that has
    no passkey for the wallet is told to recover the wallet first
    (`code: 'no-passkey'`).

  Anything else is refused, and nothing is sent.
- **A spending account (G…) only with its wallet.** The request has to name a
  wallet as above (`wallet`) with a passkey it answers to (`walletKey`), before a
  burn and for a delivery alike. The wallet may be one made in the Android app.
  The route then reads the account and its trustline for Circle's USDC, and
  refuses with a code of its own, and words for what to do:

  | Code | The account |
  |---|---|
  | `no-account` | is not on Stellar: never funded, or merged into another |
  | `usdc-off` | has no trustline for Circle's USDC, also when it has one for another issuer's |
  | `usdc-blocked` | has one that is not fully authorised |
  | `usdc-full` | has too little room: 100 USDC before a burn, the transfer itself after it |

  The ledger does not record which account goes with which wallet, and the wallet's
  address and its passkey's public key are public. So naming them is not a proof
  that the account is that wallet's own, and the route does not take it for one.
  What it settles is that Veil delivers only for a request that comes with a Veil
  wallet it can sign for. The cost is held by the fee cap and the hourly limits,
  as for every delivery. The page names its wallet only for its own spending account, and looks once more, on
  Confirm and after an approval, that the wallet open is still the one that was
  checked. Muxed addresses (M…) are always refused.
- **A transfer to a spending account that cannot take it is kept.** The account
  is read again before each delivery, and once more if the delivery cannot be
  simulated or fails. When it cannot be paid, the answer is 422 with the code
  above, nothing is sent, and the page says what to turn on and lists the
  transfer, so it can be brought in once that is done. Circle keeps the message.
  When a delivery has failed on Stellar over it, that counts as a failed delivery
  (below), and the answer says so with the account's reason: after one with
  `retryAt`, when Veil can try it again, and after a second one that Veil will not
  try it again by itself. It says the same while the account still cannot take it.
- **A wallet made in the Android app is asked about first,** when the USDC is
  going to the wallet's own address. It keeps the Android app's origin, so USDC
  there is spent from the app and never from this website.
  The route still answers no, with `code: 'android-wallet'`, and only once the
  passkey sent is found among the wallet's signers. The page then goes on to the
  check, and says so before anything else: the wallet was made in the Veil app
  on Android, the USDC will arrive in it, and it is spent from the app. It asks
  one question: whether Receive, in the app on their Android phone, shows this
  Contract address. The address is under the question, shortened as the app
  shortens it, because the app may hold another wallet by now. When turning USDC
  on would let the spending account take the deposit instead, that is offered
  above the question. Nothing is chosen
  to begin with, Confirm stays off until they say yes, and the answer is never
  kept: every check asks again. With a yes, and before Confirm, the page says
  what using the USDC there takes. With a no, it tells them not to send here,
  that the iPhone app cannot spend it, and to make a wallet on this website, in
  another browser or browser profile, as each holds one wallet. Where turning
  USDC on is offered, a no points to that instead.

  The yes is for one address. `sendDeposit` takes it as `opensInApp`, and goes
  on only when the route says `android-wallet` about that same address, for the
  passkey this browser sent. Every other refusal stops it as before, and so does
  a plain yes from the route, as that is not what the person agreed to.

  Wallet setup is not part of this: a wallet it finds was made in the app is
  refused, and nothing is sent. A transfer already burned to such a wallet is
  delivered: the answer says `android: true`, and the page sends the person to
  the app, not to Home ([in the app](#spending-it-in-the-android-app)).
- **A new wallet is set up first, at Veil's cost.** A wallet's address comes
  from the mainnet factory and its passkey's public key, so a person has it
  before the wallet is on Stellar. No USDC is sent to it until then: the route
  refuses it, and says `setup: true` when the passkey sent makes that address.
  The check before a send then has one more row, which says that Veil sets the
  wallet up first and pays for it, and a note that this links the wallet to this
  website, in the words Send uses for a first spend
  (`lib/platformLimitation.ts`). On Confirm the page asks the route to do so
  ([below](#setting-a-wallet-up)), asks about the address again, and only then
  asks the EVM wallet for the burn. So a new wallet can receive without any
  XLM. If any of it fails, nothing is burned, and the page says why. For a
  pasted transfer, or one that had not arrived, the page asks with the same note
  before it has the wallet set up. "Not now" leaves everything as it was.
- **At most 0.2 XLM per delivery** (2,000 on testnet, where it has no value). Someone else's real
  mainnet delivery ([below](#what-was-checked-on-mainnet-with-nothing-sent))
  was charged 0.0253765 XLM. Mainnet's Soroban fees are surge-priced, so the
  route bids 0.01 XLM for inclusion, as the wallet does there. The cap includes
  that bid.
- **A check before the burn.** Before `sendDeposit` asks the EVM wallet to
  approve or send anything, it reads back the calldata it built and compares it
  with the network's own constants, not with values passed in. The chain must be
  one of Veil's as Veil knows it: its domain, chain id, USDC and
  `TokenMessengerV2`. The burn must go to domain 27, name Circle's mainnet
  forwarder as both the mint recipient and the destination caller, burn that
  chain's USDC, name the address that was checked in its hook, and be for the amount
  chosen, from 1 to 100 USDC. Then it asks the route whether Veil delivers to
  that address from that chain. A refusal, or no answer, stops it with nothing
  sent, so no USDC is burned that Veil would refuse to deliver. On testnet the
  read-back runs too, asks the server nothing, and passes every burn the page
  builds.
- **A confirm step.** Pressing Send asks the route about the address first.
  When Veil could not sign for the wallet there, the page stops, and warns
  against sending money to that address at all. When only the chain is refused
  (`code: 'chain-closed'`), it says that, and nothing about the address.
  Otherwise it names the chain, the EVM wallet and the account that pays, the
  amount, the speed, Circle's fee, what arrives and the whole address it goes to,
  and waits for the person to confirm. The route is asked again just before
  the EVM wallet is asked to approve or send anything, and once more after an
  approval, which can wait for as long as the person likes.
- **Closed while it cannot pay.** `GET /api/cctp/deliver?network=mainnet`
  answers 503, `code: 'closed'` ("Veil is not delivering cross-chain USDC to
  Stellar mainnet on this server."), without `CCTP_MAINNET_RELAYER_SECRET_KEY`,
  while the delivery account is missing or holds less than 5 XLM, when the
  server has no mainnet RPC to ask, or when `CCTP_MAINNET_CHAINS` names none of
  Veil's chains. The page is then closed on mainnet, with no link to it from
  Receive. The route reads the balance at most once a minute per server
  instance, and logs a warning, with the account's address and balance, below 8
  XLM. When the balance cannot be read it answers 502.
- **No answer is not "closed".** When Veil cannot be reached, or answers 502,
  the page says that, keeps its buttons off, and asks again after 5, 10, 20,
  then every 30 seconds. Receive and the DeFi screens do the same. The service
  worker never answers for `/api/cctp/` from its cache (`next.config.js`).
- **A failed delivery is not tried again at once.** If a delivery fails on
  Stellar, Veil has paid its fee for nothing, so the route remembers the
  transfer. For an hour after it failed, the route answers 409,
  `code: 'delivery-failed'`, with `retryAt`, and the page shows that time. After
  a second failure it answers 409, `code: 'delivery-failed-twice'`, and does not
  try it again by itself. Only a transaction that failed on chain counts. The nonce is
  read once more first: if the transfer was delivered meanwhile, the
  answer is `already-delivered`, and one that expired on the way is attested
  again. A send the network did not take cost nothing and does not count: the
  answer is 503, `code: 'busy'`, or `code: 'closed'` when the delivery account
  cannot pay. Nor does a result that never came (502). The page keeps a transfer
  sent from it, to deliver later, one it found that Veil said was on its way, and
  any that the spending account could not take. Another pasted one is not kept, and
  must be pasted again.
- **An expired message is attested again.** A Fast message expires about 24
  hours after the burn (at its `expirationBlock`, a Stellar ledger). The route
  treats it as expired two ledgers early, as a transaction lands a ledger or two
  later. Then, if the server has the mainnet key, it asks Circle to attest it
  again (`POST https://iris-api.circle.com/v2/reattest/{nonce}`, at most once
  every 10 minutes per transfer) and answers 202 waiting. The page keeps asking,
  and Veil delivers the new attestation once Circle gives it. Testnet still
  refuses an expired message with 422.
- **Waiting through a bad moment.** While the page waits for a delivery on
  mainnet, a 429, 502, 503 or 504, or a dropped connection, does not end the
  wait: it says so, and asks again after 5, 10, 20, then every 30 seconds, until
  its 30 minutes are up. That includes a chain closed while its transfer is on
  the way: the page shows the route's own words for it. Any other refusal ends
  the wait. On testnet only `busy` is waited through, except for transfers that were
  found, which are waited for alike on both networks.

### Setting a wallet up

`POST /api/cctp/deliver?network=mainnet` with
`{ action: 'set-up-wallet', walletKey }`, the passkey's public key (65 bytes, as
hex). The delivery account calls the mainnet factory's `deploy` with that key
and Veil's own site and web origin, which are fixed in `lib/cctp.ts` and never
the caller's.

- It answers `{ status: 'ready', address, created, hash?, feeXlm? }`, and only
  after reading the wallet back from the ledger. A wallet that is there already
  is only read: `created` is false, and nothing is paid. It can take half a
  minute, and asking again is safe.
- Before it signs, the simulation must return the address the passkey makes. The
  delivery account signs only the fee: a call that asks for any other signature
  is refused.
- **What it costs Veil.** At most 0.15 XLM a wallet, the 0.01 XLM bid included.
  Simulated on mainnet on 22 December, it came to 0.0857 XLM. The person pays
  nothing.
- **Limits.** 3 wallets a day for one caller (429), and 60 a day from each
  server instance, so at most 9 XLM a day from each. No wallet is set up while
  the delivery account holds less than 8 XLM, so that deliveries come first.
  Past the day's limit, below 8 XLM or above 0.15 XLM the answer is 503,
  `code: 'setup-closed'`, and deliveries go on.
- **Its turn.** The limits are taken before the wallet waits its turn, and given
  back when nothing was sent. One wallet for each caller, and three in all, may
  be under way or waiting; past that the answer is `busy`. A waiting delivery
  goes ahead of waiting wallets.
- Other refusals: 400, `code: 'bad-wallet-key'`; 403, `code: 'wrong-site'`; 422,
  `code: 'android-wallet'`, or `code: 'recipient-refused'` when the wallet there
  is not one Veil can sign for; 502, `code: 'setup-failed'`; 503,
  `code: 'busy'`.

### Spending it in the Android app

This is for USDC in the wallet's own address (C…). What lands in the spending
account is spent by whoever has that account's key, here or in the app
([Where it lands](#on-mainnet)).

Read in the app's code (`frontend/mobile`) on 22 December, not tried with real
USDC. `sendAssetFromContract` in `lib/contractSpend.ts` sends any asset out of
the wallet's own address (C…) with the passkey, and needs no trustline for it.
Send uses it, and `spendAsset` in `lib/spendAsset.ts`, which cash-out and bills
use, takes from that address first when it covers the amount. What it needs:

- **A little XLM in the spending account (G…).** That account pays the network
  fee, so it has to exist (1 XLM reserve) and have a little to spare. Without it
  nothing can be sent. Cash-out and bills then say how much XLM is missing, and
  where to send it.
- **USDC switched on, for the app to list it.** The app's balances and Send list
  only the assets the spending account has a trustline for, and add what the
  wallet's own address holds of those. Without a USDC trustline, USDC in the
  wallet is there but not listed. Receive, then Enable USDC, adds it. It needs
  about 0.6 XLM, 0.5 of it a reserve that can be had back. The page says so
  before Confirm, as about 2 XLM in the app, and again when the USDC has arrived.
- **The app on mainnet, with this wallet open**, on an Android phone that has its
  passkey. The wallet answers only to the Android app, so an iPhone cannot spend
  from it.

### Circle's contracts and the chains

| | Mainnet |
|---|---|
| `CctpForwarder` | `CBZL2IH7F6BIDAA3WBNXYKIXSATJGMSW7K5P5MJ6STX5RXN47TZJDF5T` |
| `MessageTransmitter` | `CACMENFFJPJMSDAJQLX4R7K3SFZIW2LJSE3R2UMLGSWHFHS353FVXAZV` |
| `TokenMessengerMinter` | `CAE2G5Z77UP7GYPYGFOWFGW7C7J6I4YP2AFGSADRKQY62SYUFLPNFTXL` |
| USDC (SAC) | `CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75` |
| Attestation service | `https://iris-api.circle.com` (testnet keeps `https://iris-api-sandbox.circle.com`) |
| `TokenMessengerV2`, on every chain below | `0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d` |

The first three are on Circle's Stellar contracts page
(developers.circle.com/cctp/references/stellar-contracts). The USDC contract is
the Stellar Asset Contract of Circle's USDC, `GA5ZSEJY…KZVN`, the same one
Veil's v1 contracts use (`contracts/deployments.json`).

| Chain | Domain | Chain id | USDC | Circle's Fast fee | Standard takes | A real transfer |
|---|---|---|---|---|---|---|
| Base | 6 | 8453 | `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` | 1.3 bps | about 20 minutes | Fast, 22 December |
| Ethereum | 0 | 1 | `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48` | 1 | about 20 minutes | Not yet |
| Arbitrum | 3 | 42161 | `0xaf88d065e77c8cC2239327C5EDb3A432268e5831` | 1.4 | about 20 minutes | Not yet |
| OP Mainnet | 2 | 10 | `0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85` | 1.3 | about 20 minutes | Not yet |
| Polygon | 7 | 137 | `0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359` | no Fast | seconds | Not yet |
| Avalanche | 1 | 43114 | `0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E` | no Fast | seconds | Not yet |
| Unichain | 10 | 130 | `0x078D782b760474a361dDA0AF3839290b0EF57AD6` | 2 | about 20 minutes | Not yet |
| Linea | 11 | 59144 | `0x176211869cA2b568f2A7D4EE941E073a821EE1ff` | 13 | 6 to 32 hours | Not yet |
| World Chain | 14 | 480 | `0x79A02482A880bCE3F13e09Da970dC34db4CD24d1` | 1.3 | about 20 minutes | Not yet |

The fees are Circle's quotes on 22 December; Standard is free. The page asks for
them live. Gas is paid in ETH, except POL on Polygon and AVAX on Avalanche.

### What the route checks on mainnet

`POST /api/cctp/deliver?network=mainnet` with
`{ sourceDomain, transactionHash, walletKey?, wallet? }` runs the checks
[above](#what-veil-checks-before-it-pays) against mainnet's contracts, with
these changes:

| Check | If it fails |
|---|---|
| The server has a mainnet RPC and an open chain and, if it has the key, a delivery account that exists and holds at least 5 XLM | 503, `code: 'closed'`, or 502 if the balance cannot be read |
| The body names one of Veil's chains, and a transaction hash | 400 |
| That chain is open | 503, `code: 'chain-closed'`: the page keeps waiting |
| The burn is of 1 USDC or more | 422, `code: 'below-minimum'`, before Veil reads the transfer's state on Stellar |
| Its nonce is unused, read first from a placeholder account, which needs no key | 200 `already-delivered` |
| The recipient is a Veil wallet that is there and that Veil can sign for (above), or one made in the Android app | 422, `code: 'recipient-refused'`, with `recipient`, and `setup: true` when `walletKey` makes the address: nothing sent, nothing paid |
| Or it is a spending account that can be paid now, and the body names its wallet (`wallet`, `walletKey`) | 422 with `recipient`: `code: 'no-account'`, `'usdc-off'`, `'usdc-blocked'` or `'usdc-full'` when the account cannot take it, with `retryAt` if a delivery failed in the last hour, and otherwise the wallet's own refusal. Nothing sent, nothing paid |
| The message has not expired, nor is about to | 202 `waiting`, while Circle attests it again (with the key) |
| Its delivery has not failed in the last hour, nor twice | 409, `code: 'delivery-failed'` with `retryAt`, or `code: 'delivery-failed-twice'` |
| The server has the mainnet key | 503, `code: 'closed'` |
| The fee, the inclusion bid included, is at most 0.2 XLM | 422 |
| The network takes the delivery | 503, `code: 'busy'` or `'closed'`: nothing paid, nothing remembered, and the caller's limit is given back |
| The delivery succeeds on Stellar | 409, `code: 'delivery-failed'`, or 422 with the account's code when that is why, and it is remembered |

So a server without the key still says whether a transfer was delivered
already. The nonce, the expiry and the failures are read again just before the
delivery, because another delivery may have come first. The hourly limits are
testnet's numbers, counted apart from testnet's. A question about a recipient
and a wallet to set up each count as a lookup.

`walletKey` always goes in the body, never in the address. The page sends it,
with `wallet`, for its own transfers and for one found to its spending account.
It leaves both out for one pasted, or found to the wallet's own address, as a
pasted one may be for another Veil wallet: with them, Veil refuses a wallet that
does not answer to that passkey. When Veil answers that a pasted one is for this
wallet's own spending account, the page asks again with both, once the passkey has
been used if that is needed to know the account. One to somebody else's is not
asked for again: the page says whose it is, and it is brought in from that
wallet's own page. When a transfer is refused and names this wallet, the page asks
about its own address with the passkey. If the wallet only has to be set up, it
asks the person, has that done, and asks for the delivery again.

Before a burn, `{ action: 'check-recipient', recipient, walletKey?, wallet?, sourceDomain? }`
answers 200 `{ network, recipient: { address, ok, reason?, setup?, code?, android? } }`,
400 if the recipient is not a Stellar address, 403 (`code: 'wrong-site'`) to a
page at another address, and 502 when mainnet cannot be read. With
`sourceDomain`, a chain that is not open is a no, with `code: 'chain-closed'`.

`GET /api/cctp/deliver?network=mainnet` answers
`{ relayer, network: 'mainnet', sources: [{ name, domain, fastFeeBps }] }`, the
open chains only.

The route reads and sends through the server's mainnet RPCs, in this order:
`MAINNET_RPC_URL`, `SOROBAN_MAINNET_RPC_URL`, those in `MAINNET_RPC_URLS`, then
the public ones in `lib/rpcFailover.ts`. `MAINNET_RPC_PUBLIC_FALLBACK=off`
leaves the public ones out. Every mainnet request first reads the delivery
account's balance, kept for a minute. An RPC that does not give it within 5
seconds is passed over for the next, in the same request. When none gives it,
or when one dies in the middle of a request, the answer is 502, and the next
request reads the balance again, at the next RPC.

### The owner's setup

Once, before the first transfer.

1. Make a new Stellar mainnet account, used only for these deliveries: not the
   owner's main account, and not a testnet or v2 fee payer. Fund it with 20 XLM,
   and add no trustlines. It never holds USDC. Below 8 XLM Veil sets no wallets
   up, and below 5 XLM mainnet closes.
2. See that the mainnet factory, its wasm and the v1 wallet's wasm have rent
   left on the ledger, and extend all three if not
   ([Known limits](#known-limits)).
3. In Vercel, under Production, set `CCTP_MAINNET_RELAYER_SECRET_KEY` to the
   account's secret key. Only the server reads it. Never give it a
   `NEXT_PUBLIC_` name, and never put it in the repository. Leave
   `CCTP_MAINNET_CHAINS` unset: Base alone is then open.
4. Redeploy. This opens mainnet deposits for every mainnet wallet, so make the
   first real transfers (below) straight after.
5. Open https://app.useveilapp.xyz/api/cctp/deliver?network=mainnet. It must
   answer with that account's address as `relayer`, `"network": "mainnet"`,
   and one source, Base (domain 6), with Circle's Fast fee. A 503 means the
   server has no key, one it cannot read, a delivery account that is missing or
   holds less than 5 XLM, no mainnet RPC to ask, or a `CCTP_MAINNET_CHAINS`
   that names none of Veil's chains. A 502 means it could not read the
   account's balance: try again.

Nothing else needs setting: the route uses the mainnet RPCs the server already
has.

The key pays fees and nothing else. The delivery account signs only the fee: the
simulation runs in enforce mode, and a call that asks for any other signature is
refused. The amount and the recipient are inside Circle's attested message. The
key controls the account's XLM, and no one's USDC.

### The first real transfers

From the owner's own EVM wallet on Base (MetaMask, with about 5 USDC and a
little ETH for gas) into the owner's own Veil wallet on mainnet, 1 USDC each:

1. Fast, with USDC off in Assets. The page sends it to the wallet address (C…):
   check that the confirm step names it in full. Then turn USDC on, and send the
   next to the spending account (G…): the confirm step should name that one.
2. Standard, which takes about 20 minutes.
3. Press "Find my transfer" under "Sent it, but it isn't here?". Both burns
   should be listed as here already, with the same amounts. Paste one of their
   hashes under "I have the transaction instead" too: the page should say it was
   delivered already.
4. Fast, to a new wallet: create a mainnet wallet with a new passkey, in another
   browser profile, and send 1 USDC to it before using it for anything. The
   confirm step should say that Veil sets the wallet up first, and that this
   links it to this website. Check on stellar.expert that the wallet was there
   before the burn on Base. Then send a few XLM to that wallet's spending account
   (G…), which pays for the move and for the USDC trustline, and move the USDC to
   it. That shows the wallet can sign.

Check each burn on basescan.org, and each delivery on
stellar.expert/explorer/public: the delivery account paid the fee, and the
recipient received (amount − Circle's fee) × 10 units. For 1 USDC that is
10,000,000 units on Standard, and about 9,998,700 on Fast at 1.3 bps.

**Done, on 22 December 2026, both Fast and from Base:**

- 1 USDC to a Veil wallet's own address (C…), which arrived in 12 seconds;
- 1 USDC to a spending account (G…), which arrived in 14 seconds.

The owner keeps the transaction hashes, so they are not here. `BASE_MAINNET` in
`lib/cctpChains.ts` is marked `tried: true` since. The picker no longer says that
Veil has not delivered a transfer from Base, and the DeFi screens say that real
transfers have been delivered from it.

**Still to try:** the Standard speed (2), and a deposit to a brand-new wallet
(4). Record what each did here. The owner keeps their hashes too.

### Opening another chain

One chain at a time, once Base has been tried. The page offers only open chains,
and marks the others "Soon", so opening one opens it for everyone. The first
transfer from it is the owner's, straight after, before anybody is told of it.

1. In Vercel, under Production, set `CCTP_MAINNET_CHAINS` to every domain to be
   open, separated by commas, with Base among them: `6,0` for Base and Ethereum.
   The domains are in the table above. A number that is not one of them opens
   nothing. Redeploy.
2. Open https://app.useveilapp.xyz/api/cctp/deliver?network=mainnet, and see
   that it lists the new chain.
3. Send one real transfer of 1 USDC from it to the owner's own wallet, and check
   both transactions as above.
4. If it arrived, record it here, without its hashes, which the owner keeps, and
   set `tried: true` on the chain in `lib/cctpChains.ts`. Until then the picker
   says that Veil has not delivered a transfer from it yet.
5. If it did not, take the domain out again and redeploy.

Taking a chain out also holds the deliveries already on their way from it: the
route answers 503, `code: 'chain-closed'`, until it is put back. A page that is
waiting goes on waiting. The page keeps showing such transfers, and says that
Veil is not delivering from that chain right now. The USDC is not lost: Circle
keeps the message, and it can be delivered later.

### Known limits

- The limits and caches live in each server instance's memory: the hourly and
  daily limits, the pace, Circle's cached fee, the delivery account's balance
  (kept a minute), the one-at-a-time queue, the failed deliveries and when each
  expired message was last sent back to Circle. Each instance counts on its own,
  and a restart forgets them, so a transfer that failed twice may be tried again
  by another instance. At 0.2 XLM each, 300 deliveries an hour could cost up to
  60 XLM an hour per instance, and 60 wallets a day up to 9 XLM a day. Each
  delivery needs a real burn of at least 1 USDC to a Veil wallet, or to a
  spending account that one names.
- Watch the delivery account's XLM. Below 8 XLM the server logs a warning and
  sets no more wallets up; below 5 XLM mainnet closes, and the page says so. The
  5 XLM is the whole balance: the account's 1 XLM reserve, and 20 deliveries at
  0.2 XLM. Transfers sent before it closed wait at Circle, and can be delivered
  from the page once it is topped up and open again.
- When the day's setups are used up, or the delivery account holds less than 8
  XLM, a new wallet has to wait, or set itself up with its first spend, which
  needs a little XLM. Nothing is lost: no USDC is sent to a wallet before it is
  there, and one already on its way waits at Circle.
- The mainnet factory, its wasm and the v1 wallet's wasm are ledger entries with
  rent to pay. On 22 December the owner extended them to ledgers 66,658,482,
  66,658,479 and 66,658,473, about 22 January 2027. If they lapse, setting a
  wallet up may cost more than 0.15 XLM, and Veil then answers `setup-closed`.
  The owner extends them with a signed transaction.
- If the key is ever exposed, empty the account and make a new one. Then set
  the new secret in Vercel and redeploy.
- Asking Circle to attest an expired message again is automatic, but only on
  a server with the mainnet key, and a refusal from Circle is only logged: the
  route asks Circle again at most every 10 minutes, while the page keeps
  asking it to deliver. Should that not work, the owner asks by hand, with
  Circle's `POST /v2/reattest/{nonce}` on `https://iris-api.circle.com`, and
  then delivers it with "Find my transfer", or by its hash.
- The recipient check knows only the v1 wallet's wasm, so a v2 wallet, or any
  other contract, is refused.
- A wallet signs only where it was made for: one made in the Android app from
  that app, and one set up from the web from https://app.useveilapp.xyz. The
  page takes deposits for the first only once the person says the app on their
  phone shows its address. It cannot check that for them.
- An account whose key this session does not have, such as after a passkey prompt
  that was dismissed, is not used: the deposit goes to the wallet address. So does
  one from a tab that was open before this was released, until the wallet has been
  locked and opened again, and from a browser that recovered with a phrase before
  then, until it recovers once more.
- Wallets with a `prf-hkdf` spending account get their deposits at the wallet
  address, and the page does not say that the account is why.
- The page cannot tell which spending account the phone app uses, so it says "if
  Receive there shows this same address" and never that it will.
- A pasted transfer to another Veil wallet that is not on Stellar yet is
  refused, and the page says whose it is. It can be delivered from that wallet's
  own page, which has it set up first.
- Only the page holds a transfer to 100 USDC.

### What was checked on mainnet, with nothing sent

- **A real transfer, made by others.** A Base to Stellar mainnet transfer that
  someone else made and delivered on 19 December is the mainnet test fixture
  (`lib/__tests__/fixtures/cctp-base-to-stellar-mainnet.json`). It was
  delivered in Stellar transaction
  `fb3c2448f83545bc213408912edb045b9c606e5d009f2b814bb05a5514e7d25d`
  (ledger 66078051), one call to the forwarder, charged 0.0253765 XLM. Its
  message was sent by Base's `TokenMessengerV2` and burned Base's USDC. It
  names Stellar's `TokenMessengerMinter`, and the forwarder as both the mint
  recipient and the destination caller: the addresses in the table above. The
  tests read it with the same parser as testnet's. `checkDeposit` accepts it
  on mainnet and refuses it on testnet, and refuses testnet's fixture on
  mainnet.
- **Circle's contracts.** The three ids from Circle's page exist on mainnet.
- **The nine routes, on 22 December.** On each source chain: its chain id, that
  `TokenMessengerV2` names Stellar's minter for domain 27, that its minter lets
  that USDC be burned, up to 10,000,000 at a time, and that the USDC has 6
  decimals. On Stellar: that the minter names that chain's messenger, and mints
  Circle's Stellar USDC for that chain's. A domain that does not exist answers
  null.
- **Circle's fee quotes.** `GET https://iris-api.circle.com/v2/burn/USDC/fees/{domain}/27`
  answered the Fast fees in the table, and 0 for Standard.
- **The wallets there are.** On 22 December the factory had made 20 wallets, all
  with Veil's own site. 7 keep the web origin, and 13 the Android app's. A
  deposit to the wallet's own address goes to the first kind, and to the second
  once the person says the app on their phone shows its address. One to the
  spending account goes to either.
- **Setting a wallet up.** Simulated on mainnet on 22 December: it returned the
  address the passkey makes, for a resource fee of about 0.0757 XLM, or 0.0857
  with the bid.

## The code

| File | What it does |
|---|---|
| `frontend/wallet/lib/cctp.ts` | Shared by both sides: Circle's addresses on each network, the hook data, reading a message, the deposit check, mainnet's limits, who it delivers to and how it sets a wallet up, the burn's calldata and reading it back, Circle's fee quote |
| `frontend/wallet/lib/cctpChains.ts` | The source chains on each network: addresses, gas, fees and times |
| `frontend/wallet/lib/feePayer.ts` | The spending account's key, how it was made, whether a deposit may go to it (`keepableSpendingAccount`), and whether the passkey is needed to know it (`needsPasskeyForSpending`) |
| `frontend/wallet/lib/recovery.ts` | The spending key of a recovery phrase (`phraseSpendingKey`) |
| `frontend/wallet/lib/unfinishedTransfers.ts` | The transfers this browser has sent or been given that have not arrived, per wallet |
| `frontend/wallet/lib/cctpDeposit.ts` | The browser side: the EVM wallet (EIP-1193), the check before the burn, having a wallet set up, the burn, where it lands, asking Veil to deliver |
| `frontend/wallet/lib/findTransfers.ts` | Finding the burns an EVM account made to this wallet |
| `frontend/wallet/lib/bringInFound.ts` | Asking Veil about those found, and waiting for them together |
| `frontend/wallet/lib/evmWallets.ts` | Finding the browser's EVM wallets (EIP-6963), asking them and stopping, what was left in one, and the words for what they answer |
| `frontend/wallet/app/api/cctp/deliver/route.ts` | The delivery route, for both networks |
| `frontend/wallet/app/api/cctp/deliver/brakes.ts` | The pace: how fast one caller, and Veil, may ask, and whose turn it is |
| `frontend/wallet/app/receive/other-chain/page.tsx` | The page |
| `frontend/wallet/components/defi/ChainPicker.tsx` | Choosing the source chain |
| `frontend/wallet/components/defi/EvmWallets.tsx` | Choosing between several EVM wallets, and what to do while one waits |
| `frontend/wallet/components/defi/OpenChains.tsx` | Asking which chains are open, again when there is no answer, and listing them, with the others marked "Soon" |
| `frontend/wallet/components/defi/BridgeRoute.tsx` | The bridge that shows where a transfer is |
| `frontend/wallet/spikes/cctpDeliver.manual.ts` | The route against live testnets, delivering nothing new |
| `frontend/wallet/spikes/cctpDeposit.manual.ts` | A real deposit, Base Sepolia to Stellar, signed with a test key (`spikes/evmSigner.ts`) |

## Testnet proof

Contracts, from Circle's Stellar reference:

| | Testnet |
|---|---|
| `CctpForwarder` | `CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ` |
| `MessageTransmitter` | `CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY` |
| `TokenMessengerMinter` | `CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP` |
| USDC (SAC) | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| Base Sepolia `TokenMessengerV2` | `0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA` |
| Base Sepolia USDC | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` |

What was checked, on 16 December:

- **Reading messages.** A real Base Sepolia to Stellar message, delivered in
  Stellar transaction
  [`9e796ecfe85ed3e609e148a19c41c6040da71c177249699245197b0bfb17cb03`](https://stellar.expert/explorer/testnet/tx/9e796ecfe85ed3e609e148a19c41c6040da71c177249699245197b0bfb17cb03),
  is the test fixture
  (`lib/__tests__/fixtures/cctp-base-sepolia-to-stellar.json`). Every field
  reads as expected, and the hook the page builds for that address is
  byte-for-byte the one the real transfer carried.
- **The amount.** For the delivered Base Sepolia burn
  [`0x7349296eb332d0f83d78ddf58978609ec8659690c9e495d13263290be402fe27`](https://sepolia.basescan.org/tx/0x7349296eb332d0f83d78ddf58978609ec8659690c9e495d13263290be402fe27), the
  route answered `already-delivered` with 15.000001 USDC. The recipient's USDC
  transfer in the delivery transaction
  ([`d5183b1664c2c5e57ecc9e83175140396e0410668ff562dac63f7893d8d57542`](https://stellar.expert/explorer/testnet/tx/d5183b1664c2c5e57ecc9e83175140396e0410668ff562dac63f7893d8d57542))
  was 150,000,010 units:
  the same.
- **The burn's encoding.** `depositForBurnWithHook` built by the page, called
  on Base Sepolia from an unfunded address, reverts with
  `ERC20: transfer amount exceeds allowance`: the contract read the call and
  reached the token transfer. The same bytes with a wrong selector revert with
  no reason.
- **Circle's fee quote.** `GET /v2/burn/USDC/fees/6/27` answered 1.3 bps for
  Fast and 0 for Standard.
- **The spike's signer.** Its transactions recover to the test key, and Base
  Sepolia decodes them; unfunded, the node refused one for lack of funds only.

A deposit made by Veil end to end, on 17 December, with
`spikes/cctpDeposit.manual.ts`: a test key signs in place of the person's EVM
wallet, and the delivery route runs in-process, as the page calls it.

| Step | Result |
|---|---|
| Allow Circle's token messenger to take 1 USDC, on Base Sepolia | [`0x09ea3169e565ed1e7e588b3757c248b3f425f77dcca888874f7957b7bc6c2807`](https://sepolia.basescan.org/tx/0x09ea3169e565ed1e7e588b3757c248b3f425f77dcca888874f7957b7bc6c2807), block 72840388 |
| Burn 1 USDC with the forwarder's hook, Fast, at most 131 units of fee | [`0x9d8df60884413127594a03d981758e86e287a89217f39f88ea4d1d428d47664f`](https://sepolia.basescan.org/tx/0x9d8df60884413127594a03d981758e86e287a89217f39f88ea4d1d428d47664f), block 72840392 |
| Circle attests it | `complete`, Fast (finality 1000), with a fee of 130 units (0.00013 USDC) |
| Veil delivers it on Stellar, 15 seconds after the burn was sent | [`2ff4f699cc6a089cf0f44a45123976a1801162bf152c127b6a1a880986abf595`](https://stellar.expert/explorer/testnet/tx/2ff4f699cc6a089cf0f44a45123976a1801162bf152c127b6a1a880986abf595), ledger 6293261. Veil's delivery account [`GBUJ3VEVGKXFRZ6RXKFMU3D2EJHJ7YE4XXUEIWBXDEHPC7P2XEOO5OLH`](https://stellar.expert/explorer/testnet/account/GBUJ3VEVGKXFRZ6RXKFMU3D2EJHJ7YE4XXUEIWBXDEHPC7P2XEOO5OLH) paid the fee, 0.0564025 XLM |
| What the wallet received | 0.99987 USDC. The forwarder paid `CDS2E2O3…Q4I5` in the same transaction, and its balance went from 0 to 9,998,700 units |
| The same transfer, asked again | `already-delivered`: nothing sent, nothing paid |

The two Base Sepolia transactions cost about 0.000001 ETH in gas.

Then through the page itself: `/receive/other-chain` on a phone-sized screen,
with a stand-in EVM wallet signing with the same test key, where MetaMask
would. The page allowed 1 USDC in
[`0xa9abd4666a2f6ebd6a2c9f50e166abaf42391b63ecc3b92946a69ebd676b3f2f`](https://sepolia.basescan.org/tx/0xa9abd4666a2f6ebd6a2c9f50e166abaf42391b63ecc3b92946a69ebd676b3f2f)
and burned it in
[`0x494e991861a1da6f91ca29f00bacc17bc284a0a7691002a3b202730b2ec9c457`](https://sepolia.basescan.org/tx/0x494e991861a1da6f91ca29f00bacc17bc284a0a7691002a3b202730b2ec9c457).
25 seconds after Send, and 13 after the burn, it said "Delivered 0.99987 USDC to
your wallet address. Veil paid the Stellar fee of 0.0092853 XLM." The delivery
is
[`27026a792f0573c50569055cc81939eb4d8ce4618c4948b237add2f88ce03261`](https://stellar.expert/explorer/testnet/tx/27026a792f0573c50569055cc81939eb4d8ce4618c4948b237add2f88ce03261)
(ledger 6293304), and the wallet then held 1.99974 USDC.

The first delivery cost 0.0564025 XLM and the second 0.0092853 XLM. The first
also created the wallet's USDC balance on Stellar, a new persistent entry.
Every delivery creates one entry, which marks Circle's nonce as used.

Once more on 17 December, through the page as it is now, with the same
stand-in wallet: burned in
[`0xb7c1a15550fe626b2a463623240b58399170b1e8d3419e600369afb7af0cb2f4`](https://sepolia.basescan.org/tx/0xb7c1a15550fe626b2a463623240b58399170b1e8d3419e600369afb7af0cb2f4)
(block 73000263), and delivered 20 seconds after Send in
[`9e01966804b6184f79e19aca80c03d8617126ab091fc22efedf3afb7527f3c05`](https://stellar.expert/explorer/testnet/tx/9e01966804b6184f79e19aca80c03d8617126ab091fc22efedf3afb7527f3c05)
(ledger 6299656) for 0.0099451 XLM. The wallet
then held 2.99961 USDC.

## Not built

- **More real transfers on mainnet.** Two Fast ones from Base have arrived. The
  Standard speed, and a deposit to a brand-new wallet, have not been tried with
  real money ([The first real transfers](#the-first-real-transfers)). The other
  eight chains stay closed until the owner opens them
  ([Opening another chain](#opening-another-chain)).
- **Limits that outlast one server.** On both networks the limits live in each
  server instance's memory, and so does mainnet's memory of failed deliveries.
  A shared count, a daily XLM budget, and an alert beyond the server's log when
  the delivery account runs low are not built.
- **Real transfers from the other eight test chains.** Their routes are read, not
  yet used. The picker says so until each has `tried: true` in `lib/cctpChains.ts`.
- **Solana.** It needs a different wallet and burn.
- **Attesting again on testnet.** There an expired message (past its
  `expirationBlock`) is refused with a plain explanation. On mainnet Veil asks
  Circle to attest it again ([What is built](#what-is-built)).
- **Leaving Stellar.** Sending USDC out of Veil to another chain is the same
  protocol in reverse and is not built.
