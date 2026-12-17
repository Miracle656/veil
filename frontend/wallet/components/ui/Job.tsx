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

import { explorerTxUrl } from '@/lib/about'

export function Job({
  title,
  lead,
  step,
  side,
  children,
}: {
  /** A `Shout`, in two lines. */
  title: ReactNode
  lead?: ReactNode
  /** What the form's place holds now. When it changes, the keyboard goes to the new part. */
  step: string
  /** Plain words and lists for beside the form, or under it on a phone. */
  side?: ReactNode
  /** The form, or the `Stage` that has taken its place. */
  children: ReactNode
}) {
  const form = useRef<HTMLDivElement>(null)
  const shown = useRef(step)

  // The button that was pressed is gone, and with it the place the keyboard
  // and a screen reader were at. On a phone the page may be scrolled past it.
  useEffect(() => {
    if (shown.current === step) return
    shown.current = step
    const heading = form.current?.querySelector('h2')
    if (!heading) return
    heading.tabIndex = -1
    heading.focus()
  }, [step])

  return (
    <div className="veil-page">
      <div className="veil-job">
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
  title,
  amount,
  unit,
  children,
  go,
}: {
  is: keyof typeof GROUND
  title: string
  /** The one figure it is about, as it should be read: "12.5". */
  amount?: string
  unit?: string
  children?: ReactNode
  /** The buttons, the main one first. */
  go?: ReactNode
}) {
  return (
    <section className={`veil-form ${GROUND[is]}`} data-long={(amount && amount.length > 10) || undefined}>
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

/** Where anyone can see the transaction for themselves. */
export function TxLink({ hash, children = <>See it on Stellar&apos;s ledger</> }: { hash: string; children?: ReactNode }) {
  return (
    <a href={explorerTxUrl(hash)} target="_blank" rel="noopener noreferrer" className="veil-link">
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
