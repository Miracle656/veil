// Copied from frontend/wallet/lib/pools/unconfirmed.ts by scripts/copy-shared.mjs. Change it there, then run the script.
import { fetch, localStorage } from '../onPhone'
/**
 * A pools transaction (lib/pools/send.ts) that was sent, and that the network
 * has not answered for. It is kept on this device from just before it is sent
 * until the network says what became of it, so closing the page loses nothing,
 * and while there is one nothing else is sent: a second try could go in twice.
 *
 * It is settled soon by itself. A transaction can go through only until its
 * time bounds run out, so once a later ledger has closed without it, it never will.
 */
import { getNetworkName, type VeilNetwork, type VeilNetworkName } from '../network'

export interface SentPoolTx {
  hash: string
  /** The last moment it can go through, in Unix seconds. */
  validUntil: number
  what: 'put-in' | 'take-out'
  /** The pool, in words: "XLM and USDC". */
  pool: string
}

/** Horizon forgets after about a year. What is older than this is never asked about, only let go. */
const FORGET_AFTER_SECONDS = 30 * 86_400
/** For a Horizon that is a few ledgers behind the one that answered first. */
const BEHIND_SECONDS = 30
const ANSWER_WAIT_MS = 10_000

const keyOf = (account: string, network: VeilNetworkName) => `veil_pool_sent:${network}:${account}`

/** The transaction kept for `account`, or null when there is none or it cannot be read. */
export function sentPoolTx(account: string, network: VeilNetworkName = getNetworkName()): SentPoolTx | null {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(keyOf(account, network)) ?? 'null')
    if (!saved || typeof saved !== 'object') return null
    const { hash, validUntil, what, pool } = saved as Record<string, unknown>
    if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash) || typeof pool !== 'string') return null
    if (typeof validUntil !== 'number' || !Number.isFinite(validUntil)) return null
    if (what !== 'put-in' && what !== 'take-out') return null
    return validUntil < Date.now() / 1000 - FORGET_AFTER_SECONDS ? null : { hash, validUntil, what, pool }
  } catch {
    return null
  }
}

/** Keeps it. False when this browser keeps nothing. */
export function keepSentPoolTx(account: string, sent: SentPoolTx, network: VeilNetworkName = getNetworkName()): boolean {
  try {
    localStorage.setItem(keyOf(account, network), JSON.stringify(sent))
    return true
  } catch {
    return false
  }
}

/** Lets go of `hash`, and of no other: another window may have sent one since. */
export function forgetSentPoolTx(account: string, hash: string, network: VeilNetworkName = getNetworkName()): void {
  try {
    if (sentPoolTx(account, network)?.hash === hash) localStorage.removeItem(keyOf(account, network))
  } catch {
    // Blocked storage kept nothing.
  }
}

export type PoolTxOutcome = 'went-through' | 'did-not' | 'not-yet' | 'unknown'

async function ask(url: string): Promise<Response> {
  return fetch(url, { signal: AbortSignal.timeout(ANSWER_WAIT_MS), cache: 'no-store' })
}

/** What became of it, as the network says now, by its own clock. */
export async function poolTxOutcome(sent: Pick<SentPoolTx, 'hash' | 'validUntil'>, net: VeilNetwork): Promise<PoolTxOutcome> {
  try {
    // The ledger first: one that closes after this look could still hold it.
    const ledgers = await ask(`${net.horizonUrl}/ledgers?order=desc&limit=1`)
    const closed = ledgers.ok
      ? Date.parse(((await ledgers.json()) as { _embedded?: { records?: { closed_at?: string }[] } })._embedded?.records?.[0]?.closed_at ?? '') / 1000
      : NaN
    const found = await ask(`${net.horizonUrl}/transactions/${sent.hash}`)
    if (found.ok) {
      const { successful } = (await found.json()) as { successful?: boolean }
      return successful === true ? 'went-through' : successful === false ? 'did-not' : 'unknown'
    }
    if (found.status !== 404 || !Number.isFinite(closed)) return 'unknown'
    return closed > sent.validUntil + BEHIND_SECONDS ? 'did-not' : 'not-yet'
  } catch {
    return 'unknown'
  }
}
