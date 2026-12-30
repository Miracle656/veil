'use client'

/** The block of colour on a pay page: how the payment stands, and the button that pays it with test money. */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Check } from 'lucide-react'

import { Stage, TxLink } from '@/components/ui/Job'
import type { PayRequest } from '@/lib/depositAddresses'
import type { PaidDeposit } from '@/lib/depositsPaid'
import type { MuxedDeposit } from '@/lib/muxedDeposits'
import type { TestPayStep } from '@/lib/payWithTestMoney'

import type { Payments } from './usePayments'
import type { TestPay, TestPayment } from './useTestPayment'
import { CameInList } from '../CameInList'
import { asksFor, figure, money, moneyOf } from '../words'
import { VEIL } from './WaysToPay'
import { NETWORK_WORDS } from './words'

/** What is asked for, in the page's first figures. */
function Asked({ request: { kind, asset, amount, network, address, note, noteDropped } }: { request: PayRequest }) {
  return (
    <>
      <dl className="veil-rows">
        <div>
          <dt>Asked for</dt>
          <dd>{asset && amount !== null ? money(amount, asset) : asksFor({ kind, asset, amount })}</dd>
        </div>
        {note && (
          <div>
            <dt>Their note</dt>
            <dd>
              <q dir="auto">{note}</q>
            </dd>
          </div>
        )}
        <div>
          <dt>Network</dt>
          <dd>{NETWORK_WORDS[network].name}</dd>
        </div>
        <div>
          <dt>To</dt>
          <dd className="veil-mono">{/* They all begin alike, so more of the end than usual. */}
          {`${address.slice(0, 4)}…${address.slice(-8)}`}</dd>
        </div>
      </dl>
      {noteDropped && <p className="veil-small">The note in this link is not shown. It is too long, or has characters that hide.</p>}
    </>
  )
}

const STEPS: Record<TestPayStep | 'arriving', string> = {
  account: 'Make a test account',
  buying: 'Buy test USDC with its test XLM',
  paying: 'Send the payment',
  arriving: 'See it come in',
}

/** The same for a screen reader, which hears one of them alone: what is being done, and not something to do. */
const DOING: typeof STEPS = {
  account: 'Making a test account.',
  buying: 'Buying test USDC.',
  paying: 'Sending the payment.',
  arriving: 'Sent. Waiting to see it come in.',
}

/** After this long from the press, the page no longer says how long it takes. */
export const SLOW_MS = 25_000

/** How long a payment takes, until it takes longer. A page that is loaded again forgets its payment, so it says not to. */
function HowLong({ trouble }: { trouble: boolean }) {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), trouble ? 0 : SLOW_MS)
    return () => clearTimeout(timer)
  }, [trouble])
  return (
    <p className="veil-small" aria-live="polite">
      {slow
        ? 'This takes longer than usual. Keep this page open and do not load it again: it goes on by itself.'
        : 'This takes about 15 seconds. Keep this page open.'}
    </p>
  )
}

function Steps({ at, usdc }: { at: TestPayStep | 'arriving'; usdc: boolean }) {
  const steps = (Object.keys(STEPS) as (keyof typeof STEPS)[]).filter((step) => usdc || step !== 'buying')
  const now = steps.indexOf(at)
  return (
    <ol className="veil-paylink__steps">
      {steps.map((step, i) => (
        <li key={step} data-state={i < now ? 'done' : i === now ? 'now' : undefined} aria-current={i === now ? 'step' : undefined}>
          <span aria-hidden="true">{i < now ? <Check size={16} strokeWidth={2.5} /> : i === now ? <span className="spinner" /> : i + 1}</span>
          {STEPS[step]}
          {i < now && <span className="sr-only">, done</span>}
        </li>
      ))}
    </ol>
  )
}

/** Why there is no button, where somebody would look for one. */
const noButton = ({ asset, network }: PayRequest): string | null =>
  network === 'mainnet'
    ? null
    : asset === 'EURC'
      ? 'A new test account cannot get test EURC by itself, so there is no button for it. Pay from a wallet that has some.'
      : asset === 'USDC'
        ? 'A new test account cannot buy this much test USDC just now. Pay from a wallet that has some, or come back later.'
        : 'This is more than a new test account has. Pay it from a wallet.'

interface View {
  /** Another name is another part, with a heading of its own. */
  name: string
  /** Said to a screen reader when it changes. */
  said: string
  part: ReactNode
}

