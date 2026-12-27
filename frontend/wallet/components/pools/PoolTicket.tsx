'use client'

/**
 * The pools screen's one block of colour (app/pools): put two tokens into the
 * chosen pool, or take them out. Nothing is typed in for the person, and what
 * stops them is said here before the passkey. lib/pools/send.ts asks again.
 *
 * While the network has not answered for the last transaction the block holds
 * only that, so nothing is there to send a second time.
 */
import { useState } from 'react'
import Link from 'next/link'
import { ArrowUpRight } from 'lucide-react'

import { Row, explorer } from '@/components/defi/screen'
import { formatFiat, type CurrencyCode } from '@/lib/currency'
import { getNetworkName } from '@/lib/network'
import type { PoolAccount } from '@/lib/pools/account'
import {
  exactly,
  mostIn,
  pairFor,
  partOf,
  putInOutcome,
  showAmount,
  showPrice,
  showShare,
  takeOutOutcome,
  type Pair,
} from '@/lib/pools/amounts'
import { closedToDeposits, has, putInProblem, SHARE_LINE_LOCKS, takeOutProblem, toPutIn, xlmForPutIn, xlmForTakeOut } from '@/lib/pools/checks'
import { awayFromMarket, pairName, poolPrice, unverifiedIn, usdOf, type Pool, type Prices } from '@/lib/pools/list'
import type { SentPoolTx } from '@/lib/pools/unconfirmed'
import { formatUnits, parseUnits } from '@/lib/yield/units'

import { PoolCoins } from './PoolCoins'

export type PoolAction = 'put' | 'out'

const ACTIONS = [
  { id: 'put', label: 'Put in' },
  { id: 'out', label: 'Take out' },
] as const

const PARTS = [25n, 50n, 75n, 100n]

type Currency = { code: CurrencyCode; rate: number }

const worth = (pool: Pool, { a, b }: Pair, prices: Prices, { code, rate }: Currency): string => {
  const [usdA, usdB] = [usdOf(pool.a.token, a, prices), usdOf(pool.b.token, b, prices)]
  return usdA === null || usdB === null ? 'not known' : formatFiat(usdA + usdB, code, rate)
}

function PutIn({ pool, prices, account, bid, busy, currency, onPut }: Shared & { onPut: (pool: Pool, most: Pair) => void }) {
  const [typed, setTyped] = useState<{ side: 'a' | 'b'; text: string }>({ side: 'a', text: '' })
  const closed = closedToDeposits(pool, prices, getNetworkName())
  if (closed) {
    const [a, b] = [prices[pool.a.token.key], prices[pool.b.token.key]]
    return (
      <>
        <p className="veil-pool-ticket__closed" role="status">
          {closed}
        </p>
        {unverifiedIn(pool).length === 0 && awayFromMarket(pool, prices) !== null && a && b && (
          <dl className="veil-rows">
            <Row label={`1 ${pool.a.token.name} in this pool`}>
              {showPrice(poolPrice(pool))} {pool.b.token.name}
            </Row>
            <Row label="On the market">
              {showPrice(a / b)} {pool.b.token.name}
            </Row>
          </dl>
        )}
      </>
    )
  }

  const units = parseUnits(typed.text)
  const have = account ? toPutIn(pool, account, bid) : undefined
  const pair = units === null ? null : pairFor(pool, typed.side, units, have)
  const most = have ? mostIn(pool, have) : null
  const problem =
    typed.text.trim() === '' ? null : !pair ? 'Enter an amount, with up to 7 decimals.' : account ? putInProblem(pool, pair, account, bid) : null
  const needs = account ? xlmForPutIn(pool, account, bid) : null
  const outcome = pair && !problem ? putInOutcome(pool, pair) : null
  const held = account?.shares[pool.id] ?? 0n
  const part = outcome && outcome.shares > 0n ? Number(held + outcome.shares) / Number(pool.totalShares + outcome.shares) : null

  const field = (side: 'a' | 'b') => {
    const { token } = pool[side]
    const text = typed.side === side ? typed.text : pair ? formatUnits(pair[side]) : ''
    return (
      <div key={side} data-long={text.length > 6 ? '' : undefined}>
        <div className="veil-form__line">
          <label htmlFor={`pool-${side}`}>{token.name}</label>
          <span>{account ? `You have ${showAmount(has(account, token))}${token.issuer === null ? ' free' : ''}` : ' '}</span>
        </div>
        <div className="veil-form__amount">
          <input
            id={`pool-${side}`}
            inputMode="decimal"
            autoComplete="off"
            placeholder="0"
            value={text}
            onChange={(e) => setTyped({ side, text: e.target.value })}
            className="veil-amount"
          />
        </div>
      </div>
    )
  }

  /** A part of the most that can go in, set by the token there is less of. */
  const choose = (percent: bigint) => {
    if (!most || !have) return
    const side = most.a === have.a ? 'a' : 'b'
    setTyped({ side, text: formatUnits((most[side] * percent) / 100n) })
  }

  return (
    <>
      <div>
        <div className="veil-pool-ticket__pair">
          {field('a')}
          {field('b')}
        </div>
        <div className="veil-form__picks">
          {PARTS.map((percent) => (
            <button
              key={String(percent)}
              type="button"
              disabled={!most}
              onClick={() => choose(percent)}
              aria-label={percent === 100n ? 'The most you can put in' : `${percent}% of the most you can put in`}
              className="veil-chip"
            >
              {percent === 100n ? 'Max' : `${percent}%`}
            </button>
          ))}
        </div>
      </div>
      <dl className="veil-rows">
        <Row label="Worth">{pair ? worth(pool, pair, prices, currency) : '—'}</Row>
        <Row label={held > 0n ? 'Your share of the pool, after' : 'Your share of the pool'}>{part === null ? '—' : showShare(part)}</Row>
        <Row label="Network fee">{needs ? `up to ${formatUnits(needs.fee)} XLM` : '—'}</Row>
        {needs !== null && needs.locks > 0n && <Row label="Locked by the network">{formatUnits(needs.locks)} XLM</Row>}
      </dl>
      <How pool={pool} />
      <div className="veil-form__go">
        {problem && (
          <p className="veil-error" role="alert">
            {problem}
          </p>
        )}
        {needs !== null && needs.locks > 0n && (
          <p className="veil-hint">
            The first time in a pool locks {formatUnits(needs.locks)} XLM. It stays yours, and{' '}
            {needs.locks > SHARE_LINE_LOCKS ? `${formatUnits(SHARE_LINE_LOCKS)} XLM of it` : 'it'} comes back when you take everything out.
          </p>
        )}
        <button type="button" onClick={() => pair && onPut(pool, pair)} disabled={busy !== null || !account || !pair || problem !== null} className="btn-gold">
          {busy === 'put' ? 'Putting it in…' : pair && !problem ? `Put in ${exactly(pool, pair)}` : 'Put in'}
        </button>
      </div>
    </>
  )
}

