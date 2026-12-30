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
The route then checks the ledger, and what the simulation touches.

| Call | Paid for? |
|---|---|
| The v2 factory's `deploy`: creating a wallet | Yes. Nobody signs it yet. |
| A call to the wallet itself that changes its settings, signed by it: signers, allowances | Yes |
| The wallet's `execute`, which calls any contract there is, or its `upgrade` | No: 403 |
| A call that would run any contract but Veil's v2 contracts, the three tokens and the wallets that sign, such as a policy of somebody's own | No: 403, from the simulation's footprint |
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

**When the network goes silent.** Every question to the RPC has 15 seconds, because calls go one at a time. A call that was sent and never confirmed answers 502 with its hash and says it may still go through. Its fee stays counted against the day's budget. A transaction that failed on chain counts for what it was charged.

## Limits

| Limit | Value |
|---|---|
| Most paid for one call, whatever it is | 2,000 XLM |
| Calls per caller (IP) per hour | 60 |
| New wallets per caller per hour | 12 |
| Spent per server instance per day | 100,000 XLM, of which one caller gets at most 25,000 |
| Signatures per call | 4 |

- **The counts live in each server instance's memory.** They are a first line against one caller emptying the fee payer, not accounting.
- **One transaction at a time per instance**, because each takes the fee payer's next sequence number. When two instances submit at once, the network keeps one. The other notices, waits 3 seconds, takes the next number and sends again, up to 6 times in all (`lib/v2/feePayer.ts`). After that it answers 503: the call did not go through.
- **The route reads the caller's IP only to count requests,** in memory, and does not log it. Like any relayer, its operator can see which transactions it submits and where they came from (ADR 0007, "What an observer still learns").
- **Veil's x402 facilitator pays from the same account** (X402_FACILITATOR.md). It takes turns in the same queue and spends from the same 100,000 XLM a day. Both use `lib/v2/feePayer.ts`.

- **The limits are high because testnet's XLM has no value.** They stop one call, or one caller, from emptying the fee payer. What a call should cost is not their job: rent on testnet can move a thousandfold (below).
- **The fee payer fills itself up.** Holding less than 5,000 XLM, it asks Friendbot for more before it pays (`lib/testnetPayer.ts`). Friendbot sends 10,000 to an account that holds less than that, whether new or not, and answers 400 to one that holds more. The account that delivers USDC from other chains does the same (CCTP_DEPOSIT.md).
- **Every fee gets room over its simulation: 10 XLM and a tenth of what was asked,** because rent moves before the transaction lands. What is not used comes back. So a call whose simulation asks more than about 1,809 XLM is over the limit.
- **A fee above 429.4967295 XLM goes out as a fee bump** by the fee payer of its own transaction, because a transaction's own fee field holds 32 bits.
- **Both rules are in one file,** `sdk/src/testnetFees.ts` (`@veil/testnet-fees` in the wallet), which every testnet call in the wallet and the SDK goes through. Its `roomFor` says how the room was chosen.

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

## When testnet's storage is dear, 22 December 2026

Above a network's target size, rent climbs steeply (CAP-66). On 22 December
testnet held 7.10 GB for a target of 7.00, and 1 KB cost about 84 XLM for 30
days, against 0.43 at the target. With the limits of 20 and 2 XLM this page
used to give, nothing could be created or paid. Fees charged that day, all
paid by Veil's fee payer through `/agent-limits` and `/v2-test`:

