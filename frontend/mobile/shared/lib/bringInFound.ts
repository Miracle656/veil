// Copied from frontend/wallet/lib/bringInFound.ts by scripts/copy-shared.mjs. Change it there, then run the script.
import { fetch } from './onPhone'
/**
 * Having Veil bring in the transfers lib/findTransfers.ts found (docs/CCTP_DEPOSIT.md).
 *
 * Each is asked about once first, so what can be delivered now is. Those that
 * Veil says are still on their way are then waited for together: one question
 * at a time goes round them, so a slow one holds up no other, and the server is
 * asked no more for five than for one.
 *
 * Kept as not arrived is what Veil has said is on its way, and what a spending
 * account cannot take now, so that it can be brought in once it can. No answer
 * says nothing of a transfer: it may have arrived long ago.
 */

import { isAccountNeed, type CctpNetwork } from './cctp'
import { BACKOFF_MS, DeliveryRefused, PASSING, WAIT_MS, askDelivery, pause, type DeliveryAnswer, type Delivered } from './cctpDeposit'
import { evmErrorMessage } from './evmWallets'
import { forgetUnfinished, keepUnfinished } from './unfinishedTransfers'

/** A transfer to bring in. */
export type FoundTransfer = {
  /** Its transaction on the source chain. */
  hash: string
  /** The addresses of this wallet's that it pays. */
  recipients: readonly string[]
  /**
   * The wallet's passkey public key as hex, when it pays the spending account:
   * on mainnet Veil delivers there only for the wallet it goes with. Null for
   * one to the wallet's own address.
   */
  walletKey: string | null
}

/** What became of a transfer that was found. */
export type Became =
  | { is: 'asking' }
  /** On its way, by Veil's own word. `setUp`: the wallet it is for has to be set up first. */
  | { is: 'coming'; setUp?: true }
  | { is: 'here' | 'brought'; delivered: Delivered }
  /** Veil gave no answer, so it is not known whether it has arrived. */
  | { is: 'unchecked'; why: string }
  | { is: 'refused'; why: string; retryAt?: Date }

/**
 * Between two questions of the wait. One caller gets 1,200 an hour from Veil's
 * server, and one a second (app/api/cctp/deliver/route.ts): this makes 900.
 */
const GAP_MS = 4_000
/** Before the first question is asked once more, when it got no answer. The server may only have been asked too fast. */
const REST_MS = 2_000

const refused = (error: unknown): Became => ({
  is: 'refused',
  why: evmErrorMessage(error),
  retryAt: error instanceof DeliveryRefused ? error.retryAt : undefined,
})

type Answer = DeliveryAnswer | { status: 'set-up'; error: unknown } | { status: 'refused'; error: unknown } | { status: 'silent'; error: unknown }

/** Why there was no answer, when the server says so itself and asking again in a moment would not help. */
const saidWhy = (error: unknown): string | null =>
  error instanceof DeliveryRefused && (error.status === 429 || error.code === 'closed' || error.code === 'chain-closed')
    ? error.message
    : null

