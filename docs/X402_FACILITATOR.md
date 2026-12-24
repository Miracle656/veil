# Veil's x402 facilitator

Veil runs its own x402 facilitator on Stellar testnet. It checks and settles
"exact" payments from Veil v2 wallets, which are contract accounts, and Veil's
fee payer (V2_FEE_RELAY.md) pays the network fee. With it, an agent holding a
key on a v2 wallet (ADR 0009) can buy from a paid API with no passkey prompt,
and the wallet's own rules decide each payment: its daily limit and its list
of shops.

Built on 17 December 2026, during the Stellar Hacks Full Orbit hackathon. Veil's
x402 payer and its demo seller existed before (X402_PAYER.md, November 2026).
New on 17 December: the payer's contract-account path, this facilitator, the
shops' paid API, and buying over x402 on `/agent-limits`.

## Why Veil runs its own

The reference facilitator (`@x402/stellar` 2.34.0, the latest release on
17 December 2026) cannot settle a payment from a smart account that pays
under an allowance:

- **It refuses any contract event other than the token's transfer.** A payment
  under an allowance runs the spending limit policy, which emits
  `spending_limit_enforced`. The payment is refused with
  `invalid_exact_stellar_payload_event_not_transfer` (x402 issues #3352 and
  #3764). x402 PR #3399 would read only the token's own events; it is open and
  not merged.
- **Its fee ceiling is 50,000 stroops** (x402 issue #3515). These payments cost
  more: 0.0185 XLM, and 0.2287 XLM for the first one under a new allowance
  (below).

## What it settles

Everything else follows the reference facilitator, reason codes included. The
codes below drop the `invalid_exact_stellar_` prefix.

| It checks | Refused with |
|---|---|
| x402 version 2, scheme `exact`, network `stellar:testnet` | `payload_malformed`, `unsupported_scheme`, `invalid_network` |
| The token is testnet XLM, USDC or EURC | `payload_wrong_asset` |
| The price: `payTo` a `G…` or `C…` address, an amount above 0 in whole units, a timeout of 1 to 300 seconds | `payload_malformed` |
| One operation: a contract call, with no source account of its own | `payload_wrong_operation`, `payload_unsafe_tx_or_op_source` |
| `transfer(from, to, amount)` on the price's token, to exactly `payTo`, of exactly the price | `payload_wrong_function_name`, `payload_wrong_recipient`, `payload_wrong_amount` |
| The payer is a contract running the v2 wallet Wasm, checked on the ledger, and never the fee payer | `payload_payer_not_supported` (Veil's own), `payload_facilitator_is_payer` |
| One permission: the payer's own, signed, for exactly this call, with no nested calls | `payload_no_auth_entries`, `payload_unexpected_pending_signatures`, `payload_unsupported_credential_type`, `payload_missing_payer_signature`, `payload_facilitator_in_auth`, `payload_has_subinvocations`, `payload_wrong_operation` |
| The permission ends within the price's timeout: `ceil(timeout / 5 s)` ledgers, plus 2 for a facilitator that is behind. It has not ended. | `signature_expiration_too_far`, `signature_expired` (Veil's own) |
| A simulation from the fee payer in `enforce` mode. The wallet's own rules run, so a payment to a shop not on the list, over the limit, or by a key that was taken away fails here. | `payload_simulation_failed`, with the wallet's contract error, such as `Error(Contract, #4203)` |
| The token's events: one transfer, from the payer, to `payTo`, of the price, and no mint, burn or clawback. Other contracts' events are not read: the rule x402 PR #3399 proposes. | `payload_event_not_transfer`, `payload_no_transfer_events`, `payload_multiple_transfers`, `payload_event_wrong_from`, `payload_event_wrong_to`, `payload_event_wrong_amount` |
| The contracts it runs: Veil's v2 contracts, the token and the payer, and no other | `payload_payer_not_supported` |
| The fee: at most 2,000 XLM, the fee relay's most for one call | `payload_fee_exceeds_maximum` |

**The fee payer signs nothing but the fee,** as in the fee relay. It makes its
own account the transaction's source, simulates in `enforce` mode, and checks
again afterwards that only the payer's permission will be signed
(`lib/v2/relayPolicy.ts`). The code is `lib/x402Facilitator.ts`.

## Endpoints

| Endpoint | Answer |
|---|---|
| `GET /api/x402/facilitator/supported` | `{ kinds, extensions, signers }`: the one kind it settles, and the fee payer's address |
| `POST /api/x402/facilitator/verify` | `{ isValid, invalidReason?, invalidMessage?, payer? }` |
| `POST /api/x402/facilitator/settle` | `{ success, errorReason?, errorMessage?, payer?, transaction, network }`: the transaction's hash |

- **The body is the x402 v2 facilitator request:** `{ x402Version: 2, paymentPayload, paymentRequirements }`. The payment is checked against `paymentRequirements`, which is the seller's own price.
- **Without `V2_RELAYER_SECRET_KEY`, all three answer 503.**

## Limits

- **It shares the fee relay's limits:** the same fee payer account, one transaction at a time per server instance, and the same 100,000 XLM a day per instance, 25,000 of it for one caller (`lib/v2/feePayer.ts`).
- **Its own:** 60 requests per caller (IP) per hour, and requests of up to 64 KB.
- **Like the relay, it reads the caller's IP only to count requests,** in memory, and does not log it.

## The shops' paid API

`GET /api/x402/shop?to=G…&name=Cafe` is a paid API for `/agent-limits`.

- **Without a payment:** 402, with a price of 1 XLM to the shop at `to`, a 60-second timeout and the fee sponsored.
- **With a payment:** this facilitator settles it in the same process. The answer is 200 with the item and a receipt in `PAYMENT-RESPONSE`, or 402 with the reason.
- **The shops are the throwaway testnet accounts the screen makes for each visit,** so the address to pay comes with the request. Whether the agent may pay it is the wallet's decision, on chain.

## The demo at `/pay-per-use`

`GET /api/x402/demo` is paid from an ordinary account, in testnet USDC or EURC.
The public facilitator settled those payments until testnet's storage got dear:
on 22 December 2026 it refused them, because it pays at most 0.005 XLM in fees
and one cost 0.0058. Where Veil's fee payer is set up, this facilitator settles
them now (`78f452c83a4415d7570846714a77d1d4ca470e6b1b9c053441697247a9d24ba3`),
for that one seller, at its own price to its own address, 60 an hour per caller.
The endpoints above still settle payments from Veil v2 wallets only.

## How the agent pays

- **`lib/x402.ts` pays from either kind of account:** a classic account (X402_PAYER.md), or a contract account, which signs the one permission its own way.
- **On `/agent-limits` the agent's Ed25519 key signs for the wallet** under its allowance (`signAllowanceAuthEntry`), so there is no passkey prompt.
- **The payer simulates first,** so a payment the wallet would refuse is never sent, and the screen says why.
- **The signed expiry must be the one the payer asked for,** or nothing is sent.

## On testnet, 17 December 2026

A run of `/agent-limits` on localhost with a test passkey, with the agent
buying over x402, and a limit of 4 XLM a day. The test wallet is
`CCFWLKWAJAF5W7NOMWFHLDKQYZ44OSIFBBIRM232XQWLK22TJTUCILJ4`.

| Step | Result |
|---|---|
| Create the test wallet | `63c12ba4f54461f10686cf0ed9d1b6f4367b0f5f0eb55016ff167f558de0a25b`, 0.0680 XLM |
| Give the agent a key: 4 XLM a day, Cafe only | `3bff690d95498afaa40aac3f0d7d9397be024dff8b131a72cf902bf5d2b3e998`, 0.2696 XLM |
| The agent buys from Cafe over x402, 1 XLM | `26370144fb936b2b57472d1494d9b2272b69d39bfc04b8800876b8a03cc45057`, 0.2287 XLM |
| The agent buys from Bookshop, not on the list | Refused before anything was sent: not on the list |
| The agent adds Bookshop to its own list | Refused: not a call its key may sign |
| The owner adds Bookshop | `ff2b6bfe03fe3406909955d157a803a5c6b38d7b6e3732a35456769211553082`, 0.0118 XLM |
| The agent buys from Bookshop over x402 | `f14475bef265990acc63ea52195eaeba476356c8a8e2a0ab04605d0e40fe6f41`, 0.0185 XLM |
| The agent pays Bookshop 1 XLM directly | `632947a53fd51cba4658e965b1191823d069b5dcb1f3f88f57fca5161182500c`, 0.0185 XLM |
| The owner removes Cafe | `9f11d52e8cfa55c6003ae26668a945d291afe39e8273bd5f3d1699c0d0b428ed`, 0.0024 XLM |
| The agent buys from Cafe | Refused: not on the list |
| The agent buys from Bookshop over x402, its fourth XLM | `dc0781068f6289e32c3fe43ee4f0ff0b2a39731dc47210d7b96b856d1b0e56b2`, 0.0186 XLM |
| The agent buys from Bookshop again | Refused: over the limit |
| The owner takes the key away | `8971eaea712c824af7604c194c5adfd00ae3a5748577a9073bf36e4539471aff`, 0.0039 XLM |
| The agent buys from Bookshop | Refused: no key any more |

- **Horizon shows each purchase as one transfer of 1 XLM** from the wallet to the shop.
- **Veil's fee payer `GAFKJMDQ…QKGV` paid every fee.**
- **All four refusals came from the wallet's own rules,** in the payer's simulation.
- **The first payment under a new allowance costs more** than later ones. Paying directly showed the same (ADR 0009).

## Not built

- **Mainnet.** The facilitator and the fee payer sign only testnet transactions.
- **Payments from accounts other than Veil v2 wallets,** the demo's aside. Sellers taking those can use the reference facilitator.
- **Veil's main assistant buying under a key of its own.** On `/agent-limits`, Veil's assistant decides what to buy and the page pays with the agent's key (docs/AGENT_ASSISTANT.md); the chat at `/agent` holds no such key.
- **The `upto` scheme, and tokens other than XLM, USDC and EURC.**
- **Taking the event rule upstream.** x402 PR #3399 is open.
