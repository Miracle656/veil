'use client'

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import type { Wrapped } from '@/lib/wrapped/types'
import { WRAPPED_YEAR } from '@/lib/wrapped/types'
import { addressKind } from '@/lib/wrapped/strkey'
import { AccountNotFound, loadWrapped, type Progress } from '@/lib/wrapped/horizon'
import { isEmptyYear } from '@/lib/wrapped/analyze'
import { SAMPLE } from '@/lib/wrapped/sample'
import { int } from '@/lib/wrapped/copy'
import { Drape } from './cards'
import { Story } from './Story'

type Phase = { at: 'start' } | { at: 'loading'; address: string } | { at: 'story'; wrapped: Wrapped }

const WAITING = [
  'Reading your year off the ledger…',
  'Throwing out the spam…',
  'Counting who you paid…',
  'Checking who the anchors really are…',
  'Working out what kind of person does this…',
]

const STAGE: Record<Progress['stage'], string> = {
  history: 'operations read',
  trades: 'operations read · adding trades',
  prices: 'operations read · pricing them',
  names: 'operations read · checking names',
}

function Decor() {
  const v = (o: Record<string, string | number>) => o as React.CSSProperties
  return (
    <div className="sw-decor" aria-hidden>
      <i className="sw-orbit" style={v({ '--d': '160cqw', '--y': '-6cqh', '--x': '30cqw', '--t': '50s', '--o': 0.16 })} />
      <i className="sw-orbit" style={v({ '--d': '110cqw', '--y': '-6cqh', '--x': '30cqw', '--t': '34s', '--o': 0.26, '--rx': '66deg' })} />
      <i className="sw-spark" style={v({ '--r': '9cqw', '--tp': '15cqh', '--s': '9cqw' })} />
      <i className="sw-spark" style={v({ '--r': '26cqw', '--tp': '23cqh', '--s': '4.5cqw', '--c': 'var(--shape2)', '--t': '2.9s' })} />
    </div>
  )
}

/**
 * The text after the # of a link, decoded. It never throws.
 *
 * `decodeURIComponent` throws when the text has a % that is not part of a
 * valid code, as in `/wrapped#GABC%`. Nothing caught that, so the whole page
 * broke. Text that cannot be decoded is used as it is.
 */
function textAfterHash(hash: string): string {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash
  try {
    return decodeURIComponent(raw).trim()
  } catch {
    return raw.trim()
  }
}

