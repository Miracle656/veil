// Copied from frontend/wallet/lib/depositNetworks.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * What differs by network when a deposit address (W…) is paid or watched: every
 * number and the few words, in one place. The code around it asks here, and does
 * not ask which network it is on.
 *
 * Testnet's fees are tuned for testnet (@veil/testnet-fees) and never reach
 * mainnet. Mainnet's numbers come from what was read there on 23 December 2026
 * (docs/DEPOSIT_ADDRESSES.md, "What it costs on mainnet").
 */
import { Networks } from '@stellar/stellar-sdk'
import { inclusionFee } from '@veil/sdk'
import { roomFor } from '@veil/testnet-fees'

import type { DepositAsset } from './depositAddresses'
import type { VeilNetworkName } from './network'

/** The part of the RPC's getFeeStats that matters here: what contract calls bid lately, in stroops. */
export interface FeeStats {
  sorobanInclusionFee?: { p99?: unknown }
}

export interface DepositNetwork {
  /** What a payment on it is signed over. */
  passphrase: string
  /** Its name at the start of a sentence. */
  name: string
  /** The bid for a place in a ledger, in stroops. The others in the ledger decide what of it is paid. */
  bid: (stats: FeeStats | null) => number
  /** Whether the bid needs the network's own fee statistics. */
  asksFees: boolean
  /** Added to what the simulation asks for storage and work, in stroops, on top of what assembleCall adds. What is not used is not paid. */
  margin: (asked: number) => number
  /** The most that may be signed for as a fee, bid and all, in stroops. Null: whatever fits in a transaction. */
  mostFee: number | null
  /** The XLM that Send keeps free for the fee. */
  room: number
  /** What Send says the fee is. */
  feeSaid: string
  /** The most that Send pays at a time, in whole XLM, USDC or EURC. Null: no limit. */
  mostAtOnce: number | null
  /** Whether the wallet that is paid is looked up first, and Send says what is missing before the passkey. */
  realMoney: boolean
  /** The most ledgers to ask events of in one go. Null: as many as the RPC looks through by itself. */
  ledgersAtOnce: number | null
  /** How often to come back for the names of those who paid, before the network forgets them. */
  comeBack: string
  /** How often the owner's page looks for payments, and how often a pay page does. */
  ownerLooksMs: number
  payerLooksMs: number
  /** After this long without an answer to whether a link was paid already, it can be paid all the same, with a word about it. Null: it waits for the answer. */
  waitToKnowMs: number | null
}

const XLM = 10_000_000

/**
 * Mainnet's bid: what the wallet bids there for everything (0.01 XLM), or twice
 * what 99 of 100 contract calls bid when that is more, and never above 0.1 XLM.
 */
const USUAL_BID = Number(inclusionFee('mainnet'))
const MOST_BID = XLM / 10
function mainnetBid(stats: FeeStats | null): number {
  const lately = Number(stats?.sorobanInclusionFee?.p99)
  return Math.min(Math.max(USUAL_BID, Number.isFinite(lately) ? Math.ceil(lately) * 2 : 0), MOST_BID)
}

export const DEPOSIT_NETWORKS: Readonly<Record<VeilNetworkName, DepositNetwork>> = {
  testnet: {
    passphrase: Networks.TESTNET,
    name: 'The test network',
    // 0.1 test XLM. At the smallest bid, 100 stroops, a payment of ours was taken on
    // 23 December 2026 and never reached a ledger before its time was over: half of
    // the calls on testnet bid 200 or more then, and one in ten 100,000.
    bid: () => 1_000_000,
    asksFees: false,
    margin: () => 0,
    mostFee: null,
    room: roomFor(0) / XLM + 1,
    feeSaid: 'Usually less than 0.02 XLM',
    mostAtOnce: null,
    realMoney: false,
    ledgersAtOnce: null,
    comeBack: 'Open this page or Home at least once a week.',
    ownerLooksMs: 6_000,
    payerLooksMs: 3_000,
    waitToKnowMs: null,
  },
  mainnet: {
    passphrase: Networks.PUBLIC,
    name: 'Stellar',
    bid: mainnetBid,
    asksFees: true,
    // A quarter for the room withRoom gives, and 0.01 XLM for storage that is renewed on the way.
    margin: (asked) => Math.ceil(asked / 4) + XLM / 100,
    // The dearest ordinary payment, a wallet's first in an asset, signs for about 0.075
    // XLM, or 0.165 while others bid so much that the bid is at its limit, and pays about
    // 0.044. Half an XLM is three times the most of these: enough for a day on which storage
    // costs more, and still a small loss if it all went.
    mostFee: XLM / 2,
    // More than the 0.165 above, so that what the form lets through is not refused after the passkey.
    room: 0.2,
    feeSaid: 'Usually less than 0.05\u00A0XLM, never more than 0.5\u00A0XLM',
    mostAtOnce: 10,
    realMoney: true,
    // The RPCs there give up on 5,000 or more after 10 seconds of work, and look through 2,000 in one or two.
    ledgersAtOnce: 2_000,
    // Home looks for 20 seconds, which is not enough for a week of mainnet.
    comeBack: 'Open this page at least once a week, and leave it open until it shows its last look. After some days that can take a few minutes.',
    // One key is shared by everybody's wallet there, so it is asked less often.
    ownerLooksMs: 15_000,
    payerLooksMs: 15_000,
    // A link that is some days old takes minutes to look through there.
    waitToKnowMs: 10_000,
  },
}

/** Why Send does not pay `amount` at a time on `network`, or null when it does. */
export function tooMuchAtOnce(network: VeilNetworkName, asset: DepositAsset, amount: bigint): string | null {
  const { mostAtOnce } = DEPOSIT_NETWORKS[network]
  if (mostAtOnce === null || amount <= BigInt(mostAtOnce) * BigInt(XLM)) return null
  return `While this is new on mainnet, Veil pays a deposit address at most ${mostAtOnce} ${asset} at a time.`
}
