'use client'

/**
 * "Pay with test money", from the press to the moment the page itself has seen
 * the payment come in. One payment at a time, and a second one only when
 * somebody presses again and the first is known not to have gone through.
 */
import { useCallback, useEffect, useRef, useState } from 'react'

import type { PayRequest } from '@/lib/depositAddresses'
import { NETWORKS } from '@/lib/network'
import { payWithTestMoney, testMoneyFor, type TestMoney, type TestPayStep } from '@/lib/payWithTestMoney'
import { ask, wait } from '@/lib/rpcAsk'
import { UnconfirmedTransactionError } from '@/lib/txUnconfirmed'

import type { Payments } from './usePayments'

/** How often a payment that nobody confirmed is looked up. */
const LOOK_UP_EVERY_MS = 4_000
/** After this long the page says that it went through though it has not seen it. */
export const LATE_MS = 25_000

export type TestPayment =
  /** `stopped`: another payment came in before this one was sent. */
  | { is: 'ready'; stopped?: boolean }
  | { is: 'paying'; money: TestMoney; step: TestPayStep }
  /** In a ledger, and not seen by the reader yet. */
  | { is: 'arriving'; money: TestMoney; hash: string; late: boolean }
  /** Sent, and nobody knows whether it went through. */
  | { is: 'unsure'; money: TestMoney; hash: string; until: number }
  /** Known not to have gone through. */
  | { is: 'failed'; why: string }

/** What became of a transaction that nobody confirmed. Null while that cannot be said. */
async function outcomeOf(url: string, hash: string, until: number, signal: AbortSignal): Promise<'paid' | 'refused' | 'too late' | null> {
  try {
    // Its envelope is left alone: it holds the W address, which the Stellar SDK cannot read.
    const { status, latestLedgerCloseTime } = (await ask(url, 'getTransaction', { hash }, signal)) as { status?: unknown; latestLedgerCloseTime?: unknown }
    if (status === 'SUCCESS') return 'paid'
    if (status === 'FAILED') return 'refused'
    // By the network's own clock, not this device's, which can be wrong.
    return status === 'NOT_FOUND' && Number(latestLedgerCloseTime) > until ? 'too late' : null
  } catch {
    return null
  }
}

export interface TestPay {
  now: TestPayment
  /** What the button would pay. Undefined while that is asked, null when there is no button. */
  money: TestMoney | null | undefined
  /** What is still to pay in smallest units. Null when any amount will do. */
  missing: bigint | null
  /** The transactions this page sent itself. Kept here, as one can be seen to come in before its sender hears of it. */
  own: ReadonlySet<string>
  pay: () => void
}

export function useTestPayment(request: PayRequest, { cameIn, look }: Pick<Payments, 'cameIn' | 'look'>): TestPay {
  const { address, network, asset, amount } = request
  const { networkPassphrase, rpcUrl } = NETWORKS[network]
  const already = asset ? (cameIn.totals[asset] ?? 0n) : 0n
  const missing = amount === null ? null : amount > already ? amount - already : 0n

  const [money, setMoney] = useState<TestMoney | null>()
  useEffect(() => {
    if (missing === 0n) return
    const stop = new AbortController()
    setMoney(undefined)
    void testMoneyFor(networkPassphrase, { asset, amount: missing }, stop.signal).then((offer) => {
      if (!stop.signal.aborted) setMoney(offer)
    })
    return () => stop.abort()
  }, [networkPassphrase, asset, missing])

  const [now, setNow] = useState<TestPayment>({ is: 'ready' })
  /** The payment that is being made. Not state: a second press can come before the first is drawn. */
  const making = useRef<{ stop: AbortController; sending: boolean } | null>(null)
  const own = useRef(new Set<string>())
  useEffect(() => () => making.current?.stop.abort(), [])

  const pay = useCallback(async () => {
    if (making.current || !money) return
    const mine = { stop: new AbortController(), sending: false }
    making.current = mine
    const { signal } = mine.stop
    setNow({ is: 'paying', money, step: 'account' })
    // Somebody may have paid since the page last looked.
    look()
    try {
      const { hash } = await payWithTestMoney(networkPassphrase, address, money, {
        signal,
        onStep: (step) => {
          mine.sending = step === 'paying'
          setNow({ is: 'paying', money, step })
        },
      })
      own.current.add(hash)
      setNow({ is: 'arriving', money, hash, late: false })
    } catch (error) {
      if (error instanceof UnconfirmedTransactionError) {
        own.current.add(error.hash)
        setNow({ is: 'unsure', money, hash: error.hash, until: error.validUntil ?? Infinity })
      } else if (signal.aborted) {
        setNow({ is: 'ready', stopped: true })
      } else {
        // A sentence of our own is a plain Error. Anything else was not written for a person.
        const said = error instanceof Error && error.name === 'Error' ? error.message : ''
        setNow({ is: 'failed', why: said || 'Something went wrong on this page before the payment was sent. Nothing was paid. Try again.' })
      }
    } finally {
      making.current = null
    }
  }, [address, money, networkPassphrase, look])

  // Another payment came in while the test account was being made: this one would
  // pay too much. Where any amount will do, another's payment is no reason to stop.
  const paidByOthers = cameIn.deposits.length
  useEffect(() => {
    if (amount !== null && paidByOthers > 0 && making.current && !making.current.sending) making.current.stop.abort()
  }, [amount, paidByOthers])

  // The reader says when it is paid. Until it has seen this one, the page waits for it.
  const hash = now.is === 'arriving' || now.is === 'unsure' ? now.hash : null
  const arrived = hash !== null && [...cameIn.deposits, ...cameIn.others].some((deposit) => deposit.txHash === hash)
  useEffect(() => {
    if (arrived) setNow({ is: 'ready' })
  }, [arrived])

  useEffect(() => {
    if (now.is !== 'arriving' || now.late) return
    const timer = setTimeout(() => setNow({ ...now, late: true }), LATE_MS)
    return () => clearTimeout(timer)
  }, [now])

  useEffect(() => {
    if (now.is !== 'unsure') return
    const stop = new AbortController()
    void (async () => {
      while (!stop.signal.aborted) {
        const outcome = await outcomeOf(rpcUrl, now.hash, now.until, stop.signal)
        if (stop.signal.aborted) return
        if (outcome === 'paid') return setNow({ is: 'arriving', money: now.money, hash: now.hash, late: false })
        if (outcome) {
          const why = outcome === 'refused' ? 'The test network refused this payment.' : 'The test network did not take this payment in time, and it can no longer go through.'
          return setNow({ is: 'failed', why: `${why} Nothing was paid. Try again.` })
        }
        await wait(LOOK_UP_EVERY_MS, stop.signal)
      }
    })()
    return () => stop.abort()
  }, [now, rpcUrl])

  return { now: arrived ? { is: 'ready' } : now, money, missing, own: own.current, pay: () => void pay() }
}