export async function bringInFound(opts: {
  /** The wallet they are for, and are listed for when they have not arrived. */
  wallet: string
  /** CCTP's number for the chain they left. */
  domain: number
  /** Newest first. */
  transfers: readonly FoundTransfer[]
  network: CctpNetwork
  /** The page has gone: nothing more is asked. */
  gone: AbortSignal
  /** Whether to go on after the first question about each. Not once the person has stopped the look. */
  mayWait: boolean
  /** The wait starts, or goes on after `setUp`. Returns how the person stops it. */
  startWaiting: () => AbortSignal
  /** Have the wallet set up. False when the person would rather not. Asked for once at most. */
  setUp: () => Promise<boolean>
  onBecame: (hash: string, became: Became) => void
  /** What the wait is for, in Veil's words. */
  onWaiting: (detail: string) => void
  fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  now?: () => number
}): Promise<void> {
  const { wallet, domain, transfers, network, gone, mayWait, startWaiting, onBecame, onWaiting } = opts
  const { fetchImpl = (url, init) => fetch(url, init), sleep = pause, now = Date.now } = opts

  const ask = async ({ hash, recipients, walletKey }: FoundTransfer): Promise<Answer> => {
    try {
      return await askDelivery(domain, hash, network, fetchImpl, walletKey, wallet)
    } catch (error: unknown) {
      if (!(error instanceof DeliveryRefused) || error.code === 'busy' || PASSING.includes(error.status)) return { status: 'silent', error }
      const mine = error.code === 'recipient-refused' && !!error.recipient && recipients.includes(error.recipient)
      return { status: mine ? 'set-up' : 'refused', error }
    }
  }
  const keep = (hash: string, became: Became) => {
    keepUnfinished(wallet, { domain, hash })
    onBecame(hash, became)
  }

  /** What came of setting the wallet up, once it was needed. */
  let isSetUp: boolean | { failed: unknown } | null = null
  const needsSetUp: FoundTransfer[] = []
  /** Those to go on asking about, the next one first. */
  const coming: FoundTransfer[] = []

  /** Say what `answer` makes of `transfer`, and whether it is to be asked about again. `heard`: Veil has said before that it is on its way. */
  const take = (transfer: FoundTransfer, answer: Answer, heard: boolean) => {
    const { hash } = transfer
    if (answer.status === 'waiting') {
      keep(hash, { is: 'coming' })
      onWaiting(answer.detail)
      coming.push(transfer)
    } else if (answer.status === 'set-up' && isSetUp !== true) {
      keep(hash, { is: 'coming', setUp: true })
      needsSetUp.push(transfer)
    } else if (answer.status === 'silent') {
      if (heard) coming.push(transfer)
      else onBecame(hash, { is: 'unchecked', why: saidWhy(answer.error) ?? 'Veil could not get an answer. Look again in a moment.' })
    } else if (answer.status === 'set-up' || answer.status === 'refused') {
      const { error } = answer
      const say = error instanceof DeliveryRefused && isAccountNeed(error.code) ? keep : onBecame
      say(hash, refused(error))
    } else {
      forgetUnfinished(wallet, hash)
      onBecame(hash, { is: answer.status === 'delivered' ? 'brought' : 'here', delivered: answer })
    }
  }

  for (const transfer of transfers) {
    if (gone.aborted) return
    let answer = await ask(transfer)
    if (answer.status === 'silent' && !saidWhy(answer.error) && mayWait) {
      await sleep(REST_MS, gone)
      if (gone.aborted) return
      answer = await ask(transfer)
    }
    take(transfer, answer, false)
  }
  if (!mayWait) return
  // The oldest is the likeliest to be ready.
  coming.reverse()

  const until = now() + WAIT_MS
  let stop: AbortSignal | null = null
  let missed = 0
  let rest = GAP_MS
  for (;;) {
    if (gone.aborted) return
    if (needsSetUp.length > 0) {
      if (isSetUp === null) {
        isSetUp = await opts.setUp().catch((failed: unknown) => ({ failed }))
        stop = null
        if (gone.aborted) return
      }
      const those = needsSetUp.splice(0)
      if (isSetUp === true) {
        coming.unshift(...those)
        rest = 0
      } else if (isSetUp) {
        for (const { hash } of those) onBecame(hash, refused(isSetUp.failed))
      }
    }
    if (coming.length === 0) return
    stop ??= startWaiting()
    if (stop.aborted || now() + rest > until) return
    await sleep(rest, stop)
    if (stop.aborted || gone.aborted) return
    const transfer = coming.shift() as FoundTransfer
    const answer = await ask(transfer)
    take(transfer, answer, true)
    if (answer.status === 'silent') {
      rest = BACKOFF_MS[Math.min(missed, BACKOFF_MS.length - 1)]
      missed += 1
      onWaiting(`${saidWhy(answer.error) ?? 'Veil could not get an answer just now.'} It will ask again in ${rest / 1000} seconds.`)
    } else {
      rest = GAP_MS
      missed = 0
    }
  }
}