function TakeOut({ pool, prices, account, bid, busy, currency, onOut }: Shared & { onOut: (pool: Pool, shares: bigint | 'all') => void }) {
  const [typed, setTyped] = useState('')
  /** Null while the account is not known, which is never shown as nothing. */
  const held = account ? (account.shares[pool.id] ?? 0n) : null
  if (held === 0n) return <p className="veil-pool-ticket__closed">You have nothing in this pool.</p>
  const shares = held === null ? null : partOf(held, typed)
  const out = shares === null ? null : takeOutOutcome(pool, shares)
  const shown = out ?? (held === null ? null : takeOutOutcome(pool, held))
  const cost = account ? xlmForTakeOut(shares ?? account.shares[pool.id], account, pool.id, bid) : null
  const problem =
    typed.trim() === '' || !account ? null : !out || shares === null ? 'Enter a part from 0 to 100%.' : takeOutProblem(shares, out, account, pool.id, bid)
  return (
    <>
      <div>
        <div className="veil-form__line">
          <label htmlFor="pool-part">How much of it</label>
        </div>
        <div className="veil-form__amount">
          <input
            id="pool-part"
            inputMode="decimal"
            autoComplete="off"
            placeholder="0"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            className="veil-amount"
          />
          <span>%</span>
        </div>
        <div className="veil-form__picks">
          {PARTS.map((percent) => (
            <button key={String(percent)} type="button" disabled={held === null} onClick={() => setTyped(String(percent))} className="veil-chip">
              {percent === 100n ? 'All' : `${percent}%`}
            </button>
          ))}
        </div>
      </div>
      <dl className="veil-rows">
        <Row label={out || !shown ? 'You get' : 'All of it, now'}>
          {shown ? `${showAmount(shown.a)} ${pool.a.token.name} and ${showAmount(shown.b)} ${pool.b.token.name}` : '—'}
        </Row>
        {unverifiedIn(pool).length === 0 && <Row label="Worth">{shown ? worth(pool, shown, prices, currency) : '—'}</Row>}
        <Row label="Network fee">{cost ? `up to ${formatUnits(cost.fee)} XLM` : '—'}</Row>
      </dl>
      <p className="veil-pool-ticket__know">
        You get at least 99.5% of these amounts. If the price moves more than that first, nothing is taken out.{cost?.lock ? ` ${cost.lock}` : ''}
      </p>
      <div className="veil-form__go">
        {problem && (
          <p className="veil-error" role="alert">
            {problem}
          </p>
        )}
        <button
          type="button"
          onClick={() => shares !== null && onOut(pool, shares === held ? 'all' : shares)}
          disabled={busy !== null || !account || shares === null || problem !== null}
          className="btn-gold"
        >
          {busy === 'out' ? 'Taking it out…' : shares !== null && shares === held ? 'Take out all of it' : shares !== null ? `Take out ${typed.trim()}%` : 'Take out'}
        </button>
      </div>
    </>
  )
}