| Step | Fee | Transaction |
|---|---|---|
| Create a wallet | 26.8135 XLM | `5ed3a81e2b6c0e02ec5d37715473be69a2406609fecff9fd16587a26ce5f9834` |
| Pay from it for the first time | 56.9315 XLM | `e53b1f573f0e096a8d95c675eb2c91062185200af652c06ab75f66b17cf78466` |
| Give the agent its key, restoring the recipient list policy | 1,455.5316 XLM, in a fee bump | `d4b303dd8b4a1bd9827ff3dd6dd6f2ffb1c4956e109aecb3281585f314043ac3` |
| Give a helper its key, nothing to restore | 29.1043 XLM | `cff4fed447ab38371fdc037708136636c52b8d28133d9e2350731fcb995ab1f2` |
| The agent's first purchase over x402 | 92.3700 XLM | `64c2e103167a5f40493ba9305a28be2c1f01959ddaf1603e78b5d802914b95be` |
| Its second | 6.9279 XLM | `9b93b736727a0c08bb6a4d6ec9febe1625028b0f955a3cd9e7636fafd2cc7954` |
| Add a shop to the list | 3.8138 XLM | `f49cd132b5c0aa05b8d873f6423994beedee12e45f8ab960da119d3b22bd99c9` |
| Take the key away | 0.0083 XLM | `b7ee7442ef44cc914d45b1aa64ae47832c0b3dd67981444bae296f77e6862a60` |

That evening testnet's target was raised to 9.00 GB, and the same calls went back
to fractions of an XLM: creating a wallet took 0.0630
(`0d7fe38762856442bd2d70f3b2c86e17ca822e2f9ded787952d1c1761b9ac25f`). The rules
stay, because it can climb above that again.

**Restoring an archived contract is the dearest thing there is,** and above
about 1.4 times that day's rent it passes the 2,000 XLM limit. So keep them
alive: that day the recipient list policy was extended to about 15 January
2027, like the others, in
`b48c5642a71946014f5172ee12e0467cc200840ca702336b084abf5a1d8ab5f8` (3,364 XLM).
Since 30 December all of them are paid for until 31 March 2027 (below).

## What the first wallet cost, and why

**Creating a wallet costs about 0.065 XLM. The first one today cost 13.75 XLM.** Nearly all of that, 13.747 XLM, was rent.

The transaction restored six ledger entries that testnet had archived in the eight days since the v2 contracts were deployed on 8 December:
- the factory's instance;
- the ML-DSA-65 verifier's and Ed25519 verifier's instances;
- three contract Wasms, the wallet's own among them.

That is 58,836 bytes written, against 1.3 KB for the wallet created in the page minutes later.

What follows from that:
- **Keep the shared v2 contracts' time to live extended.** Otherwise the next user pays to restore them.
- **Whether a call that must restore them fits** depends on the rent of the day (above).

**Done for the hackathon, on 16 December.** The deployer:
- restored the spending-limit policy's instance, which had been archived;
- extended the factory's, the three verifiers' and the policy's instances, and their six Wasms, by 518,400 ledgers (30 days), to about 15 January 2027.

The four verifier and policy instances and the six Wasms cost 75.6 test XLM.

**Again on 30 December, to 31 March 2027.** All six v2 contracts, the price guard and the three
perps markets on testnet, with their Wasms and the wallet's own. The first of these transactions is
[`5fb7f56814eb467c4799e9e1e3182dec0d0d7453f928ef8935582d03b3006ba5`](https://stellar.expert/explorer/testnet/tx/5fb7f56814eb467c4799e9e1e3182dec0d0d7453f928ef8935582d03b3006ba5)
and the last
[`3c26038b1f968a327fa1ee7e1ad9618f6027a9da32e51580edbbec4a29fb37a6`](https://stellar.expert/explorer/testnet/tx/3c26038b1f968a327fa1ee7e1ad9618f6027a9da32e51580edbbec4a29fb37a6).

## Not built

- Mainnet. The route signs only testnet transactions, and the v2 wallet is not on mainnet.
- Limits that hold across server instances, and channel accounts to submit in parallel. OpenZeppelin's Channels relayer does both, behind an API key.
- The wallet app itself: `/v2-test` and `/agent-limits` are the only callers today. The mobile app has no v2 wallet yet.
- Keeping the shared contracts' time to live extended on a schedule.