export function WrappedApp() {
  const [phase, setPhase] = useState<Phase>({ at: 'start' })
  const [value, setValue] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [progress, setProgress] = useState<Progress>({ stage: 'history', count: 0 })
  const [line, setLine] = useState(0)
  const abort = useRef<AbortController | null>(null)

  const run = useCallback(async (raw: string) => {
    const address = raw.trim().toUpperCase()
    const kind = addressKind(address)
    if (kind === 'contract') return setError('That is a contract address (it starts with C). Stellar Wrapped reads G… accounts for now. If you use Veil, enter your spending account instead.')
    if (kind === 'muxed') return setError('That is a muxed address (it starts with M). Enter the G… account behind it.')
    if (kind !== 'account') return setError('That does not look like a Stellar address. It should start with G and be 56 characters long.')

    setError(null)
    setProgress({ stage: 'history', count: 0 })
    setPhase({ at: 'loading', address })
    abort.current?.abort()
    const controller = (abort.current = new AbortController())
    try {
      const wrapped = await loadWrapped(address, setProgress, controller.signal)
      if (controller.signal.aborted) return
      if (isEmptyYear(wrapped)) {
        setPhase({ at: 'start' })
        return setError(`Nothing happened on that account in ${WRAPPED_YEAR}. Try another one, or see the example.`)
      }
      setPhase({ at: 'story', wrapped })
    } catch (err) {
      if ((err as Error).name === 'AbortError') return
      setPhase({ at: 'start' })
      setError(
        err instanceof AccountNotFound
          ? 'The network has no account at that address. It may never have been funded, or it was merged away.'
          : 'The Stellar history service did not answer. Check your connection and try again in a moment.',
      )
    }
  }, [])

  // A shared link carries the address after the #, where no server ever sees it.
  useEffect(() => {
    const fromLink = textAfterHash(window.location.hash)
    // No text after the #: the start screen, as it is. With text, the field
    // shows it and `run` decides: a valid address starts at once, and a wrong
    // or cut-off one gets the message for it, so the visitor sees that the
    // link was wrong and not just an empty field.
    if (fromLink) {
      const isAccount = addressKind(fromLink.toUpperCase()) === 'account'
      setValue(isAccount ? fromLink.toUpperCase() : fromLink)
      void run(fromLink)
    }
    return () => abort.current?.abort()
  }, [run])

  useEffect(() => {
    if (phase.at !== 'loading') return
    setLine(0)
    const t = setInterval(() => setLine((n) => (n + 1) % WAITING.length), 2600)
    return () => clearInterval(t)
  }, [phase.at])

  const reset = useCallback(() => {
    abort.current?.abort()
    if (window.location.hash) history.replaceState(null, '', window.location.pathname)
    setPhase({ at: 'start' })
  }, [])

  const submit = (e: FormEvent) => {
    e.preventDefault()
    void run(value)
  }

  return (
    <main className="sw-root">
      {phase.at === 'story' ? (
        <Story wrapped={phase.wrapped} onClose={reset} />
      ) : phase.at === 'loading' ? (
        <div className="sw-sheet t-ink">
          <Decor />
          <div className="sw-card sw-loading">
            <div className="count">{int(progress.count)}</div>
            <p className="what">{STAGE[progress.stage]}</p>
            <p className="say">
              <span key={line}>{WAITING[line]}</span>
            </p>
            <p style={{ marginTop: '8cqw', pointerEvents: 'auto' }}>
              <button type="button" className="sw-link" onClick={reset}>
                Cancel
              </button>
            </p>
          </div>
          <div className="sw-grain" aria-hidden />
        </div>
      ) : (
        <div className="sw-sheet t-ink">
          <Decor />
          <div className="sw-card sw-start">
            <div className="mark sw-in">
              <a href="/" aria-label="Veil home">
                <Drape />
                Veil
              </a>
              <span>{WRAPPED_YEAR}</span>
            </div>
            <div>
              <h1 className="sw-in" style={{ ['--i' as string]: 1 }}>
                <span>Stellar</span>
                <span>Wrapped</span>
              </h1>
              <p className="by sw-in" style={{ ['--i' as string]: 2 }}>
                Your year on Stellar, told back to you.
              </p>
              <p className="pitch sw-in" style={{ ['--i' as string]: 3 }}>
                Paste any Stellar address. Get your {WRAPPED_YEAR}: what you moved, who you paid, which anchors you used, and what kind of person does all that.
              </p>
            </div>
            <form className="sw-form sw-in" style={{ ['--i' as string]: 4 }} onSubmit={submit}>
              <input
                className="sw-input"
                value={value}
                onChange={(e) => {
                  setValue(e.target.value)
                  setError(null)
                }}
                placeholder="G… your Stellar address"
                aria-label="Stellar address"
                autoComplete="off"
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
                inputMode="text"
              />
              {error && (
                <p className="sw-err" role="alert">
                  {error}
                </p>
              )}
              <button type="submit" className="sw-go" disabled={!value.trim()}>
                Unwrap my year
              </button>
              <button type="button" className="sw-link" onClick={() => setPhase({ at: 'story', wrapped: SAMPLE })}>
                No address to hand? See an example
              </button>
              <p className="sw-fine">
                <b>Private by design.</b> Your address goes straight from your browser to the public Stellar network. Veil never sees it and stores nothing. An independent project by Veil, not made by the
                Stellar Development Foundation.
              </p>
            </form>
          </div>
          <div className="sw-grain" aria-hidden />
        </div>
      )}
    </main>
  )
}
