'use client'

/**
 * "Show me around": the button that starts the tour of the place it is in, and
 * what starts it by itself. When that is, is in lib/defiTourState.ts. The tour
 * itself (./Tour.tsx) is loaded only once it is wanted, so a page that never
 * shows one is no heavier.
 */
import { useCallback, useEffect, useRef, useState, type ComponentType } from 'react'

import { TOUR_PLACES, openedPlainly, somethingInProgress, startsByItself, tourEnded, tourShown, type TourPlace } from '@/lib/defiTourState'
import { WALLET_MODE_SETTLED_EVENT, getWalletMode, lastSwitchedTo } from '@/lib/walletMode'

import type { TourOutcome, TourProps } from './Tour'

/** How long a page must have stood ready before a tour starts by itself on it, and how long it is waited for. */
export const START_TIMING = { settle: 400, look: 100, giveUp: 20_000 } as const
/** Asked for, it waits less long for what the page is still reading. */
const ASKED_MS = 1_500

const reading = () => document.querySelector('[data-tour-wait]') !== null

const SAID: Record<TourOutcome, { text: string; seen?: boolean }> = {
  finished: { text: 'Tour finished. You are back on the page.' },
  skipped: { text: 'Tour skipped. Show me around starts it again.' },
  stopped: { text: 'Tour stopped. Show me around starts it again.' },
  nothing: { text: 'There is nothing to show here just now.', seen: true },
}

export function ShowAround({ place, className = '' }: { place: TourPlace; className?: string }) {
  /** The tour on show, and which run of it: one asked for while the last still fades is a new one. */
  const [shown, setShown] = useState<{ Tour: ComponentType<TourProps>; run: number } | null>(null)
  const [said, setSaid] = useState<{ text: string; seen?: boolean } | null>(null)
  const running = useRef(false)
  const here = useRef(true)

  const start = useCallback(
    async (asked: boolean) => {
      if (running.current) return
      if (somethingInProgress(asked)) {
        if (asked) setSaid({ text: 'Finish what you are doing here first, then tap this again.', seen: true })
        return
      }
      running.current = true
      setSaid(null)
      try {
        const loaded = await import('./Tour')
        for (let waited = 0; asked && reading() && waited < ASKED_MS; waited += START_TIMING.look) {
          await new Promise((done) => setTimeout(done, START_TIMING.look))
        }
        // It took a moment, and something may have begun in it.
        if (!here.current || somethingInProgress(asked)) {
          running.current = false
          return
        }
        tourShown(place)
        setShown((last) => ({ Tour: loaded.Tour, run: (last?.run ?? 0) + 1 }))
      } catch {
        running.current = false
        if (asked) setSaid({ text: 'The tour could not be loaded. Check your connection and try again.', seen: true })
      }
    },
    [place],
  )

  useEffect(() => {
    here.current = true
    let timer = 0
    const stop = () => {
      window.clearInterval(timer)
      window.removeEventListener('pointerdown', stop, true)
      window.removeEventListener('keydown', stop, true)
    }
    /** Starts it once the page has settled, unless the person has already begun something on it. */
    const wait = () => {
      stop()
      const wanted = () => startsByItself(place, lastSwitchedTo() === 'defi') && (place !== 'home' || getWalletMode() === 'defi')
      if (!wanted() || !openedPlainly()) return
      window.addEventListener('pointerdown', stop, true)
      window.addEventListener('keydown', stop, true)
      let waited = 0
      let ready = 0
      timer = window.setInterval(() => {
        waited += START_TIMING.look
        ready = somethingInProgress() || reading() ? 0 : ready + START_TIMING.look
        if (ready < START_TIMING.settle && waited < START_TIMING.giveUp) return
        stop()
        if (ready >= START_TIMING.settle && wanted() && openedPlainly()) void start(false)
      }, START_TIMING.look)
    }
    wait()
    if (place === 'home') window.addEventListener(WALLET_MODE_SETTLED_EVENT, wait)
    return () => {
      here.current = false
      stop()
      window.removeEventListener(WALLET_MODE_SETTLED_EVENT, wait)
    }
  }, [place, start])

  const onEnd = useCallback(
    (how: TourOutcome) => {
      running.current = false
      if (how === 'finished' || how === 'skipped') tourEnded(place, how)
      setSaid(SAID[how])
    },
    [place],
  )
  const onGone = useCallback(() => setShown(null), [])

  return (
    <div className={`veil-around ${className}`}>
      <button
        type="button"
        className="veil-chip"
        data-tour={place === 'home' ? 'defi-around' : undefined}
        data-tour-start=""
        aria-label={`Show me around ${TOUR_PLACES[place]}`}
        onClick={() => void start(true)}
      >
        Show me around
      </button>
      <span aria-live="polite" className={said?.seen ? 'veil-around__said' : 'sr-only'}>
        {said?.text}
      </span>
      {shown && <shown.Tour key={shown.run} place={place} onEnd={onEnd} onGone={onGone} />}
    </div>
  )
}
