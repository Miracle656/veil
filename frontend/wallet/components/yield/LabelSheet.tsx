'use client'

/**
 * "How we know", for one label on a place of the yield screen (app/yield):
 * what the label means, every read it rests on with what that read returned
 * and when, the step from those answers to the label, and the published
 * sources. Each read is a command anyone can run again.
 */
import { useEffect, useId, useState } from 'react'
import { ArrowUpRight } from 'lucide-react'

import { Sheet } from '@/components/ui/Sheet'
import type { LabelRead, PlaceLabel } from '@/lib/yield/labels'

import { utcTime } from './ui'

/** A label as the sheet shows it. Spectra's has no place in lib/yield/labels.ts, so it needs no id. */
export type SheetLabel = Omit<PlaceLabel, 'id'>

/** The label open in the sheet, and the place it is on. */
export interface ShownLabel {
  place: string
  label: SheetLabel
}

/** One read: what was run, what it returned, and when. `n` of `count` tells its Copy button from the others. */
function ReadDone({ read, n, count }: { read: LabelRead; n: number; count: number }) {
  const [copied, setCopied] = useState(false)
  const [canCopy, setCanCopy] = useState(false)
  const url = /^https:\/\//.test(read.command)
  const what = `${url ? 'address' : 'command'}${count > 1 ? ` ${n} of ${count}` : ''}`

  // Known only in the browser, after the first paint.
  useEffect(() => setCanCopy(typeof navigator !== 'undefined' && navigator.clipboard !== undefined), [])

  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 2_000)
    return () => clearTimeout(timer)
  }, [copied])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(read.command)
      setCopied(true)
    } catch {
      // The browser refused: the command is on the screen to select by hand.
    }
  }

  return (
    <li>
      <div className="veil-know__line">
        <span>{url ? 'Opened' : 'Ran'}</span>
        {canCopy && (
          <>
            <button type="button" onClick={copy} aria-label={`${copied ? 'Copied' : 'Copy'} ${what}`} className="veil-chip">
              {copied ? 'Copied' : 'Copy'}
            </button>
            {/* Said to screen readers when it is copied, as the button's word changes for those who see it. */}
            <span role="status" className="sr-only">
              {copied ? `Copied the ${what}.` : ''}
            </span>
          </>
        )}
      </div>
      <pre className="veil-mono veil-know__code">
        {url ? (
          <a href={read.command} target="_blank" rel="noreferrer" className="veil-inline">
            {read.command}
          </a>
        ) : (
          read.command
        )}
      </pre>
      <div className="veil-know__line">
        <span>Returned</span>
        <span>{utcTime(read.at)}</span>
      </div>
      <pre className="veil-mono veil-know__code">{read.returned}</pre>
    </li>
  )
}

export function LabelSheet({ shown, onClose }: { shown: ShownLabel; onClose: () => void }) {
  const { place, label } = shown
  const how = useId()
  return (
    <Sheet title={label.title} lead={place} ground="paper" onClose={onClose}>
      <p className="veil-text">{label.text}</p>

      <section aria-labelledby={how} className="veil-know">
        <h3 id={how} className="veil-h3">
          How we know
        </h3>
        {label.reads.length > 0 ? (
          <ol className="veil-know__reads">
            {label.reads.map((read, i) => (
              <ReadDone key={`${i}:${read.command}`} read={read} n={i + 1} count={label.reads.length} />
            ))}
          </ol>
        ) : (
          <p className="veil-small">Nothing was read for it.</p>
        )}
        {label.working && <p className="veil-small">{label.working}</p>}
      </section>

      {label.links.length > 0 && (
        <ul className="veil-know__links" aria-label="Published sources">
          {label.links.map((link) => (
            <li key={link.url}>
              <a href={link.url} target="_blank" rel="noreferrer" className="veil-link">
                {link.title} <ArrowUpRight size={18} aria-hidden="true" />
              </a>
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  )
}
