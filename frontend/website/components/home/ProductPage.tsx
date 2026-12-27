'use client'

import type { ReactNode } from 'react'
import Link from 'next/link'
import { ArrowUpRight, Download } from 'lucide-react'
import '@/app/home.css'
import { getMessages } from '@/lib/i18n'
import { useRegionalCurrency } from '@/lib/regionalCurrency'
import { Close, Header } from '@/components/LandingPage'
import { AgentThread, AppPhone } from './AppPhone'
import { Defi } from './Defi'

/**
 * The frame every page other than the home page is built in.
 *
 * It holds the same rules as the home page (see `LandingPage.tsx`): the first
 * screen is one loud line that says what the thing is, the next thing on the
 * page is the thing itself (a real app screen, or a real request and its
 * answer), nothing fades in on scroll, and there are no labels above headings.
 *
 * Pages hand it plain data, so they stay server components and keep their own
 * metadata. The visuals are named rather than passed in for the same reason.
 */

const home = getMessages('en').home

export type Visual =
  | { kind: 'phone'; screen: 'home' | 'sent' }
  | { kind: 'thread' }
  /** A request and its answer. Lines starting `$` or `GET` are the request; lines starting `#` are notes. */
  | { kind: 'term'; text: string }
  | { kind: 'list'; items: string[] }

export type Action = { label: string; href: string; line?: boolean; download?: boolean }

export type Panel = {
  ground: 'gold' | 'sand' | 'teal' | 'lilac'
  title: string
  body: string
  visual?: Visual
  link?: { label: string; href: string }
}

export type ProductPageData = {
  /** The headline, one entry per line. */
  lines: string[]
  /** Set the smaller headline size, for lines longer than about twenty letters. */
  long?: boolean
  /** Which line ends with the balance card or the Stellar mark, if any. */
  glyph?: { line: number; kind: 'card' | 'coin' }
  lead: string
  actions: Action[]
  facts?: string[]
  panels: Panel[]
  steps?: { title: string; body?: string; items: { title: string; body: string }[] }
  points?: { title: string; items: { title: string; body: string }[] }
  close: { title: string; body: string }
}

function Glyph({ kind }: { kind: 'card' | 'coin' }) {
  if (kind === 'coin') return <img className="vh-obj vh-obj--coin" src="/tokens/xlm.png" alt="" width={120} height={120} />
  return (
    <span className="vh-obj vh-obj--card" aria-hidden="true">
      <svg viewBox="0 0 96 96">
        <rect x="22" y="26" width="52" height="12" rx="6" />
        <rect x="28" y="44" width="40" height="12" rx="6" opacity=".5" />
        <rect x="34" y="62" width="28" height="12" rx="6" opacity=".22" />
      </svg>
    </span>
  )
}

function Term({ text }: { text: string }) {
  return (
    <pre className="vh-term">
      {text.split('\n').map((line, i) => {
        const cls = /^(\$|GET|POST)/.test(line) ? 'is-req' : line.startsWith('#') ? 'is-note' : undefined
        return (
          <span key={i} className={cls}>
            {line + '\n'}
          </span>
        )
      })}
    </pre>
  )
}

function Show({ visual }: { visual: Visual }) {
  const amounts = useRegionalCurrency()
  if (visual.kind === 'phone') {
    return (
      <div className="vh-panel__phone">
        <AppPhone screen={visual.screen} amounts={amounts} label={visual.screen === 'home' ? home.hero.phoneHome : home.hero.phoneSend} />
      </div>
    )
  }
  if (visual.kind === 'thread') {
    return (
      <div className="vh-panel__ui">
        <div className="vh-chat">
          {/* Only the start of a page fits in a panel, so it starts with the payment. */}
          <AgentThread turns={home.agent.turns.slice(1)} placeholder={home.agent.placeholder} amounts={amounts} />
        </div>
      </div>
    )
  }
  if (visual.kind === 'term') {
    return (
      <div className="vh-panel__ui">
        <Term text={visual.text} />
      </div>
    )
  }
  return (
    <ul className="vh-panel__list">
      {visual.items.map((item) => (
        <li key={item}>{item}</li>
      ))}
    </ul>
  )
}

