'use client'

/**
 * A screen with something to do on it: what it is for, the form, and anything
 * worth having beside them.
 *
 * The form's place then holds one thing after another, each a `Stage`: a check
 * before signing, the wait, and what came of it. Its colour says which: sand
 * while it is being decided, teal when it is done, coral when it failed.
 */
import { useEffect, useRef, type ReactNode } from 'react'
import { ArrowUpRight } from 'lucide-react'

import { NetworkSwitcher } from '@/components/NetworkSwitcher'
import { explorerTxUrl } from '@/lib/about'
import type { VeilNetworkName } from '@/lib/network'

/**
 * The button that was pressed goes with the step it was on, and with it the
 * place the keyboard and a screen reader were at. This takes them to the
 * heading of the part that came in its place. Not on the first step.
 */
export function useStepFocus<T extends HTMLElement>(step: string) {
  const part = useRef<T>(null)
  const shown = useRef(step)
  useEffect(() => {
    if (shown.current === step) return
    shown.current = step
    const heading = part.current?.querySelector('h2')
    if (!heading) return
    heading.tabIndex = -1
    heading.focus()
  }, [step])
  return part
}

export function Job({
  title,
  lead,
  step,
  side,
  first = 'form',
  children,
}: {
  /** A `Shout`, in two lines. */
  title: ReactNode
  lead?: ReactNode
  /** What the form's place holds now. When it changes, the keyboard goes to the new part. */
  step: string
  /** Plain words and lists for beside the form, or under it on a phone. */
  side?: ReactNode
  /** Which of the two a phone shows first. `side` for a list that can be added to. */
  first?: 'form' | 'side'
  /** The form, or the `Stage` that has taken its place. */
  children: ReactNode
}) {
  const form = useStepFocus<HTMLDivElement>(step)

  return (
    <div className="veil-page">
      <div className="veil-job" data-first={first}>
        <header data-area="words">
          {title}
          {lead && <p className="veil-lead">{lead}</p>}
        </header>
        {/* Keyed, so that each step has a heading of its own to be read out. */}
        <div key={step} ref={form} data-area="form">
          {children}
        </div>
        {side && <div data-area="side">{side}</div>}
      </div>
    </div>
  )
}

const GROUND = { check: 'on-sand', wait: 'on-sand', done: 'on-teal', failed: 'on-coral' } as const

export function Stage({
  is,
  ground,
  title,
  amount,
  unit,
  children,
  go,
}: {
  is: keyof typeof GROUND
  /** The form's own colour, where it is not sand. A check and a wait keep it. */
  ground?: 'teal' | 'lilac' | 'gold' | 'paper'
  title: string
  /** The one figure it is about, as it should be read: "12.5". */
  amount?: string
  unit?: string
  children?: ReactNode
  /** The buttons, the main one first. */
  go?: ReactNode
}) {
  return (
    <section className={`veil-form ${ground && GROUND[is] === 'on-sand' ? `on-${ground}` : GROUND[is]}`} data-long={(amount && amount.length > 10) || undefined}>
      <h2 className="veil-h2">{title}</h2>
      {amount && (
        <p className="veil-form__said">
          {amount} {unit && <span>{unit}</span>}
        </p>
      )}
      {children}
      {is === 'wait' && <span className="spinner" aria-hidden="true" />}
      {go && <div className="veil-form__go">{go}</div>}
    </section>
  )
}

/** What stands in a form's place on the test network, where the thing itself needs real money. */
export function MainnetOnly({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Stage is="check" title={title} go={<NetworkSwitcher />}>
      <p className="veil-text">{children}</p>
    </Stage>
  )
}

/** Where anyone can see the transaction for themselves. */
export function TxLink({ hash, network, children = <>See it on Stellar&apos;s ledger</> }: {
  hash: string
  /** The network it was sent on, when the wallet may be on another now. */
  network?: VeilNetworkName
  children?: ReactNode
}) {
  return (
    <a href={explorerTxUrl(hash, network)} target="_blank" rel="noopener noreferrer" className="veil-link">
      {children} <ArrowUpRight size={18} aria-hidden="true" />
    </a>
  )
}

/** A whole address in groups of four, to be compared with another. It copies without the gaps. */
export function WholeAddress({ value }: { value: string }) {
  return (
    <span className="veil-address">
      {(value.match(/.{1,4}/g) ?? []).map((four, i) => (
        <span key={i}>{four}</span>
      ))}
    </span>
  )
}
