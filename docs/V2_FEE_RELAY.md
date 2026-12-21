# Veil's fee payer for v2 wallets

A v2 wallet signs only authorization entries, never the transaction itself, so
any account can be the transaction's source and pay its fee. The fee payer is
that account, run by Veil: `POST /api/v2/relay` takes a wallet's call and its
signed authorizations, makes a Veil account the source, pays the fee and
submits it. A new user can create a wallet and use it without ever holding XLM
for fees. Testnet only, like the v2 wallet itself.

Until now `/v2-test` paid fees from a throwaway account made in the browser
and funded by Friendbot. That stood in for this shared fee payer, which
mainnet has no Friendbot to replace.

## What it pays for

`lib/v2/relayPolicy.ts` decides from the call alone, before any simulation.
The route then checks the ledger.

| Call | Paid for? |
|---|---|
| The v2 factory's `deploy`: creating a wallet | Yes. Nobody signs it yet. |
| A call to the wallet itself, signed by it: signers, allowances | Yes |
| `add_recipient` or `remove_recipient` on the recipient list policy (ADR 0009), signed by the wallet the call names | Yes |
| `transfer` of XLM, USDC or EURC, signed by the wallet it comes from | Yes |
| Any other contract, even when a wallet signs | No: 403 |
| A token call other than `transfer` | No: 403 |
| A signature by an ordinary Stellar account | No: 403 |
| Any authorization that borrows the transaction's source | No: 403 |
| A signer that is not a Veil v2 wallet: a contract not running the wallet Wasm `35c073bd…91e5` | No: 403, checked on the ledger |
| Uploading or creating a contract outside the factory | No: 403 |

**The fee payer signs nothing but the fee.**
- An authorization that borrows the source would make the fee payer authorize the call, so the route refuses it.
- The route simulates in `enforce` mode, so a call that needs a signature it was not given fails (422). Simulation does not record one for it.
- After simulation, the route checks again that only the wallets' own authorizations will be signed.
- So a call that names the fee payer as the sender of a payment is refused, and the testnet run below shows it.

## Limits

| Limit | Value |
|---|---|
| Most paid to create a wallet | 20 XLM |
| Most paid for any other call | 2 XLM |
| Calls per caller (IP) per hour | 60 |
| New wallets per caller per hour | 5 |
| Spent per server instance per day | 1,000 XLM |
| Signatures per call | 4 |

- **The counts live in each server instance's memory.** They are a first line against one caller emptying the fee payer, not accounting.
- **One transaction at a time per instance**, because each takes the fee payer's next sequence number. Two instances submitting at once can still collide; the loser answers 502 and the wallet can retry.
- **The route reads the caller's IP only to count requests,** in memory, and does not log it. Like any relayer, its operator can see which transactions it submits and where they came from (ADR 0007, "What an observer still learns").
- **Veil's x402 facilitator pays from the same account** (X402_FACILITATOR.md). It takes turns in the same queue and spends from the same 1,000 XLM a day. Both use `lib/v2/feePayer.ts`.

## Turning it on

- Set `V2_RELAYER_SECRET_KEY` (server only) to the secret key of a funded testnet account.
- `V2_RELAYER_RPC_URL` is optional and defaults to `https://soroban-testnet.stellar.org`.
- Without the key, `GET /api/v2/relay` answers 503, and `/v2-test` goes back to paying from its throwaway account.
- The testnet fee payer used below is `GAFKJMDQKILSZXEPPGEIYRV4ZX6HJ6VGNSTB4GN4GFFJLULWXZNBQKGV`, funded by Friendbot. Its key is the Stellar CLI identity `veil-testnet-relayer` on the machine that made it.

## On testnet, 16 December 2026

**From the terminal.** `spikes/v2Relay.manual.ts` calls the route in-process; it needs `-c jest.spikes.config.js`, because the ML-DSA code ships only as ES modules. The wallet is a private account (ADR 0007), whose keys can sign without a passkey.

| Step | Result |
|---|---|
| Create wallet `CDS2E2O3…Q4I5` through the fee payer | `bf402ca2dbeab6b967c5ff3e71b799177316d3d1c33425ffde9208e3b4697c00`, fee 13.7538345 XLM paid by Veil. Its balance afterwards: 0 XLM. |
| A throwaway account sends it 20 XLM | Balance 20 XLM |
| The wallet pays 1 XLM through the fee payer | `739fff5e11ca2bb2d26ad26705abaab838afccc14a0cf278e361d8e72c6f9f07`, fee 0.117836 XLM paid by Veil. Balance exactly 19 XLM. |
| A payment out of the fee payer's own account | Refused, 403 |
| The same, with an authorization that borrows the source | Refused, 403 |
| The wallet's payment without its signature | Refused, 422: `HostError: Error(Auth, InvalidAction)` |
| The fee payer's balance | Down by exactly the two fees, 13.8716705 XLM |

**In the page.** A headless browser ran `/v2-test` with a virtual passkey that supports PRF:

| Step | Result |
|---|---|
| Create the main account (passkey and ML-DSA-65) | `58b660…edfee3`, fee 0.0652 XLM, "paid by Veil" |
| Pay 1 XLM from it | `736242…7dbfe8`, fee 0.1232 XLM, "paid by Veil". Fee taken from the wallet: none. |

## What the first wallet cost, and why

**Creating a wallet costs about 0.065 XLM. The first one today cost 13.75 XLM.** Nearly all of that, 13.747 XLM, was rent.

The transaction restored six ledger entries that testnet had archived in the eight days since the v2 contracts were deployed on 8 December:
- the factory's instance;
- the ML-DSA-65 verifier's and Ed25519 verifier's instances;
- three contract Wasms, the wallet's own among them.

That is 58,836 bytes written, against 1.3 KB for the wallet created in the page minutes later.

What follows from that:
- **Keep the shared v2 contracts' time to live extended.** Otherwise the next user pays to restore them.
- **A wallet creation that must restore them still fits** under the 20 XLM cap.
- **A payment that must restore them does not**, so it is refused until something restores them.

**Done for the hackathon, on 16 December.** The deployer:
- restored the spending-limit policy's instance, which had been archived;
- extended the factory's, the three verifiers' and the policy's instances, and their six Wasms, by 518,400 ledgers (30 days), to about 15 January 2027.

The four verifier and policy instances and the six Wasms cost 75.6 test XLM.

## Not built

- Mainnet. The route signs only testnet transactions, and the v2 wallet is not on mainnet.
- Limits that hold across server instances, and channel accounts to submit in parallel. OpenZeppelin's Channels relayer does both, behind an API key.
- The wallet app itself: `/v2-test` and `/agent-limits` are the only callers today. The mobile app has no v2 wallet yet.
- Keeping the shared contracts' time to live extended on a schedule.
