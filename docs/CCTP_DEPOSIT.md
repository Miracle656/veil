# Deposits from another chain

A person with USDC on another chain can move it into their Veil wallet without
holding any XLM. Their own EVM wallet, such as MetaMask, burns the USDC on the
source chain through Circle's CCTP V2. Circle attests the burn. Veil hands the
attested message to Circle's `CctpForwarder` on Stellar, which mints the USDC
and pays it to the wallet. Veil pays that last transaction's fee.

Testnet only, from nine EVM test chains (below). The page is
`/receive/other-chain`, linked from Receive on testnet.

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
one only clears it from the list: the hash can still be pasted under "Already
sent it?". Removing the wallet from the browser clears them all.

Circle's Stellar guide sets both the mint recipient and the destination caller
to the forwarder, and Veil delivers only messages that do. The page always
builds the burn itself, so a person never types these fields.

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
| The simulation succeeds in enforce mode, so the call needs no one's signature | 422 |
| The fee is at most 1 XLM | 422 |
| Limits: 30 deliveries an hour from one caller, 300 an hour from everyone, and 1,200 lookups an hour from one caller | 429 |

A delivery answers `{ status: 'delivered', hash, recipient, amount, feeXlm }`.

`GET /api/cctp/deliver` gives the fee payer's address, the source chains and
Circle's Fast fee for each, kept for five minutes because Circle limits how
often it is asked. The page asks Veil rather than Circle for the fee: the
wallet's security policy lets its pages reach only a fixed list of hosts, and
Circle's is not one of them.

## Turning it on

Set `CCTP_RELAYER_SECRET_KEY` (server only) to a funded testnet account. Use a
different account from `V2_RELAYER_SECRET_KEY`, so the two never race for a
sequence number. `CCTP_RELAYER_RPC_URL` is optional. Unset, the route answers
503 and the page says Veil is not delivering here.

## The code

| File | What it does |
|---|---|
| `frontend/wallet/lib/cctp.ts` | Shared by both sides: Circle's addresses, the hook data, reading a message, the deposit check, the burn's calldata, Circle's fee quote |
| `frontend/wallet/lib/cctpChains.ts` | The source chains: addresses, gas, fees and times |
| `frontend/wallet/lib/unfinishedTransfers.ts` | The transfers this browser has sent or been given that have not arrived, per wallet |
| `frontend/wallet/lib/cctpDeposit.ts` | The browser side: the EVM wallet (EIP-1193), the burn, where it lands, asking Veil to deliver |
| `frontend/wallet/app/api/cctp/deliver/route.ts` | The delivery route |
| `frontend/wallet/app/receive/other-chain/page.tsx` | The page |
| `frontend/wallet/components/defi/ChainPicker.tsx` | Choosing the source chain |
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
  Stellar transaction `9e796ecf…cb03`, is the test fixture
  (`lib/__tests__/fixtures/cctp-base-sepolia-to-stellar.json`). Every field
  reads as expected, and the hook the page builds for that address is
  byte-for-byte the one the real transfer carried.
- **The amount.** For the delivered Base Sepolia burn `0x7349296e…fe27`, the
  route answered `already-delivered` with 15.000001 USDC. The recipient's USDC
  transfer in the delivery transaction (`d5183b16…7542`) was 150,000,010 units:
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
| Allow Circle's token messenger to take 1 USDC, on Base Sepolia | `0x09ea3169…2807`, block 72840388 |
| Burn 1 USDC with the forwarder's hook, Fast, at most 131 units of fee | `0x9d8df608…664f`, block 72840392 |
| Circle attests it | `complete`, Fast (finality 1000), with a fee of 130 units (0.00013 USDC) |
| Veil delivers it on Stellar, 15 seconds after the burn was sent | `2ff4f699…f595`, ledger 6293261. Veil's delivery account `GBUJ3VEV…5OLH` paid the fee, 0.0564025 XLM |
| What the wallet received | 0.99987 USDC. The forwarder paid `CDS2E2O3…Q4I5` in the same transaction, and its balance went from 0 to 9,998,700 units |
| The same transfer, asked again | `already-delivered`: nothing sent, nothing paid |

The two Base Sepolia transactions cost about 0.000001 ETH in gas.

Then through the page itself: `/receive/other-chain` on a phone-sized screen,
with a stand-in EVM wallet signing with the same test key, where MetaMask
would. The page allowed and burned 1 USDC (`0xa9abd466…3f2f`,
`0x494e9918…c457`). 25 seconds after Send it said "Delivered 0.99987 USDC to
your wallet address. Veil paid the Stellar fee of 0.0092853 XLM." The delivery
is `27026a79…3261` (ledger 6293304), and the wallet then held 1.99974 USDC.

The first delivery cost 0.0564025 XLM and the second 0.0092853 XLM. The first
also created the wallet's USDC balance on Stellar, a new persistent entry.
Every delivery creates one entry, which marks Circle's nonce as used.

Once more on 17 December, through the page as it is now, with the same
stand-in wallet: burn `0xb7c1a155…b2f4` (block 73000263), delivered 20 seconds
after Send in `9e019668…3c05` (ledger 6299656) for 0.0099451 XLM. The wallet
then held 2.99961 USDC.

## Not built

- **Mainnet.** It needs Circle's mainnet attestation service and forwarder
  (`CBZL2IH7F6BIDAA3WBNXYKIXSATJGMSW7K5P5MJ6STX5RXN47TZJDF5T`), a minimum
  amount, and deliveries limited to Veil wallets, so that strangers' tiny
  transfers cannot spend the fee payer's XLM.
- **Real transfers from the other eight chains.** Their routes are read, not
  yet used. The picker says so until each has `tried: true` in `lib/cctpChains.ts`.
- **Solana.** It needs a different wallet and burn.
- **Attesting again.** An expired message (past its `expirationBlock`) is
  refused with a plain explanation; asking Circle to attest it again is not
  built.
- **Leaving Stellar.** Sending USDC out of Veil to another chain is the same
  protocol in reverse and is not built.
