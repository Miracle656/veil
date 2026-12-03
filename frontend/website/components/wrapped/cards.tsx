'use client'

import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { Party, PersonaId, Wrapped } from '@/lib/wrapped/types'
import { shortAddress } from '@/lib/wrapped/strkey'
import {
  ERA_LABEL,
  MONTHS,
  MONTHS_SHORT,
  PART_LABEL,
  PERSONA,
  clock,
  dayAndMonth,
  dayFromKey,
  daysQuip,
  feesQuip,
  headlineStats,
  int,
  junkQuip,
  momentLine,
  moneyQuip,
  partyName,
  plural,
  transactionsQuip,
  units,
  usd,
} from '@/lib/wrapped/copy'
import { IDENTICON_GRID, identicon } from '@/lib/wrapped/identicon'
import { partOfDay } from '@/lib/wrapped/analyze'

export type Theme = 't-ink' | 't-gold' | 't-lilac' | 't-teal' | 't-navy' | 't-paper'

export interface Card {
  id: string
  theme: Theme
  /** Stay until tapped: the card asks for something, or is the last one. */
  hold?: boolean
  /** Seconds on screen before moving on. */
  seconds?: number
  hint?: string
  node: ReactNode
}

/** The stagger index for the rise-in animation. */
const at = (i: number, extra?: CSSProperties) => ({ ['--i' as string]: i, ...extra }) as CSSProperties
const vars = (v: Record<string, string | number>) => v as CSSProperties

export function Drape() {
  return (
    <i className="sw-drape" aria-hidden>
      <b />
      <b />
      <b />
    </i>
  )
}

const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

