// Copied from frontend/wallet/lib/unconfirmed.ts by scripts/copy-shared.mjs. Change it there, then run the script.
import { localStorage } from './onPhone'
/**
 * The last transaction of a kind that was sent and not confirmed, kept in this browser
 * from just before it is sent. Pools, Yield and Send (lib/depositsPaid.ts) have their
 * own; this is for swaps, and for what airtime pays. While there is one, no other is
 * sent: a second try could go in twice.
 */
import { Horizon } from '@stellar/stellar-sdk'

import { outcomeOf } from './depositsPaid'
import { isHorizonNotFound } from './horizonError'
import { NETWORKS, type VeilNetworkName } from './network'
import { LOOK_LIMIT_MS, withTimeLimit } from './txUnconfirmed'

export type Kind = 'swap' | 'airtime'

export interface SentTrade {
  hash: string
  /** The last moment it can go through, in Unix seconds. Null when it names none: then it is asked about for an hour. */
  until: number | null
  /** What it was, in words: "10 XLM for USDC". For airtime, the order's number. */
  what: string
}

/** Said when an order for naira would be paid while another payment is not confirmed. */
export const ORDER_IN_DOUBT = 'A payment you made a moment ago is not confirmed yet, so nothing more was paid. Wait until Veil knows what became of it.'

/** For how long one without a last moment is asked about. */
const FORGET_AFTER_SECONDS = 3_600

const keyOf = (network: VeilNetworkName, account: string, kind: Kind) => `veil_${kind}_sent:${network}:${account}`
/** Holds them when this browser lets nothing be written down. They are gone when the page closes. */
const inMemory = new Map<string, string>()

function kept(key: string): string | null {
  if (inMemory.has(key)) return inMemory.get(key)!
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

export function sentTrade(network: VeilNetworkName, account: string, kind: Kind): SentTrade | null {
  try {
    const { hash, until, what } = (JSON.parse(kept(keyOf(network, account, kind)) ?? 'null') ?? {}) as Record<string, unknown>
    if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash) || typeof what !== 'string') return null
    return { hash, until: typeof until === 'number' ? until : null, what }
  } catch {
    return null
  }
}

/** Just before it is sent: from here on it may go through. */
export function keepTrade(network: VeilNetworkName, account: string, trade: SentTrade, kind: Kind): void {
  const key = keyOf(network, account, kind)
  const text = JSON.stringify({ ...trade, until: trade.until ?? Math.floor(Date.now() / 1000) + FORGET_AFTER_SECONDS })
  try {
    localStorage.setItem(key, text)
    inMemory.delete(key)
  } catch {
    inMemory.set(key, text)
  }
}

export function forgetTrade(network: VeilNetworkName, account: string, hash: string, kind: Kind): void {
  if (sentTrade(network, account, kind)?.hash !== hash) return
  const key = keyOf(network, account, kind)
  inMemory.delete(key)
  try {
    localStorage.removeItem(key)
  } catch {
    // Blocked storage kept nothing.
  }
}

export type Became = 'went-through' | 'did-not'

/** What became of it. Null while that cannot be said. */
export const tradeOutcome = (network: VeilNetworkName, trade: SentTrade): Promise<Became | null> =>
  whatBecame(network, trade.hash, trade.until ?? Math.floor(Date.now() / 1000) + FORGET_AFTER_SECONDS)

/**
 * What became of any transaction that nobody confirmed. The nodes forget one after some
 * days, so what they do not know, once its time is over, is looked up at Horizon as
 * well. Null while it cannot be said.
 */
export async function whatBecame(network: VeilNetworkName, hash: string, until: number): Promise<Became | null> {
  const outcome = await outcomeOf(network, hash, until)
  if (outcome !== 'too late') return outcome === null ? null : outcome === 'paid' ? 'went-through' : 'did-not'
  try {
    const { successful } = await withTimeLimit(new Horizon.Server(NETWORKS[network].horizonUrl).transactions().transaction(hash).call(), LOOK_LIMIT_MS)
    return successful ? 'went-through' : 'did-not'
  } catch (error) {
    return isHorizonNotFound(error) ? 'did-not' : null
  }
}

/** Why no other swap is made now: the last one may still go through, or it did. */
export class LastSwapError extends Error {
  constructor(message: string, readonly wentThrough: boolean) {
    super(message)
    this.name = 'LastSwapError'
  }
}

/** Throws while a swap of before may still go through, and once when it did: the person may be making it a second time. */
export async function settleSwapBefore(network: VeilNetworkName, account: string): Promise<void> {
  const before = sentTrade(network, account, 'swap')
  if (!before) return
  const became = await tradeOutcome(network, before)
  if (!became) throw new LastSwapError('Your last swap is not confirmed yet, so nothing more was swapped. Wait two minutes, then try again.', false)
  forgetTrade(network, account, before.hash, 'swap')
  if (became === 'went-through') {
    throw new LastSwapError(`Your last swap went through: ${before.what}. Nothing more was swapped now. Look at what you have, then swap again if you still want to.`, true)
  }
}