function ActionLink({ a }: { a: Action }) {
  const cls = a.line ? 'vh-btn vh-btn--line' : 'vh-btn'
  const inner = (
    <>
      {a.download ? <Download size={18} strokeWidth={2} aria-hidden="true" /> : null}
      {a.label}
    </>
  )
  return a.href.startsWith('/') ? (
    <Link href={a.href} className={cls}>
      {inner}
    </Link>
  ) : (
    <a href={a.href} className={cls}>
      {inner}
    </a>
  )
}

/** The header, the footer and the `.vh` scope, for a page that brings its own sections. */
export function SiteShell({ children, close }: { children: ReactNode; close?: { title: string; body: string } }) {
  return (
    <div lang="en" className="vh">
      <Header t={home} locale="en" home={false} />
      <main>{children}</main>
      <Close t={home} locale="en" close={close} />
    </div>
  )
}

/** One phone showing the app's home screen, for pages that place it themselves. */
export function HomePhone() {
  const amounts = useRegionalCurrency()
  return <AppPhone screen="home" amounts={amounts} label={home.hero.phoneHome} />
}

/** DeFi in a section of its own, for a page that brings its own sections. */
export function DefiSection() {
  return (
    <section className="vh-show vh-show--own vh-dark">
      <div className="vh-wrap vh-show__grid">
        <Defi t={home.defi} label={home.hero.phoneDefi} />
      </div>
    </section>
  )
}

export function Shout({ lines, long, glyph }: Pick<ProductPageData, 'lines' | 'long' | 'glyph'>) {
  return (
    <h1 className={long ? 'vh-shout vh-shout--long' : 'vh-shout'}>
      {lines.map((line, i) => (
        <span key={line}>
          {line}
          {glyph?.line === i ? (
            <>
              {' '}
              <Glyph kind={glyph.kind} />
            </>
          ) : null}
        </span>
      ))}
    </h1>
  )
}

export function Panels({ panels }: { panels: Panel[] }) {
  return (
    <section className="vh-show vh-dark">
      <div className="vh-wrap vh-show__grid">
        {panels.map((p) => (
          <article key={p.title} className={`vh-panel vh-${p.ground}${p.visual ? '' : ' vh-panel--text'}`}>
            <h2>{p.title}</h2>
            <p>{p.body}</p>
            {p.link ? (
              <Link href={p.link.href} className="vh-link">
                {p.link.label}
                <ArrowUpRight size={18} strokeWidth={2} aria-hidden="true" />
              </Link>
            ) : null}
            {p.visual ? <Show visual={p.visual} /> : null}
          </article>
        ))}
      </div>
    </section>
  )
}

export default function ProductPage({ data }: { data: ProductPageData }) {
  return (
    <SiteShell close={data.close}>
      <section className="vh-hero vh-dark">
        <div className="vh-wrap vh-hero__in vh-enter">
          <Shout lines={data.lines} long={data.long} glyph={data.glyph} />
          <p className="vh-lead">{data.lead}</p>
          <div className="vh-btns">
            {data.actions.map((a) => (
              <ActionLink key={a.label} a={a} />
            ))}
          </div>
          {data.facts ? (
            <ul className="vh-facts">
              {data.facts.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          ) : null}
        </div>
      </section>

      <Panels panels={data.panels} />

      {data.steps ? (
        <section className="vh-sec vh-light">
          <div className="vh-wrap">
            <div className="vh-head">
              <h2>{data.steps.title}</h2>
              {data.steps.body ? <p className="vh-lead">{data.steps.body}</p> : null}
            </div>
            <div className="vh-grid3">
              {data.steps.items.map((s, i) => (
                <article key={s.title} className="vh-card">
                  <span className="vh-step__n">{i + 1}</span>
                  <h3>{s.title}</h3>
                  <p>{s.body}</p>
                </article>
              ))}
            </div>
          </div>
        </section>
      ) : null}

      {data.points ? (
        <section className="vh-sec vh-dark">
          <div className="vh-wrap">
            <div className="vh-head">
              <h2>{data.points.title}</h2>
            </div>
            <div className="vh-grid3">
              {data.points.items.map((p) => (
                <article key={p.title} className="vh-card">
                  <h3>{p.title}</h3>
                  <p>{p.body}</p>
                </article>
              ))}
            </div>
          </div>
        </section>
      ) : null}
    </SiteShell>
  )
}