/** A number that counts up to its value when the card appears. */
function Count({ to, format = int, ms = 1500 }: { to: number; format?: (n: number) => string; ms?: number }) {
  const [value, setValue] = useState(reducedMotion() ? to : 0)
  useEffect(() => {
    if (reducedMotion()) return setValue(to)
    let frame = 0
    const start = performance.now() + 250
    const tick = (now: number) => {
      const k = Math.min(1, Math.max(0, (now - start) / ms))
      setValue(to * (1 - Math.pow(1 - k, 4)))
      if (k < 1) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [to, ms])
  return <>{format(value)}</>
}

// ── background shapes ──────────────────────────────────────────────────
function Orbits() {
  return (
    <div className="sw-decor" aria-hidden>
      <i className="sw-orbit" style={vars({ '--d': '150cqw', '--y': '-34cqh', '--t': '46s', '--o': 0.2 })} />
      <i className="sw-orbit" style={vars({ '--d': '104cqw', '--y': '-34cqh', '--t': '30s', '--o': 0.32, '--rx': '66deg' })} />
      <i className="sw-orbit" style={vars({ '--d': '170cqw', '--y': '40cqh', '--t': '60s', '--o': 0.14, '--rx': '70deg' })} />
      <i className="sw-spark" style={vars({ '--l': '10cqw', '--tp': '30cqh', '--s': '6cqw', '--c': 'var(--shape2)' })} />
      <i className="sw-spark" style={vars({ '--r': '12cqw', '--b': '24cqh', '--s': '8cqw', '--t': '4.4s' })} />
    </div>
  )
}

function Pills({ flip = false }: { flip?: boolean }) {
  const rot = flip ? '22deg' : '-22deg'
  return (
    <div className="sw-decor" aria-hidden>
      <i className="sw-pill" style={vars({ '--w': '86cqw', '--h': '15cqw', '--tp': '-3cqw', [flip ? '--l' : '--r']: '-26cqw', '--rot': rot, '--o': 0.2 })} />
      <i className="sw-pill" style={vars({ '--w': '64cqw', '--h': '15cqw', '--tp': '14cqw', [flip ? '--l' : '--r']: '-30cqw', '--rot': rot, '--o': 0.12, '--t': '17s' })} />
      <i className="sw-pill" style={vars({ '--w': '90cqw', '--h': '15cqw', '--b': '-2cqw', [flip ? '--r' : '--l']: '-30cqw', '--rot': rot, '--o': 0.2, '--c': 'var(--shape2)', '--t': '19s' })} />
      <i className="sw-pill" style={vars({ '--w': '60cqw', '--h': '15cqw', '--b': '15cqw', [flip ? '--r' : '--l']: '-34cqw', '--rot': rot, '--o': 0.12, '--c': 'var(--shape2)' })} />
    </div>
  )
}

function Sparks() {
  return (
    <div className="sw-decor" aria-hidden>
      <i className="sw-spark" style={vars({ '--l': '8cqw', '--tp': '17cqh', '--s': '13cqw' })} />
      <i className="sw-spark" style={vars({ '--r': '9cqw', '--tp': '24cqh', '--s': '6cqw', '--c': 'var(--shape2)', '--t': '2.8s' })} />
      <i className="sw-spark" style={vars({ '--r': '16cqw', '--b': '13cqh', '--s': '15cqw', '--c': 'var(--shape2)', '--t': '5s' })} />
      <i className="sw-spark" style={vars({ '--l': '14cqw', '--b': '20cqh', '--s': '5cqw', '--t': '3.2s' })} />
    </div>
  )
}

// ── cards ──────────────────────────────────────────────────────────────
function Intro({ w }: { w: Wrapped }) {
  return (
    <>
      <Orbits />
      <div className="sw-card left">
        <p className="sw-kicker sw-in" style={at(0)}>
          {w.sample ? 'A sample account' : shortAddress(w.address, 6, 6)}
        </p>
        <h2 className="sw-title big sw-in" style={at(1, { marginTop: '4cqw', fontSize: '25cqw', lineHeight: 0.86, color: 'var(--accent)' })}>
          Your
          <br />
          {w.year}
          <br />
          on Stellar
        </h2>
        <p className="sw-lead sw-in" style={at(3, { marginTop: '6cqw' })}>
          Every payment, every swap, every stranger who sent you spam. We read all of it.
        </p>
      </div>
    </>
  )
}

function First({ w }: { w: Wrapped }) {
  const m = w.first!
  return (
    <>
      <Pills />
      <div className="sw-card">
        <p className="sw-lead sw-in" style={at(0)}>
          Let’s go back to where your year began.
        </p>
        <div className="sw-ticket sw-pop" style={at(1)}>
          <div className="row">
            <span className="lab">First move of {w.year}</span>
            <span className="lab">No. 001</span>
          </div>
          <div className="date">{dayAndMonth(m.at)}</div>
          <div className="time">{clock(m.at)}</div>
          <div className="perf" />
          <p className="what">{momentLine(m)}</p>
        </div>
        <p className="sw-quip sw-in" style={at(4)}>
          {m.kind === 'created' ? 'Welcome to the network.' : 'And you were only getting started.'}
        </p>
      </div>
    </>
  )
}

function Numbers({ w }: { w: Wrapped }) {
  const n = w.totals.transactions
  const shown = n > 0 ? n : w.totals.operations
  return (
    <>
      <Sparks />
      <div className="sw-card">
        <p className="sw-lead sw-in" style={at(0)}>
          {n > 0 ? 'Then you got going. This year you made' : 'You did not send much. But things kept happening:'}
        </p>
        <div className={`sw-huge sw-in ${shown >= 100000 ? 'small' : shown >= 1000 ? 'mid' : ''}`} style={at(1)}>
          <Count to={shown} />
        </div>
        <p className="sw-unit sw-in" style={at(2)}>
          {n > 0 ? (n === 1 ? 'transaction' : 'transactions') : shown === 1 ? 'thing happened' : 'things happened'}
        </p>
        <p className="sw-quip sw-in" style={at(3)}>
          {transactionsQuip(n)}
        </p>
        {w.truncated && w.coveredFrom && (
          <p className="sw-note sw-in" style={at(4)}>
            This is a very busy account, so we read its latest 12,000 operations, back to <b>{dayAndMonth(w.coveredFrom)}</b>.
          </p>
        )}
      </div>
    </>
  )
}

function Days({ w }: { w: Wrapped }) {
  const { days, busiestDay, streak } = w.rhythm
  const cells = useMemo(() => {
    const out: { key: string; n: number }[] = []
    for (const d = new Date(w.year, 0, 1); d.getFullYear() === w.year; d.setDate(d.getDate() + 1)) {
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      out.push({ key, n: days[key] ?? 0 })
    }
    return out
  }, [days, w.year])
  return (
    <div className="sw-card">
      <p className="sw-lead sw-in" style={at(0)}>
        You showed up on
      </p>
      <div className="sw-huge mid sw-in" style={at(1, { margin: '1cqw 0 0' })}>
        <Count to={w.totals.activeDays} /> <span style={{ fontSize: '0.42em' }}>{w.totals.activeDays === 1 ? 'day' : 'days'}</span>
      </div>
      <div className="sw-in" style={at(2)}>
        <div className="sw-grid" aria-hidden>
          {cells.map((c) => (
            <i key={c.key} className={c.key === busiestDay?.date ? 'peak' : c.n >= 4 ? 'l3' : c.n >= 2 ? 'l2' : c.n === 1 ? 'l1' : ''} />
          ))}
        </div>
        <div className="sw-gridlab">
          <span>Jan 1</span>
          <span>Every day of {w.year}</span>
          <span>Dec 31</span>
        </div>
      </div>
      <div className="sw-facts sw-in" style={at(3)}>
        {busiestDay && (
          <div className="sw-fact">
            <span className="lab">Busiest day</span>
            <b>{dayFromKey(busiestDay.date)}</b>
            <small>{plural(busiestDay.count, 'transaction')}</small>
          </div>
        )}
        {streak && (
          <div className="sw-fact">
            <span className="lab">Longest streak</span>
            <b>{plural(streak.days, 'day')}</b>
            <small>{streak.days > 1 ? `${dayFromKey(streak.from)} to ${dayFromKey(streak.to)}` : 'in a row'}</small>
          </div>
        )}
      </div>
      <p className="sw-quip sw-in" style={at(4)}>
        {daysQuip(w.totals.activeDays)}
      </p>
    </div>
  )
}

function Money({ w }: { w: Wrapped }) {
  const { sentUsd, receivedUsd, sentCount, receivedCount, unpricedMoves } = w.money
  const total = sentUsd + receivedUsd
  return (
    <>
      <Pills flip />
      <div className="sw-card">
        <p className="sw-lead sw-in" style={at(0)}>
          Now the part you came for. Here is the bill.
        </p>
        <div className="sw-receipt sw-pop" style={at(1)}>
          <h4>Money moved</h4>
          <p className="sub">STELLAR · {w.year} · PAID IN FULL</p>
          <div className="rule" />
          <div className="line">
            <span>
              Sent <small>× {int(sentCount)}</small>
            </span>
            <span>{usd(sentUsd)}</span>
          </div>
          <div className="line">
            <span>
              Received <small>× {int(receivedCount)}</small>
            </span>
            <span>{usd(receivedUsd)}</span>
          </div>
          {w.biggest?.usd != null && (
            <div className="line">
              <span>
                Biggest one <small>{dayAndMonth(w.biggest.at)}</small>
              </span>
              <span>{usd(w.biggest.usd)}</span>
            </div>
          )}
          <div className="rule" />
          <div className="total">
            <span>IN + OUT</span>
            <b>
              <Count to={total} format={usd} />
            </b>
          </div>
          <div className="sw-barcode" />
        </div>
        <p className="sw-quip sw-in" style={at(3)}>
          {moneyQuip(total)}
        </p>
        <p className="sw-note sw-in" style={at(4)}>
          The total adds what came in to what went out, so money that passed through is counted both ways.
        </p>
        {unpricedMoves > 0 && (
          <p className="sw-note sw-in" style={at(4)}>
            {plural(unpricedMoves, 'more payment')} moved assets with no reliable dollar price, so we left them off the bill instead of guessing.
          </p>
        )}
      </div>
    </>
  )
}

function Assets({ w }: { w: Wrapped }) {
  const top = w.assets.filter((a) => a.moves > 0).slice(0, 5)
  const max = top[0]?.moves ?? 1
  return (
    <div className="sw-card left">
      <p className="sw-lead sw-in" style={at(0)}>
        You moved {plural(w.assets.filter((a) => a.moves > 0).length, 'asset')}. These did the heavy lifting.
      </p>
      <div className="sw-stack">
        {top.map((a, i) => (
          <div key={`${a.code}:${a.issuer}`} className="sw-slab" style={at(i, { ['--w' as string]: `${Math.round(46 + 54 * (a.moves / max))}%` })}>
            <strong>{a.code}</strong>
            <span>
              {plural(a.moves, 'move')}
              {a.domain ? (
                <>
                  <br />
                  {a.domain}
                </>
              ) : a.usd ? (
                <>
                  <br />
                  {usd(a.usd)}
                </>
              ) : null}
            </span>
          </div>
        ))}
      </div>
      <p className="sw-quip sw-in" style={at(6)}>
        {top[0].code === 'XLM' ? 'Lumens first. A classic.' : `${top[0].code} was your favourite. Lumens came second this year.`}
      </p>
    </div>
  )
}

function partyDetail(p: Party): string {
  if (p.memoRequired) return 'Asks for a memo, so likely an exchange'
  if (p.domain && !p.verified) return `Says it is ${p.domain} (unconfirmed)`
  if (p.domain && p.verified) return shortAddress(p.address)
  const [code, amount] = Object.entries(p.amounts).sort((a, b) => b[1] - a[1])[0] ?? []
  return code ? `${units(amount)} ${code}` : ''
}

function People({ w }: { w: Wrapped }) {
  const paying = w.people.paid.length > 0
  const list = (paying ? w.people.paid : w.people.paidBy).slice(0, 5)
  return (
    <div className="sw-card left top">
      <p className="sw-kicker sw-in" style={at(0)}>
        Your people
      </p>
      <h2 className="sw-title sw-in" style={at(1, { marginTop: '2cqw' })}>
        {paying ? 'Who you paid most' : 'Who paid you most'}
      </h2>
      <ol className="sw-rank">
        {list.map((p, i) => (
          <li key={p.address} className="sw-in" style={at(i + 2)}>
            <span className="n">{i + 1}</span>
            <span className="who">
              {partyName(p)}
              <small>{partyDetail(p)}</small>
            </span>
            <span className="amt">
              <b>× {int(p.count)}</b>
              {p.usd >= 0.01 ? usd(p.usd) : ''}
            </span>
          </li>
        ))}
      </ol>
      <p className="sw-quip sw-in" style={at(8)}>
        In all, {plural(w.people.unique, 'different account')} sent you money or got some from you.
      </p>
      {w.people.oneOffs >= 5 && (
        <p className="sw-note sw-in" style={at(9)}>
          You paid <b>{int(w.people.oneOffs)}</b> of them exactly once. Bills, airtime and exchange deposits use a fresh address each time, so those are probably a few services, not {int(w.people.oneOffs)} people.
        </p>
      )}
    </div>
  )
}

function Spotlight({ w }: { w: Wrapped }) {
  const paying = w.people.paid.length > 0
  const p = paying ? w.people.paid[0] : w.people.paidBy[0]
  return (
    <>
      <Sparks />
      <div className="sw-card">
        <p className="sw-lead sw-in" style={at(0)}>
          But one account stood out.
        </p>
        <div className="sw-huge sw-in" style={at(1)}>
          #1
        </div>
        <div className="sw-in" style={at(2)}>
          <span className="sw-badge">{partyName(p)}</span>
        </div>
        <p className="sw-quip sw-in" style={at(3)}>
          {paying ? 'You paid them' : 'They paid you'} <b>{plural(p.count, 'time')}</b>
          {p.usd >= 0.01 ? (
            <>
              , <b>{usd(p.usd)}</b> in all
            </>
          ) : null}
          . {p.count >= 12 ? 'That is a relationship.' : 'They must be doing something right.'}
        </p>
        {p.memoRequired && (
          <p className="sw-note sw-in" style={at(4)}>
            This account asks every sender for a memo. That is what exchanges do, so it is probably one.
          </p>
        )}
      </div>
    </>
  )
}

const STAMP_INK = ['#002e5d', '#b3261e', '#0f6b4f', '#5b3fa8', '#8a5a00']

function Services({ w }: { w: Wrapped }) {
  const list = w.services.slice(0, 8)
  const confirmed = list.filter((s) => s.verified).length
  return (
    <div className="sw-card">
      <p className="sw-kicker sw-in" style={at(0)}>
        Your passport
      </p>
      <h2 className="sw-title sw-in" style={at(1, { marginTop: '2cqw' })}>
        {plural(w.services.length, 'anchor and service', 'anchors and services')}
      </h2>
      <p className="sw-note sw-in" style={at(2, { marginTop: '2.4cqw' })}>
        The names behind the assets you held and the accounts you dealt with.
      </p>
      <div className="sw-stamps">
        {list.map((s, i) => (
          <div
            key={s.domain}
            className={`sw-stamp sw-pop ${i % 3 === 1 ? 'round' : ''} ${s.verified ? '' : 'open'}`}
            style={at(i + 2, { ['--sc' as string]: STAMP_INK[i % STAMP_INK.length], ['--tilt' as string]: `${[-5, 3, -2, 6, -4, 2, 5, -3][i]}deg` })}
          >
            <b>{s.name ?? s.domain.replace(/^www\./, '')}</b>
            <u>{s.domain}</u>
            <i>{s.verified ? 'Confirmed' : 'Unconfirmed'}</i>
          </div>
        ))}
      </div>
      <p className="sw-quip sw-in" style={at(11)}>
        {confirmed > 0 ? (
          <>
            We checked each one both ways. <b>{confirmed}</b> {confirmed === 1 ? 'is' : 'are'} confirmed by the service’s own website.
          </>
        ) : (
          'None of them could be confirmed from their own websites, so treat the names with care.'
        )}
      </p>
    </div>
  )
}

function Rhythm({ w }: { w: Wrapped }) {
  const { byHour, partOfDay: lead, partShare } = w.rhythm
  const max = Math.max(1, ...byHour)
  const label = PART_LABEL[lead]
  return (
    <div className="sw-card">
      <p className="sw-lead sw-in" style={at(0)}>
        Turns out you keep a schedule.
      </p>
      <svg className="sw-dial sw-in" style={at(1)} viewBox="0 0 300 300" role="img" aria-label={`Most active in the ${label.name.toLowerCase()}`}>
        {byHour.map((n, h) => {
          const a = (h / 24) * Math.PI * 2 - Math.PI / 2
          const r0 = 84
          const r1 = r0 + 6 + 44 * (n / max)
          const p = (r: number) => `${150 + Math.cos(a) * r} ${150 + Math.sin(a) * r}`
          const [x1, y1] = p(r0).split(' ')
          const [x2, y2] = p(n ? r1 : r0 + 3).split(' ')
          return <line key={h} className={n ? `beam ${partOfDay(h) === lead ? 'on' : ''}` : 'spoke'} x1={x1} y1={y1} x2={x2} y2={y2} />
        })}
        <text x="150" y="8" textAnchor="middle">
          12 AM
        </text>
        <text x="296" y="153" textAnchor="end">
          6 AM
        </text>
        <text x="150" y="298" textAnchor="middle">
          12 PM
        </text>
        <text x="4" y="153">
          6 PM
        </text>
        <text className="core2" x="150" y="134" textAnchor="middle">
          MOSTLY
        </text>
        <text className="core" x="150" y="166" textAnchor="middle">
          {label.name.toUpperCase()}
        </text>
        <text className="core2" x="150" y="184" textAnchor="middle">
          {Math.round(partShare * 100)}% OF YOUR YEAR
        </text>
      </svg>
      <p className="sw-quip sw-in" style={at(3)}>
        {label.line}
      </p>
    </div>
  )
}

function Eras({ w }: { w: Wrapped }) {
  const { eras } = w.rhythm
  const max = Math.max(1, ...eras.map((e) => e.count))
  const best = [...eras].sort((a, b) => b.count - a.count)[0]
  return (
    <div className="sw-card top" style={{ paddingTop: '19cqw' }}>
      <p className="sw-lead sw-in" style={at(0)}>
        Zooming out, your year had seasons.
      </p>
      <div className="sw-pad sw-in" style={at(1)}>
        <header>
          <b style={{ fontWeight: 400 }}>{w.year}</b>
          <span>
            <i />
            <i />
            <i />
          </span>
        </header>
        {eras.map((e, i) => (
          <div key={e.month} className={`m ${e.count ? '' : 'quiet'}`} style={at(i, { ['--w' as string]: `${Math.round((100 * e.count) / max)}%` })}>
            <i className="bar" />
            <span className="mo">{MONTHS_SHORT[e.month]}</span>
            <span className="era">{e.lead ? ERA_LABEL[e.lead] : e.count ? 'Odds and ends' : 'Radio silence'}</span>
            <span className="ct">{e.count ? int(e.count) : '·'}</span>
          </div>
        ))}
      </div>
      {best.count > 0 && (
        <p className="sw-quip sw-in" style={at(4, { marginTop: '5cqw' })}>
          <b>{MONTHS[best.month]}</b> was your month.
        </p>
      )}
    </div>
  )
}

function Trading({ w }: { w: Wrapped }) {
  const { swaps, fills, pairs } = w.trading
  const n = swaps || fills
  return (
    <>
      <Pills />
      <div className="sw-card">
        <p className="sw-lead sw-in" style={at(0)}>
          You did not just hold. You traded.
        </p>
        <div className={`sw-huge sw-in ${n >= 1000 ? 'mid' : ''}`} style={at(1)}>
          <Count to={n} />
        </div>
        <p className="sw-unit sw-in" style={at(2)}>
          {swaps ? 'swaps and offers' : 'trades filled'}
        </p>
        {pairs.length > 0 && (
          <div className="sw-tape sw-in" style={at(3)}>
            {pairs.map((p) => (
              <span key={p.pair}>
                {p.pair}
                <b>{int(p.count)}</b>
              </span>
            ))}
          </div>
        )}
        <p className="sw-quip sw-in" style={at(4)}>
          {pairs[0] ? (
            <>
              <b>{pairs[0].pair}</b> was your pair. {fills > swaps ? `The market filled you ${int(fills)} times.` : 'You know what you like.'}
            </>
          ) : (
            'The order book knows your name.'
          )}
        </p>
      </div>
    </>
  )
}

function Contracts({ w }: { w: Wrapped }) {
  const { calls, distinct, top } = w.contracts
  return (
    <div className="sw-card">
      <p className="sw-lead sw-in" style={at(0)}>
        You also talked to code.
      </p>
      <div className={`sw-huge sw-in ${calls >= 1000 ? 'mid' : ''}`} style={at(1)}>
        <Count to={calls} />
      </div>
      <p className="sw-unit sw-in" style={at(2)}>
        smart contract {calls === 1 ? 'call' : 'calls'}
      </p>
      <div className="sw-term sw-in" style={at(3)}>
        <header>
          <i />
          <i />
          <i />
        </header>
        <pre>
          <span className="d">$</span> wrapped contracts --year {w.year}
          {'\n'}
          <span className="g">{distinct}</span> {distinct === 1 ? 'contract' : 'contracts'} called
          {top.slice(0, 3).map((c) => (
            <span key={c.address}>
              {'\n'}
              <span className="d">→</span> {shortAddress(c.address, 5, 5)} <span className="g">× {int(c.count)}</span>
            </span>
          ))}
          {'\n'}
          <span className="d">$</span> <i className="cur" />
        </pre>
      </div>
      <p className="sw-quip sw-in" style={at(5)}>
        {calls >= 50 ? 'Soroban has a regular.' : 'Welcome to the smart contract side of Stellar.'}
      </p>
    </div>
  )
}

function Junk({ w }: { w: Wrapped }) {
  const { count, senders } = w.junk
  return (
    <div className="sw-card">
      <p className="sw-lead sw-in" style={at(0)}>
        Not everyone who found you was a friend.
      </p>
      <div className={`sw-huge sw-in ${count >= 1000 ? 'mid' : ''}`} style={at(1)}>
        <Count to={count} />
      </div>
      <p className="sw-unit sw-in" style={at(2)}>
        junk {count === 1 ? 'payment' : 'payments'}
      </p>
      <div>
        <span className="sw-rubber sw-pop" style={at(4)}>
          Return to sender
        </span>
      </div>
      <p className="sw-quip sw-in" style={at(5)}>
        Tiny payments carrying adverts, from {plural(senders, 'stranger')}. {junkQuip(count)}
      </p>
      <p className="sw-note sw-in" style={at(6)}>
        None of it is counted anywhere else in your Wrapped.
      </p>
    </div>
  )
}

function Fees({ w }: { w: Wrapped }) {
  const { usd: feeUsd, xlm, paid, covered } = w.fees
  const options = useMemo(() => {
    const decoys = [Math.max(feeUsd * 25, 2.5), Math.max(feeUsd * 400, 40)]
    const all = [feeUsd, ...decoys]
    // The right answer moves around, but the same account always sees the same order.
    const shift = [...w.address].reduce((n, ch) => n + ch.charCodeAt(0), 0) % 3
    return all.map((_, i) => all[(i + shift) % 3])
  }, [feeUsd, w.address])
  const [picked, setPicked] = useState<number | null>(null)

  if (paid === 0) {
    return (
      <div className="sw-card">
        <p className="sw-lead sw-in" style={at(0)}>
          And what did all of that cost you in fees?
        </p>
        <div className="sw-huge sw-in" style={at(1)}>
          $0
        </div>
        <p className="sw-quip sw-in" style={at(2)}>
          {covered > 0 ? `Someone else paid the network fee on all ${int(covered)} of your transactions.` : 'You sent nothing, so you paid nothing.'}
        </p>
      </div>
    )
  }
  return (
    <div className="sw-card">
      <p className="sw-kicker sw-in" style={at(0)}>
        Quick guess
      </p>
      <h2 className="sw-title sw-in" style={at(1, { marginTop: '2cqw' })}>
        What did a whole year of fees cost you?
      </h2>
      <div className="sw-choices">
        {options.map((o, i) => (
          <button
            key={i}
            type="button"
            className={`sw-choice sw-in ${picked === null ? '' : o === feeUsd ? 'right' : 'wrong'}`}
            style={at(i + 2)}
            disabled={picked !== null}
            onClick={() => setPicked(i)}
          >
            {o === feeUsd ? usd(o) : `$${o >= 10 ? Math.round(o) : o.toFixed(2)}`}
          </button>
        ))}
      </div>
      {picked !== null && (
        <>
          <p className="sw-quip sw-in" style={at(0)}>
            {options[picked] === feeUsd ? 'Correct. ' : 'Not even close. '}
            <b>{usd(feeUsd)}</b> for {plural(paid, 'transaction')}. {feesQuip(feeUsd, paid)}
          </p>
          <p className="sw-note sw-in" style={at(1)}>
            That is {units(xlm)} XLM.{covered > 0 ? ` Someone else paid the fee on ${int(covered)} more.` : ''}
          </p>
        </>
      )}
    </div>
  )
}

function Glyph({ id }: { id: PersonaId }) {
  const gold = '#fdda24'
  const teal = '#00a7b5'
  const lilac = '#b7ace8'
  const common = { fill: 'none', strokeWidth: 7, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const }
  const body: Record<PersonaId, ReactNode> = {
    holder: (
      <>
        <circle cx="100" cy="100" r="62" stroke={lilac} {...common} opacity=".5" />
        <circle cx="100" cy="100" r="40" stroke={teal} {...common} opacity=".8" />
        <circle cx="100" cy="100" r="16" fill={gold} />
      </>
    ),
    builder: (
      <>
        <path d="M70 46 L30 100 L70 154" stroke={gold} {...common} />
        <path d="M130 46 L170 100 L130 154" stroke={gold} {...common} />
        <path d="M112 40 L88 160" stroke={teal} {...common} />
      </>
    ),
    trader: (
      <>
        <path d="M30 150 L72 104 L104 128 L170 52" stroke={gold} {...common} />
        <path d="M134 52 H170 V88" stroke={gold} {...common} />
        <path d="M30 60 V150 H170" stroke={lilac} {...common} opacity=".5" />
      </>
    ),
    'night-owl': (
      <>
        <path d="M128 36 A66 66 0 1 0 164 132 A52 52 0 0 1 128 36 Z" fill={gold} />
        <path d="M52 40 l5 13 13 5 -13 5 -5 13 -5 -13 -13 -5 13 -5 z" fill={lilac} />
        <path d="M160 60 l3 8 8 3 -8 3 -3 8 -3 -8 -8 -3 8 -3 z" fill={teal} />
      </>
    ),
    explorer: (
      <>
        <circle cx="100" cy="100" r="66" stroke={lilac} {...common} opacity=".55" />
        <path d="M100 44 L116 100 L100 156 L84 100 Z" fill={gold} />
        <path d="M44 100 L100 88 L156 100 L100 112 Z" fill={teal} opacity=".9" />
      </>
    ),
    giver: (
      <>
        <circle cx="70" cy="100" r="34" stroke={teal} {...common} />
        <path d="M70 100 H176" stroke={gold} {...common} />
        <path d="M146 70 L176 100 L146 130" stroke={gold} {...common} />
      </>
    ),
    collector: (
      <>
        <path d="M50 44 V104 A50 50 0 0 0 150 104 V44" stroke={gold} {...common} strokeWidth={22} strokeLinecap="butt" />
        <path d="M39 44 H61 M139 44 H161" stroke={teal} strokeWidth={22} />
        <path d="M100 150 l4 10 10 4 -10 4 -4 10 -4 -10 -10 -4 10 -4 z" fill={lilac} />
      </>
    ),
    regular: (
      <>
        <path d="M26 100 H60 L78 62 L104 140 L124 86 L136 100 H174" stroke={gold} {...common} />
        <path d="M26 150 H174" stroke={lilac} {...common} opacity=".5" />
      </>
    ),
  }
  return (
    <svg viewBox="0 0 200 200" aria-hidden>
      {body[id]}
    </svg>
  )
}

function PersonaCard({ w }: { w: Wrapped }) {
  const p = PERSONA[w.persona.id]
  const foil = useRef<HTMLDivElement>(null)
  // The card leans toward the pointer, the way you would tilt a foil card to catch the light.
  useEffect(() => {
    if (reducedMotion()) return
    const move = (e: PointerEvent) => {
      const el = foil.current
      if (!el) return
      const x = e.clientX / window.innerWidth - 0.5
      const y = e.clientY / window.innerHeight - 0.5
      el.style.setProperty('--ry', `${(x * 28).toFixed(1)}deg`)
      el.style.setProperty('--rx2', `${(-y * 20).toFixed(1)}deg`)
    }
    window.addEventListener('pointermove', move)
    return () => window.removeEventListener('pointermove', move)
  }, [])
  const stats = headlineStats(w).slice(0, 4)
  return (
    <div className="sw-card">
      <p className="sw-lead sw-in" style={at(0)}>
        Put it all together, and you are
      </p>
      <div className="sw-foilwrap sw-pop" style={at(1)}>
        <div className="sw-foil" ref={foil}>
          <div className="face">
            <div className="tag">
              <span>Stellar Wrapped {w.year}</span>
              <span>{p.trait}</span>
            </div>
            <div className="glyph">
              <Glyph id={w.persona.id} />
            </div>
            <div className="name">{p.name}</div>
            <p className="line">{p.line}</p>
            <div className="stats">
              {stats.map((s) => (
                <div key={s.label}>
                  {s.label}
                  <b>{s.value}</b>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
      <p className="sw-note sw-in" style={at(4)}>
        Why: {w.persona.why}.
      </p>
    </div>
  )
}

/** The account's pixel picture, the same one Lobstr and StellarExpert draw for it. */
function Identicon({ address }: { address: string }) {
  const { color, cells } = identicon(address)
  return (
    <svg className="sw-ident" viewBox={`0 0 ${IDENTICON_GRID} ${IDENTICON_GRID}`} shapeRendering="crispEdges" role="img" aria-label="This account's picture">
      {cells.map((c) => (
        <rect key={`${c.x}-${c.y}`} x={c.x} y={c.y} width={1} height={1} fill={color} />
      ))}
    </svg>
  )
}

export interface SummaryActions {
  onSaveImage: () => void
  onCopyLink: () => void
  onRestart: () => void
  onPostX: () => void
  /** One line under the buttons: what just happened, or what to do next. */
  note: string
  postHref: string
  busy: boolean
  copied: boolean
  tryHref: string
}

function Summary({ w, actions }: { w: Wrapped; actions: SummaryActions }) {
  const p = PERSONA[w.persona.id]
  return (
    <div className="sw-card" style={{ paddingTop: '17cqw', paddingBottom: '6cqw' }}>
      <div className="sw-pass sw-pop" style={at(0)}>
        <header>
          <b>STELLAR WRAPPED</b>
          <span>{w.year}</span>
        </header>
        <div className="who">
          <div>
            <small>{w.sample ? 'Sample account' : shortAddress(w.address, 5, 5)}</small>
            <b>{p.name}</b>
          </div>
          {!w.sample && <Identicon address={w.address} />}
        </div>
        <div className="cells">
          {headlineStats(w).map((s) => (
            <div key={s.label}>
              <small>{s.label}</small>
              <b>{s.value}</b>
            </div>
          ))}
        </div>
        <footer>
          <span>BY VEIL</span>
          <i className="sw-barcode" />
          <span>USEVEILAPP.XYZ/WRAPPED</span>
        </footer>
      </div>
      <div className="sw-actions sw-in" style={at(2)}>
        <button type="button" className="sw-btn" onClick={actions.onSaveImage} disabled={actions.busy}>
          {actions.busy ? 'Making it…' : 'Save the picture'}
        </button>
        {/* A link to X cannot carry a picture, so this is a button: it hands the
            picture over where the device allows, and says what to do where it does not. */}
        <button type="button" className="sw-btn" onClick={actions.onPostX}>
          Post on X
        </button>
        {!w.sample && (
          <button type="button" className="sw-btn ghost" onClick={actions.onCopyLink}>
            {actions.copied ? 'Link copied' : 'Copy my link'}
          </button>
        )}
        <button type="button" className={`sw-btn ghost ${w.sample ? 'wide' : ''}`} onClick={actions.onRestart}>
          {w.sample ? 'Now try your own' : 'Try another address'}
        </button>
        <a className="sw-btn ghost wide" href={actions.tryHref} target="_blank" rel="noopener noreferrer">
          Next year, do it without a seed phrase. Get Veil →
        </a>
      </div>
      {actions.note && (
        <p className="sw-note" role="status" style={{ textAlign: 'center' }}>
          {actions.note}
        </p>
      )}
    </div>
  )
}

/** The story for one account: only the cards its year has something to say on. */
export function buildCards(w: Wrapped, actions: SummaryActions): Card[] {
  const cards: Card[] = [{ id: 'intro', theme: 't-ink', seconds: 5, hint: 'Tap to begin', node: <Intro w={w} /> }]
  if (w.first) cards.push({ id: 'first', theme: 't-gold', node: <First w={w} /> })
  cards.push({ id: 'numbers', theme: 't-ink', node: <Numbers w={w} /> })
  if (w.totals.activeDays > 0) cards.push({ id: 'days', theme: 't-navy', seconds: 9, node: <Days w={w} /> })
  if (w.money.sentCount + w.money.receivedCount > 0 && w.money.sentUsd + w.money.receivedUsd > 0)
    cards.push({ id: 'money', theme: 't-paper', seconds: 9, node: <Money w={w} /> })
  if (w.assets.some((a) => a.moves > 0)) cards.push({ id: 'assets', theme: 't-lilac', node: <Assets w={w} /> })
  const lead = w.people.paid[0] ?? w.people.paidBy[0]
  if (lead) cards.push({ id: 'people', theme: 't-teal', seconds: 9, node: <People w={w} /> })
  if (lead && lead.count >= 3) cards.push({ id: 'spotlight', theme: 't-gold', node: <Spotlight w={w} /> })
  if (w.services.length) cards.push({ id: 'services', theme: 't-paper', seconds: 10, node: <Services w={w} /> })
  if (w.totals.activeDays > 0) {
    cards.push({ id: 'rhythm', theme: 't-navy', node: <Rhythm w={w} /> })
    cards.push({ id: 'eras', theme: 't-teal', seconds: 9, node: <Eras w={w} /> })
  }
  if (w.trading.swaps + w.trading.fills > 0) cards.push({ id: 'trading', theme: 't-lilac', node: <Trading w={w} /> })
  if (w.contracts.calls > 0) cards.push({ id: 'contracts', theme: 't-ink', node: <Contracts w={w} /> })
  if (w.junk.count > 0) cards.push({ id: 'junk', theme: 't-paper', node: <Junk w={w} /> })
  cards.push({ id: 'fees', theme: 't-ink', hold: w.fees.paid > 0, hint: w.fees.paid > 0 ? 'Pick one, then tap to go on' : undefined, node: <Fees w={w} /> })
  cards.push({ id: 'persona', theme: 't-navy', seconds: 10, node: <PersonaCard w={w} /> })
  cards.push({ id: 'summary', theme: 't-gold', hold: true, node: <Summary w={w} actions={actions} /> })
  return cards
}