export function PayState({ request, payments, test, sent }: {
  request: PayRequest
  payments: Payments
  test: TestPay
  /** A payment from the visitor's own Send that this page has not seen come in. Nothing else is offered until it has, or until it cannot any more. */
  sent: PaidDeposit | null
}) {
  const { cameIn, checked, trouble, late, forgotten, resting, look } = payments
  const { money: offer, missing, now, own } = test

  // The button that was pressed goes with its part. Whoever pressed it is taken
  // to the next one's heading, unless they have moved on by then.
  const block = useRef<HTMLDivElement>(null)
  const pressed = useRef(false)
  const press = (what: () => void) => () => {
    pressed.current = true
    what()
  }

  // The button itself is further down, below a phone's first screen.
  const withVeil = <p><a href={`#${VEIL}`} className="veil-link">Have a Veil wallet? Pay with it</a></p>
  const pay = offer === null ? (
    <>
      {noButton(request) && <p className="veil-small">{noButton(request)}</p>}
      {withVeil}
    </>
  ) : (
    <>
      <button type="button" className="veil-btn" onClick={press(test.pay)} disabled={!offer}>
        {now.is === 'failed' ? 'Try again' : cameIn.state === 'part' ? 'Pay the rest with test money' : 'Pay with test money'}
      </button>
      <p className="veil-hint">
        {offer
          ? `This page makes a new test account, and it pays ${money(offer.amount, offer.asset)}. You need no wallet, and it costs nothing.`
          : 'Asking the test network what a test account can pay…'}
      </p>
      {withVeil}
    </>
  )

  const small = (
    <>
      {now.is === 'ready' && now.stopped && <p className="veil-small">Another payment came in first, so the test account sent nothing.</p>}
      {cameIn.others.length > 0 && (
        <div className="veil-form__part">
          <p>This came in as well. It is not what was asked for, so it does not count here.</p>
          <CameInList deposits={cameIn.others} network={request.network} own={own} />
        </div>
      )}
      {trouble && checked && <p className="veil-small">The network does not answer just now, so a new payment may be missing here. The page keeps asking.</p>}
      {resting && (
        <div className="veil-form__part">
          <p>This page has stopped looking for payments, because it was open for a while.</p>
          <button type="button" className="veil-btn veil-btn--sm veil-btn--line" onClick={press(look)}>Look again</button>
        </div>
      )}
    </>
  )
  // The RPC that this page asks keeps payments for about a week. An ordinary account's are read from Horizon, which keeps them far longer.
  const old = request.kind !== 'account' && (forgotten || request.fromLedger === null) && (
    <p className="veil-small">This page can see payments of about the last 7 days. One made before that is not shown here.</p>
  )

  const view = viewOf(now)
  useEffect(() => {
    if (!pressed.current || (document.activeElement !== document.body && !block.current?.contains(document.activeElement))) return
    const heading = block.current?.querySelector('h2')
    if (!heading) return
    heading.tabIndex = -1
    heading.focus()
  }, [view.name])

  function viewOf(test: TestPayment): View {
    if (test.is === 'paying' || test.is === 'arriving') {
      const at = test.is === 'paying' ? test.step : 'arriving'
      const late = test.is === 'arriving' && test.late
      return {
        name: 'paying',
        said: late ? 'The payment went through.' : DOING[at],
        part: (
          <Stage is="check" title="Paying with test money" amount={figure(test.money.amount)} unit={test.money.asset}>
            <Steps at={at} usdc={test.money.asset === 'USDC'} />
            {test.is === 'arriving' && late ? (
              <>
                <p className="veil-text">The payment went through, and this page has not seen it come in yet. It keeps looking. You need not pay again.</p>
                <p><TxLink hash={test.hash} network={request.network} /></p>
              </>
            ) : (
              <HowLong trouble={trouble} />
            )}
          </Stage>
        ),
      }
    }
    if (test.is === 'unsure') {
      return {
        name: 'unsure',
        said: 'The payment may have gone through.',
        part: (
          <Stage is="wait" title="It may have gone through" amount={figure(test.money.amount)} unit={test.money.asset}>
            <p className="veil-text">
              The payment was sent, and the test network has not said what became of it. This page is finding out, which can take two minutes.
              Until then it does not pay again.
            </p>
            <p><TxLink hash={test.hash} network={request.network} /></p>
          </Stage>
        ),
      }
    }

    const { state, totals, deposits } = cameIn
    const open = request.amount === null
    if (sent && (open || (state !== 'paid' && state !== 'over'))) {
      return {
        name: sent.is === 'landed' ? 'went through' : 'in doubt',
        said: sent.is === 'landed' ? 'Your payment went through.' : 'Your payment is not confirmed yet.',
        part: (
          <Stage is="wait" title={sent.is === 'landed' ? 'Your payment went through' : 'Your payment is not confirmed yet'} amount={figure(sent.amount)} unit={sent.asset}>
            <p className="veil-text">
              You sent {money(sent.amount, sent.asset)} to this address a moment ago.{' '}
              {sent.is === 'landed'
                ? 'It went through, and this page has not seen it come in yet. It keeps looking. You need not pay again.'
                : 'The network has not said yet what became of it. This page is finding out, which can take two minutes. Until then, do not pay again.'}
            </p>
            <p><TxLink hash={sent.hash} network={request.network} /></p>
            <Asked request={request} />
          </Stage>
        ),
      }
    }
    // Where more can always come, a payment of this page that failed is still said.
    if ((state === 'paid' || state === 'over') && !(open && test.is === 'failed')) {
      const came = Object.entries(totals) as [MuxedDeposit['asset'], bigint][]
      // Done for whoever pays a set amount, and for the visitor whose own payment came in. Not for one who opens a link that others paid.
      const done = !open || deposits.some((deposit) => own.has(deposit.txHash))
      const more = state === 'over' && request.asset && request.amount !== null ? totals[request.asset]! - request.amount : 0n
      const [one] = came.length === 1 ? came : []
      return {
        name: 'paid',
        said: open ? `${moneyOf(totals)} came in so far.` : `Paid. ${moneyOf(totals)} came in.`,
        part: (
          <Stage is={done ? 'done' : 'check'} title={open ? 'Came in so far' : 'Paid'} amount={one && figure(one[1])} unit={one?.[0]} go={open && pay}>
            {more > 0n && <p className="veil-text">That is {money(more, request.asset!)} more than was asked for.</p>}
            {open && <p className="veil-text">{done && 'Your test payment came in. '}This address can be paid again.</p>}
            <CameInList deposits={deposits} network={request.network} own={own} summed dated={!open} />
            <Asked request={request} />
            {small}
            {open && old}
          </Stage>
        ),
      }
    }
    if (test.is === 'failed') {
      return {
        name: 'failed',
        said: test.why,
        part: (
          <Stage is="failed" title="The test payment failed" go={pay}>
            <p className="veil-text">{test.why}</p>
            {small}
          </Stage>
        ),
      }
    }
    if (state === 'part') {
      const rest = money(missing!, request.asset!)
      const came = totals[request.asset!]!
      return {
        name: 'part',
        said: `Part paid. ${rest} is still to come.`,
        part: (
          <Stage is="check" title="Part paid" amount={figure(came)} unit={request.asset!} go={checked && pay}>
            <p className="veil-text">{rest} of {money(request.amount!, request.asset!)} is still to come.</p>
            {!checked && <p className="veil-text">This page is still looking, so more may have come in.</p>}
            <CameInList deposits={deposits} network={request.network} own={own} summed />
            <Asked request={request} />
            {small}
            {old}
          </Stage>
        ),
      }
    }
    if (!checked) {
      // Before the first answer nobody knows whether it was paid, so nothing here offers to pay it. An
      // address for any amount can always be paid again, and test money costs nobody anything.
      const again = open && offer !== null
      return trouble
        ? {
            name: 'no answer',
            said: 'The network does not answer.',
            part: (
              <Stage is="wait" title="The network does not answer">
                <p className="veil-text">So this page cannot say whether it was paid. It keeps asking.</p>
                <Asked request={request} />
                {late && withVeil}
              </Stage>
            ),
          }
        : {
            name: 'looking',
            said: open ? 'Looking for what came in so far.' : 'Looking for the payment.',
            part: (
              <Stage is="wait" title={open ? 'Looking for what came in so far' : 'Looking for the payment'} go={again && pay}>
                {again && <p className="veil-text">This address can be paid again, so you need not wait.</p>}
                {late && <p className="veil-text">This page does not know yet whether it was paid.{request.kind !== 'account' && ' For a link that is some days old, looking can take a few minutes.'}</p>}
                <Asked request={request} />
                {late && withVeil}
              </Stage>
            ),
          }
    }
    return {
      name: 'waiting',
      said: 'Waiting for the payment.',
      part: (
        <Stage is="check" title="Waiting for the payment" go={pay}>
          <Asked request={request} />
          {small}
          {old}
        </Stage>
      ),
    }
  }

  return (
    <div ref={block}>
      <p role="status" className="sr-only">{view.said}</p>
      <div key={view.name}>{view.part}</div>
    </div>
  )
}
