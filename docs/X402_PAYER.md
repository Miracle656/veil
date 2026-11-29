# Paying with x402 from a Veil wallet

**Status: working end to end on testnet, with a screen. Mainnet paying is switched off until it has been run with real money.**

## What x402 is

x402 makes the old "HTTP 402 Payment Required" status do something. A server answers a request with 402 and a price. The client signs a payment for exactly that price and asks again. The server settles the payment and returns what was asked for. No account, no card, no subscription: one request, one small payment.

On Stellar the scheme is called "exact" (x402 version 2):

- The price is an amount of one token (given as a contract id), to one address.
- The payer signs **one thing**: permission for that token's `transfer(from = payer, to, amount)`, valid for a few ledgers. It does not sign a transaction.
- The seller's *facilitator* builds the transaction around that permission, pays the network fee, and submits it.

## What Veil has

`frontend/wallet/lib/x402.ts` is a payer written directly against the specification. It does three things:

1. **Reads the price** from the `PAYMENT-REQUIRED` header.
2. **Checks it against limits the person set**, before anything is signed: the network, the one token allowed (USDC, by contract id, never by name), and the most one request may cost. It also refuses a recipient that is not a normal account, a price that is not a positive whole number, and a signature asked to stay valid for more than five minutes.
3. **Builds and signs** the permission for exactly that price, checks its own work by decoding what it built, confirms on the network that the payment would go through, and sends it in the `PAYMENT-SIGNATURE` header.

It pays once per request at most. It sends no cookies and does not follow a redirect with a payment attached. It only pays `https` addresses.

### Who pays

The **spending account**: the classic `G…` account whose key the browser holds. A passkey smart wallet (`C…`) cannot pay x402 directly today, because the scheme expects an ordinary account's signature (tracked upstream as x402 issue 3158).

So the money path is the one the assistant's airtime top-ups already use: the wallet gives the assistant a capped USDC allowance, enforced by the wallet contract on chain, and each payment is drawn from it into the spending account. See `docs/ALLOWANCE_SPEND.md`.

## Proof

Run on Stellar **testnet** on 2026-11-29 with keys made for the run, using `frontend/wallet/spikes/x402Testnet.manual.ts`. The payment was built by `lib/x402.ts` and checked and settled by the public reference facilitator at `https://x402.org/facilitator`.

| Step | Result |
|---|---|
| Payer | `GAVI3CHPOT5YYWWLE5XWZVBHCG4U7CWSWSYYBCXR4ABSKR6Q4EP5ZT6G` |
| Seller | `GC5MEO3HV6SK4GQZEDNXFBC5GKJO6KLX73UHPXNC6WFQ3FPPLRG327AV` |
| Token | testnet USDC, contract `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| Price | `10000` units (0.001 USDC) |
| Network check with the signature attached | passed |
| Facilitator `/verify` | `{"isValid":true,"payer":"GAVI3CHPOT5YYWWLE5XWZVBHCG4U7CWSWSYYBCXR4ABSKR6Q4EP5ZT6G"}` |
| Facilitator `/settle` | success, transaction `02d9cd8b5db19fa3e115d71cccd9cb0caec10cfc4245918c7800f2f2e672fa25` |
| Seller's USDC afterwards | `0.0010000` |

Testnet is reset from time to time; after a reset these will no longer be found. Run the script again for new ones.

**Not proven:** a payment on mainnet, and a payment drawn from the allowance. Both need real money to move, so they wait for the owner's say-so.

## The demo: Veil as the seller too

To have something to pay, Veil runs a small paid endpoint of its own.

- **`GET /api/x402/demo`** (`frontend/wallet/app/api/x402/demo/route.ts`, logic in `lib/x402Seller.ts`). Asked without a payment it answers 402 with a price of 0.001 testnet USDC. Asked with a payment it has the facilitator verify and settle it, and only then returns the content with a receipt.
- It is **testnet only**. The price is in testnet USDC, and the facilitator and the network cannot be changed from configuration. No real money can be spent on it. `X402_DEMO=off` switches it off.
- The server holds no key. It always sends the facilitator **its own** price, never the copy the payer says it accepted.
- By default it is paid into `GBTB4CT7MFEEWZAEPFU7K7DA5W466HLE6BSRGPD6B4KMEBRIG5P4RZMV`, a testnet account made for this whose key was not kept. A testnet reset removes it; set `X402_DEMO_PAY_TO` to a new testnet account with a USDC trustline when that happens.

**The screen** is `/pay-per-use` (linked from Assistant allowance): choose a limit per request, enter an address, see the price and who is paid, pay, and see what came back. Everything paid is listed with its full transaction hash. On testnet a button buys 0.05 test USDC for the spending account.

### Proof of the whole loop

Run on testnet on 2026-11-29 with `frontend/wallet/spikes/x402DemoRoute.manual.ts`, which calls the real route handler:

| Step | Result |
|---|---|
| Asked with no payment | 402, price `10000` units to `GBTB4CT7MFEEWZAEPFU7K7DA5W466HLE6BSRGPD6B4KMEBRIG5P4RZMV` |
| Asked with a payment from `GD3AAKLTYJQXBCAN53MNYT4BVZNQEVMUPDB2RRE35NTQDB6ZAOV44MWC` | 200, content returned |
| Receipt | success, transaction `e608a3fb7c6c66aabb2854d483a388e7af0a69e6bf65100add00c27ce1eff407` |
| The same payment sent a second time | 402, refused by the facilitator; nothing served |

### Mainnet

On mainnet the screen says paying is not switched on. The code path exists: each payment is first drawn from the assistant's allowance, so the wallet contract's cap applies, then paid. It has not been run with real money, so it stays behind `NEXT_PUBLIC_X402_MAINNET=1`. Do not set that until one small payment has been made and checked by hand.

## What is missing before this is a feature

1. **Something to pay.** As of 2026-11-29 we know of no Nigerian service, and no streaming platform, that accepts x402. The realistic first uses are paid data APIs, and our own endpoints.
2. **The assistant using it.** Today a person pays from the screen. The assistant paying on its own, inside the allowance, is the next step.
3. **A facilitator for mainnet** if Veil is to *sell* over x402. The reference facilitator used above is testnet only. The mainnet ones (OpenZeppelin Channels, AgentSmith) need an API key.
4. **Our own page rules.** The wallet's content security policy only lets pages talk to a fixed list of hosts. Paying a third-party address from the screen needs that host allowed, or a route on our server that carries the request (never a key).
5. **CORS.** A browser can only read the price if the seller's server exposes the `PAYMENT-REQUIRED` and `PAYMENT-RESPONSE` headers and allows `PAYMENT-SIGNATURE`. A seller that has not done that cannot be paid from a web page, only through a server in between. That server would carry the request, never a key.

## One thing to know about timing

A payment is refused if its signature stays valid longer than the facilitator allows, and the facilitator measures "now" from its own connection to the network, which can be a few ledgers behind ours (x402 issue 3168). `signatureExpirationLedger` holds two ledgers back for that reason.
