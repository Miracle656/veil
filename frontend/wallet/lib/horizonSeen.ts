/**
 * Waits for Horizon to have a transaction that a Soroban node has confirmed.
 *
 * The two are different servers and each reads the ledgers for itself, so
 * Horizon can be a moment behind. A balance read from it right after a move
 * would still be the old one, and a payment built from it would carry a number
 * that is used already.
 */
import { Horizon } from '@stellar/stellar-sdk'

import { getNetwork } from './network'
import { within } from './timeLimit'

const GAP_MS = 500
export const SEEN_LIMIT_MS = 10_000

/** Resolves when Horizon has `hash`, or after ten seconds without it. Never throws. */
export async function seenByHorizon(hash: string): Promise<void> {
  const horizon = new Horizon.Server(getNetwork().horizonUrl)
  const until = Date.now() + SEEN_LIMIT_MS
  while (Date.now() < until) {
    const has = horizon.transactions().transaction(hash).call().then(() => true, () => false)
    if (await within(has, until - Date.now())) return
    await new Promise((resolve) => setTimeout(resolve, GAP_MS))
  }
}
