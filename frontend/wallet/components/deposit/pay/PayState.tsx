'use client'

/** The block of colour on a pay page: how the payment stands, and the button that pays it with test money. */
import { useEffect, useRef, type ReactNode } from 'react'
import { Check } from 'lucide-react'

import { Stage, TxLink } from '@/components/ui/Job'
import type { PayRequest } from '@/lib/depositAddresses'
import type { MuxedDeposit } from '@/lib/muxedDeposits'
import type { TestPayStep } from '@/lib/payWithTestMoney'
import { timeLabel } from '@/lib/timeLabel'

import type { Payments } from './usePayments'
import type { TestPay, TestPayment } from './useTestPayment'
import { ends, figure, NETWORK_WORDS, sum } from './words'

/** Payments listed one by one. Anybody can send crumbs, so there can be many. */
const MOST_LISTED = 5

/** What is asked for, in the page's first figures. */
function Asked({ request: { asset, amount, network, address, note, noteDropped } }: { request: PayRequest }) {
  return (
    <>
      <dl className="veil-rows">
        <div>
          <dt>Asked for</dt>
          <dd>{asset ? (amount === null ? `Any amount of ${asset}` : sum(amount, asset)) : 'Any amount'}</dd>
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
          <dd className="veil-mono">{ends(address)}</dd>
        </div>
      </dl>
      {noteDropped && <p className="veil-small">The note in this link is not shown. It is too long, or has characters that hide.</p>}
    </>
  )
}

function Listed({ deposits, request: { network }, own, summed }: {
  deposits: MuxedDeposit[]
  request: PayRequest
  own: ReadonlySet<string>
  /** Their sum stands above, so one alone need not say it again. */
  summed?: boolean
}) {
  const newest = [...deposits].reverse().slice(0, MOST_LISTED)
  return (
    <ul className="veil-paylink__came">
      {newest.map(({ eventId, amount, asset, from, at, txHash }) => (
        <li key={eventId}>
          {!(summed && deposits.length === 1) && <strong>{sum(amount, asset)}</strong>}
          <span>
            {own.has(txHash) ? 'From the test account this page made' : <>From <span className="veil-mono">{ends(from)}</span></>}, {timeLabel(Date.parse(at))}
          </span>
          <TxLink hash={txHash} network={network} />
        </li>
      ))}
      {deposits.length > newest.length && <li>And {deposits.length - newest.length} more before these.</li>}
    </ul>
  )
}

const STEPS: Record<TestPayStep | 'arriving', string> = {
  account: 'Make a test account',
  buying: 'Buy test USDC with its test XLM',
  paying: 'Send the payment',
  arriving: 'See it come in',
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

export function PayState({ request, payments, test }: { request: PayRequest; payments: Payments; test: TestPay }) {
  const { cameIn, checked, trouble, forgotten, resting, look } = payments
  const { money, missing, now } = test
  /** The transactions this page sent itself, to say so where they are listed. */
  const own = useRef(new Set<string>())
  if ('hash' in now) own.current.add(now.hash)

  // The button that was pressed goes with its part. Whoever pressed it is taken
  // to the next one's heading, unless they have moved on by then.
  const block = useRef<HTMLDivElement>(null)
  const pressed = useRef(false)
  const press = (what: () => void) => () => {
    pressed.current = true
    what()
  }

  const pay = money === null ? (
    noButton(request) && <p className="veil-small">{noButton(request)}</p>
  ) : (
    <>
      <button type="button" className="veil-btn" onClick={press(test.pay)} disabled={!money}>
        {now.is === 'failed' ? 'Try again' : cameIn.state === 'part' ? 'Pay the rest with test money' : 'Pay with test money'}
      </button>
      <p className="veil-hint">
        {money
          ? `This page makes a new test account, and it pays ${sum(money.amount, money.asset)}. You need no wallet, and it costs nothing.`
          : 'Asking the test network what a test account can pay…'}
      </p>
    </>
  )

  const small = (
    <>
      {now.is === 'ready' && now.stopped && <p className="veil-small">Another payment came in first, so the test account sent nothing.</p>}
      {cameIn.others.length > 0 && (
        <div className="veil-form__part">
          <p>This came in as well. It is not what was asked for, so it does not count here.</p>
          <Listed deposits={cameIn.others} request={request} own={own.current} />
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
  // The network keeps payments for a week. After that nobody can read which address they were for.
  const old = (forgotten || request.fromLedger === null) && (
    <p className="veil-small">The network shows payments of about the last 7 days. One made before that is not seen here.</p>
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
        said: late ? 'The payment went through.' : STEPS[at],
        part: (
          <Stage is="check" title="Paying with test money" amount={figure(test.money.amount)} unit={test.money.asset}>
            <Steps at={at} usdc={test.money.asset === 'USDC'} />
            {test.is === 'arriving' && late ? (
              <>
                <p className="veil-text">The payment went through, and this page has not seen it come in yet. It keeps looking. You need not pay again.</p>
                <p><TxLink hash={test.hash} network={request.network} /></p>
              </>
            ) : (
              <p className="veil-small">This takes about ten seconds. Keep this page open.</p>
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
    if (state === 'paid' || state === 'over') {
      const came = Object.entries(totals) as [MuxedDeposit['asset'], bigint][]
      const more = state === 'over' && request.asset && request.amount !== null ? totals[request.asset]! - request.amount : 0n
      const [one] = came.length === 1 ? came : []
      return {
        name: 'paid',
        said: `Paid. ${came.map(([asset, amount]) => sum(amount, asset)).join(' and ')} came in.`,
        part: (
          <Stage is="done" title="Paid" amount={one && figure(one[1])} unit={one?.[0]}>
            {more > 0n && <p className="veil-text">That is {sum(more, request.asset!)} more than was asked for.</p>}
            <Listed deposits={deposits} request={request} own={own.current} summed />
            <Asked request={request} />
            {small}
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
      const rest = sum(missing!, request.asset!)
      const came = totals[request.asset!]!
      return {
        name: 'part',
        said: `Paid in part. ${rest} is still missing.`,
        part: (
          <Stage is="check" title="Paid in part" amount={figure(came)} unit={request.asset!} go={pay}>
            <p className="veil-text">{rest} of {sum(request.amount, request.asset!)} is still missing.</p>
            <Listed deposits={deposits} request={request} own={own.current} summed />
            <Asked request={request} />
            {small}
            {old}
          </Stage>
        ),
      }
    }
    if (!checked) {
      // Before the first answer nobody knows whether it was paid, so nothing here offers to pay it.
      return trouble
        ? {
            name: 'no answer',
            said: 'The network does not answer.',
            part: (
              <Stage is="wait" title="The network does not answer">
                <p className="veil-text">So this page cannot say whether it was paid. It keeps asking.</p>
                <Asked request={request} />
              </Stage>
            ),
          }
        : {
            name: 'looking',
            said: 'Looking for the payment.',
            part: (
              <Stage is="wait" title="Looking for the payment">
                <Asked request={request} />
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
