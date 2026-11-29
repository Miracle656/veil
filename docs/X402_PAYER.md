# Paying with x402 from a Veil wallet

**Status: the payer works and is proven on testnet. Nothing in the app uses it yet.**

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

## What is missing before this is a feature

1. **Something to pay.** As of 2026-11-29 we know of no Nigerian service, and no streaming platform, that accepts x402. The realistic first uses are paid data APIs, and our own endpoints.
2. **A screen.** A per-request limit, the address being paid, the price before it is paid, and a list of what was paid with full transaction hashes.
3. **A facilitator for mainnet** if Veil is to *sell* over x402. The reference facilitator used above is testnet only. The mainnet ones (OpenZeppelin Channels, AgentSmith) need an API key.
4. **CORS.** A browser can only read the price if the seller's server exposes the `PAYMENT-REQUIRED` and `PAYMENT-RESPONSE` headers and allows `PAYMENT-SIGNATURE`. A seller that has not done that cannot be paid from a web page, only through a server in between. That server would carry the request, never a key.

## One thing to know about timing

A payment is refused if its signature stays valid longer than the facilitator allows, and the facilitator measures "now" from its own connection to the network, which can be a few ledgers behind ours (x402 issue 3168). `signatureExpirationLedger` holds two ledgers back for that reason.