/** What a pool pays and what it can cost, said once: by the button, or before a pool is chosen. */
function How({ pool }: { pool: Pool | null }) {
  return (
    <div className="veil-pool-ticket__know" data-tour="pools-know">
      <p>
        Each time somebody swaps through {pool ? 'this pool' : 'a pool'} they pay {((pool?.feeBp ?? 30) / 100).toFixed(2)}%, and you earn a share of
        it. It stays in the pool and comes out with your money.
      </p>
      <p>If one price moves against the other, you can get back less than if you had kept both.</p>
    </div>
  )
}

interface Shared {
  pool: Pool
  prices: Prices
  /** What the spending account has; undefined while that is not known. */
  account: PoolAccount | undefined
  /** The most one operation costs, in stroops. */
  bid: bigint
  busy: string | null
  currency: Currency
}

export function PoolTicket({
  pool,
  unread,
  action,
  onAction,
  sent,
  checking,
  unanswered,
  onCheck,
  onPut,
  onOut,
  noAccount,
  accountFailed,
  ...rest
}: Omit<Shared, 'pool'> & {
  /** The pool chosen, or null when none is. */
  pool: Pool | null
  /** One is chosen, but the last read of it failed. */
  unread: boolean
  action: PoolAction
  onAction: (action: PoolAction) => void
  /** A transaction the network has not answered for. */
  sent: SentPoolTx | null
  checking: boolean
  /** It was asked about, and the network did not say. */
  unanswered: boolean
  onCheck: () => void
  onPut: (pool: Pool, most: Pair) => void
  onOut: (pool: Pool, shares: bigint | 'all') => void
  /** This device has no spending account. */
  noAccount: boolean
  /** It has one, and it could not be read. */
  accountFailed: boolean
}) {
  if (sent) {
    return (
      <section aria-labelledby="pool-sent" data-area="ticket" className="veil-form on-teal veil-pool-ticket">
        <h2 id="pool-sent" className="veil-h2">
          Not confirmed yet
        </h2>
        <p role="status">
          {sent.what === 'put-in'
            ? `Your money was sent to the ${sent.pool} pool, and the network has not answered yet. It may be in the pool already.`
            : `Veil asked the ${sent.pool} pool for your money, and the network has not answered yet. It may be back already.`}
        </p>
        <p>
          {unanswered
            ? 'The network could not say just now. Veil keeps asking.'
            : 'Veil keeps asking, and shows what came of it here. That takes about two minutes at most, and nothing else can be sent until then.'}
        </p>
        <a href={explorer('tx', sent.hash)} target="_blank" rel="noreferrer" className="veil-link justify-self-start">
          See the transaction <ArrowUpRight size={18} aria-hidden="true" />
        </a>
        <button type="button" onClick={onCheck} disabled={checking} className="btn-ghost">
          {checking ? 'Asking…' : 'Ask now'}
        </button>
      </section>
    )
  }

  if (!pool) {
    return (
      <section aria-labelledby="pool-none" data-area="ticket" data-tour="pools-none" className="veil-form on-teal veil-pool-ticket">
        <h2 id="pool-none" className="veil-h2">
          {unread ? 'This pool could not be read' : 'Choose a pool'}
        </h2>
        {unread ? <p>Nothing can be put in or taken out until it answers. Read the pools again in a moment.</p> : <How pool={null} />}
      </section>
    )
  }

  return (
    <section tabIndex={-1} aria-label={`Put in or take out, ${pairName(pool)}`} data-area="ticket" className="veil-form on-teal veil-pool-ticket">
      <header>
        <h2 className="veil-h2">{pairName(pool)}</h2>
        <PoolCoins pool={pool} size={34} />
      </header>
      <div role="radiogroup" aria-label="What to do" data-tour="pools-action" className="veil-seg">
        {ACTIONS.map(({ id, label }) => (
          <button key={id} type="button" role="radio" aria-checked={id === action} onClick={() => onAction(id)}>
            {label}
          </button>
        ))}
      </div>
      {action === 'put' ? (
        <PutIn key={pool.id} pool={pool} onPut={onPut} {...rest} />
      ) : (
        <TakeOut key={pool.id} pool={pool} onOut={onOut} {...rest} />
      )}
      {noAccount && (
        <p className="veil-small">
          This device has no spending account yet. Go to{' '}
          <Link href="/dashboard" className="veil-inline">
            Home
          </Link>{' '}
          and tap “Set up fee-payer”.
        </p>
      )}
      <p className="veil-hint">
        <a href={explorer('liquidity-pool', pool.id)} target="_blank" rel="noreferrer" className="veil-inline">
          See this pool and who makes its tokens
        </a>
      </p>
      {accountFailed && <p className="veil-small">Your spending account could not be read just now, so nothing can be sent.</p>}
    </section>
  )
}
