'use client'

/**
 * The DeFi tour while it runs: the page dimmed, an opening around the thing
 * being explained, and a card that says what it is (lib/defiTour.ts). From one
 * stop to the next the new card is drawn over the old one from its side, so
 * there are always words to read.
 *
 * It is a real <dialog> opened with showModal, so the page under it is inert and
 * nothing on it can lie on top. It only looks at the page: it never presses
 * anything for the person, and types nothing.
 *
 * What is lit is looked up again on every frame, so the opening stays on it when
 * the window changes, or when something on the page comes late or goes. The
 * sums are in ./place.ts. ShowAround.tsx decides when it opens, and loads this
 * file only then.
 */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type SyntheticEvent } from 'react'
import Link from 'next/link'
import { createPortal } from 'react-dom'
import { ArrowUpRight } from 'lucide-react'

import { showsTabBar } from '@/components/ui/TabBar'
import { defiFeature, workingScreen } from '@/lib/defiFeatures'
import { tourEnd, tourStops, type TourFacts, type TourStop } from '@/lib/defiTour'
import { TOUR_PLACES, openDialog, type TourPlace } from '@/lib/defiTourState'
import { NETWORK_NOT_KEPT_MESSAGE, getNetworkName, setActiveNetwork } from '@/lib/network'
import { getWalletMode } from '@/lib/walletMode'
import { yieldIsOpen } from '@/lib/yield/open'

import { AIR, LINE, alike, between, ease, freeHeight, isLow, sceneFor, shade, tallest, type Room, type Scene } from './place'

/** 'stopped': something else came, such as a request to approve. 'nothing': there was nothing to point at. */
export type TourOutcome = 'finished' | 'skipped' | 'stopped' | 'nothing'

export interface TourProps {
  place: TourPlace
  /** Said once, as it ends. */
  onEnd: (how: TourOutcome) => void
  /** Once it has faded, and can be taken off the page. */
  onGone: () => void
}

/** From one thing to the next, how much longer when the page runs far for it, from the whole window to the first, and after a change on the page. In milliseconds. */
export const TOUR_TIMING = { move: 560, far: 340, open: 760, follow: 320, fade: 200 } as const
/**
 * How long a card has been there before a press on it counts. The buttons stay
 * where they are from card to card, so a second tap meant for the last one would
 * go on past a card nobody has read, or close the choices. In milliseconds.
 */
export const READ_MS = 500
/** How often the page is looked over for things that came or went. */
const LOOK_MS = 200

const shown = (name: string): HTMLElement | null =>
  Array.from(document.querySelectorAll<HTMLElement>(`[data-tour="${name}"]`)).find((el) => {
    const [box] = Array.from(el.getClientRects())
    return box !== undefined && box.width > 0 && box.height > 0
  }) ?? null

/** What a stop points at now: the first of its names that is there and fits in `free`, else the last that is there. */
function thingOf({ at }: TourStop, free = Infinity): HTMLElement | null {
  const there = at.map(shown).filter((el) => el !== null)
  return there.find((el) => el.getBoundingClientRect().height + 2 * AIR <= free) ?? there[there.length - 1] ?? null
}

const still = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false

const factsNow = (): TourFacts => ({
  network: getNetworkName(),
  yieldOpen: yieldIsOpen(),
  agentLimits: workingScreen(defiFeature('agent-limits')!) !== null,
})

/** On a small window the choices scroll, and what is said under them would be missed. */
const intoView = (el: HTMLElement | null) => el?.scrollIntoView?.({ block: 'nearest' })

const sentence = (title: string) => (/[.?!]$/.test(title) ? title : `${title}.`)

export function Tour({ place, onEnd, onGone }: TourProps) {
  // The network cannot change under it: changing it loads the page again.
  const [{ stops, end }] = useState(() => {
    const facts = factsNow()
    return { stops: tourStops(place, facts), end: tourEnd(place, facts) }
  })
  const look = () => stops.flatMap((stop, i) => (thingOf(stop) ? [i] : []))
  /** The stops whose thing is on the page, by their place in `stops`. */
  const [here, setHere] = useState(look)
  const [nothing] = useState(here.length === 0)
  /** The stop on show, or 'end' for the last card. */
  const [at, setAt] = useState<number | 'end'>(() => here[0] ?? 0)
  const [leaving, setLeaving] = useState(false)
  const [heard, setHeard] = useState('')
  /** The way to testnet from the last card: the page it is on its way to, or that the browser would not keep the change. */
  const [switching, setSwitching] = useState<string | null>(null)
  const [notKept, setNotKept] = useState(false)

  const dialog = useRef<HTMLDialogElement>(null)
  const dark = useRef<SVGPathElement>(null)
  const lit = useRef<SVGRectElement>(null)
  const line = useRef<SVGRectElement>(null)
  const card = useRef<HTMLDivElement>(null)
  const buttons = useRef<HTMLDivElement>(null)
  const foot = useRef<HTMLDivElement>(null)

  const ended = useRef(false)
  /** When the card on show took the place of another. */
  const changed = useRef(-Infinity)
  /** What had the focus before it opened. */
  const before = useRef<Element | null>(null)
  /** How much was added under the page, so that its last things can stand above the card. */
  const added = useRef(0)
  /** How far the page was scrolled when it opened. */
  const start = useRef(0)

  const number = at === 'end' ? here.length : here.indexOf(at)
  const next: number | 'end' | null = at === 'end' ? null : (here.find((i) => i > at) ?? (end ? 'end' : null))
  const back: number | null = at === 'end' ? (here[here.length - 1] ?? null) : ([...here].reverse().find((i) => i < at) ?? null)
  const stop = at === 'end' ? end! : stops[at]

  /** The words on show, when they are too long for the card: they scroll. */
  const longWords = () => {
    const words = card.current?.querySelector('[data-now] .veil-guide__words')
    return words && words.scrollHeight > words.clientHeight + 1 ? words : null
  }

  /** Gives the page back as it was. `stay`: something else is on it now, so it is left where it is scrolled. */
  const release = (stay: boolean) => {
    if (added.current > 0) document.body.style.paddingBottom = ''
    added.current = 0
    if (dialog.current?.open) dialog.current.close()
    if (!stay && Math.abs(window.scrollY - start.current) > 1) {
      // Dark all over as the page goes back, and light again there.
      dark.current?.setAttribute('d', `M0 0H${window.innerWidth}V${window.innerHeight}H0Z`)
      for (const edge of [lit.current, line.current]) edge?.setAttribute('width', '0')
      window.scrollTo({ top: start.current, behavior: 'instant' as ScrollBehavior })
    }
    const el = before.current
    const goTo = el instanceof HTMLElement && el.isConnected && el.getClientRects().length > 0 ? el : document.querySelector<HTMLElement>('[data-tour-start]')
    if (el && el !== document.body) goTo?.focus({ preventScroll: true })
  }

  const leave = (how: TourOutcome) => {
    if (ended.current) return
    ended.current = true
    release(how === 'stopped')
    setLeaving(true)
    onEnd(how)
  }
  /** Escape and Skip: on the last card there is nothing left to skip. */
  const quit = () => leave(next === null ? 'finished' : 'skipped')

  // What the frames below read, so that they need not be started again.
  const now = useRef({ stop, leave, look, at, here, end })
  now.current = { stop, leave, look, at, here, end }

  useLayoutEffect(() => {
    if (nothing) {
      now.current.leave('nothing')
      return
    }
    const box = dialog.current!
    before.current = document.activeElement
    start.current = window.scrollY
    ended.current = false
    box.showModal()
    card.current!.focus({ preventScroll: true })

    let scene: Scene | null = null
    let glide: { from: Scene; since: number; ms: number } | null = null
    let size = [0, 0]
    /** The stop on show, and the card's face before it, which the new one is drawn over. */
    let last: number | 'end' | null = null
    let under: { face: number | 'end'; since: number; back: boolean } | null = null
    let thing: HTMLElement | null = null
    let corner = 0
    let looked = -Infinity
    let gone: number | null = null
    let request = 0

    const frame = (time: number) => {
      if (ended.current) return
      request = window.requestAnimationFrame(frame)
      const { stop: current, at: stopAt } = now.current
      const width = box.clientWidth
      const height = box.clientHeight
      const reach = foot.current!.offsetHeight
      const faces = Array.from(card.current!.querySelectorAll<HTMLElement>('[data-face]'))
      const face = faces.find((el) => el.dataset.face === String(stopAt))!
      const row = buttons.current!.offsetHeight
      // On a phone on its side the buttons are beside the title, and take no height of their own.
      const low = isLow(window.innerWidth, height)
      const wanted = (face.querySelector('.veil-guide__text') as HTMLElement).offsetHeight + 1 + (low ? 0 : row)
      const around = { width, height, card: { w: card.current!.offsetWidth, h: Math.min(wanted, tallest(width, height, reach, current.still)) }, foot: reach }
      const moved = stopAt !== last

      if (moved || time - looked >= LOOK_MS || !thing?.isConnected) {
        looked = time
        if (openDialog() || (place === 'home' && getWalletMode() !== 'defi')) return now.current.leave('stopped')
        const free = freeHeight(around)
        thing = thingOf(current, free)
        const there = now.current.look()
        if (there.join() !== now.current.here.join()) setHere(there)
        // Gone for longer than it takes to be drawn again.
        gone = thing ? null : (gone ?? time)
        if (gone !== null && time - gone >= LOOK_MS) {
          gone = null
          const instead = stopAt === 'end' ? there[there.length - 1] : (there.find((i) => i > stopAt) ?? [...there].reverse().find((i) => i < stopAt))
          if (instead === undefined) return now.current.leave('stopped')
          setAt(instead)
          return
        }
        if (thing) corner = parseFloat(getComputedStyle(thing).borderTopLeftRadius) || 0
      }
      if (!thing) return

      const from: Scene = glide?.from ?? scene ?? {
        hole: { x: 0, y: 0, w: width, h: height },
        round: 0,
        card: { x: 0, y: 0, h: 0 },
        scroll: Math.round(window.scrollY),
      }
      // Scrolled by something else while it stood still, such as a key.
      if (scene && !glide && !moved && Math.abs(window.scrollY - scene.scroll) > 1) from.scroll = Math.round(window.scrollY)
      const rect = thing.getBoundingClientRect()
      const room: Room = { ...around, scroll: from.scroll, page: document.documentElement.scrollHeight - added.current }
      const top = current.still ? rect.top : rect.top + window.scrollY - from.scroll
      const { short, ...aim } = sceneFor({ x: rect.left, y: top, w: rect.width, h: rect.height }, corner, current, room)
      if (short > added.current) {
        added.current = short
        document.body.style.paddingBottom = `${short}px`
      }

      const resized = size[0] !== width || size[1] !== height
      if (still() || (scene && resized && !moved)) glide = null
      else if (!scene) glide = { from: { ...from, card: aim.card }, since: time, ms: TOUR_TIMING.open }
      else if (moved) glide = { from: scene, since: time, ms: TOUR_TIMING.move + Math.min(TOUR_TIMING.far, Math.abs(aim.scroll - from.scroll) / 3) }
      else if (!glide && !alike(scene, aim)) glide = { from: scene, since: time, ms: TOUR_TIMING.follow }
      if (moved) under = last === null || still() ? null : { face: last, since: time, back: last === 'end' || (stopAt !== 'end' && stopAt < last) }
      size = [width, height]
      last = stopAt

      const part = glide ? Math.min(1, Math.max(0, (time - glide.since) / glide.ms)) : 1
      scene = glide && part < 1 ? between(glide.from, aim, ease(part)) : aim
      if (part === 1) glide = null

      const { hole, round } = scene
      dark.current!.setAttribute('d', shade(scene, width, height))
      for (const [edge, off] of [[lit.current!, 0], [line.current!, LINE]] as const) {
        for (const [name, value] of [['x', hole.x - off], ['y', hole.y - off], ['width', hole.w + 2 * off], ['height', hole.h + 2 * off], ['rx', round + off]] as const) {
          edge.setAttribute(name, String(value))
        }
      }

      const plate = card.current!
      plate.style.transform = `translate(${Math.round(scene.card.x)}px, ${Math.round(scene.card.y)}px)`
      plate.style.height = `${Math.round(scene.card.h)}px`
      plate.style.setProperty('--row', `${row}px`)
      const drawn = under ? ease(Math.min(1, (time - under.since) / TOUR_TIMING.move)) : 1
      if (drawn === 1) under = null
      const left = `${(1 - drawn) * 100}%`
      for (const el of faces) {
        el.toggleAttribute('data-under', el.dataset.face === String(under?.face))
        el.style.clipPath = el === face && under ? `inset(0 ${under.back ? left : 0} 0 ${under.back ? 0 : left})` : ''
      }
      plate.toggleAttribute('data-moving', glide !== null)
      const text = glide ? null : longWords()
      plate.toggleAttribute('data-more', text !== null && text.scrollHeight - text.scrollTop - text.clientHeight > 2)
      if (Math.abs(window.scrollY - scene.scroll) > 0.5) window.scrollTo({ top: scene.scroll, behavior: 'instant' as ScrollBehavior })
    }

    // The page keeps still under it. Only words too long for the card scroll.
    const hold = (event: Event) => {
      if (event.target instanceof Node && longWords()?.contains(event.target)) return
      if (event.cancelable) event.preventDefault()
    }
    box.addEventListener('wheel', hold, { passive: false })
    box.addEventListener('touchmove', hold, { passive: false })
    frame(performance.now())

    return () => {
      window.cancelAnimationFrame(request)
      box.removeEventListener('wheel', hold)
      box.removeEventListener('touchmove', hold)
      // Taken off the page while it ran: the page changed under it.
      if (!ended.current) release(true)
    }
    // Opened once; the frames read what is on show from `now`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Each stop is read out as it comes, and only then: a count that changes later is not said again.
  const first = useRef(true)
  useEffect(() => {
    if (ended.current) return
    const { stop: current, at: stopAt, here: there } = now.current
    const count = there.length
    const begins = first.current ? `Tour started, ${count} ${count === 1 ? 'stop' : 'stops'}. ${count === 1 ? 'Escape closes it.' : 'Next and Back move through it. Escape skips it.'} ` : ''
    const where = stopAt === 'end' ? 'Last step.' : `${there.indexOf(stopAt) + 1} of ${count}.`
    // After the dialog itself has been read, or it would not be heard.
    const timer = window.setTimeout(() => {
      first.current = false
      setHeard(`${begins}${where} ${sentence(current.title)} ${current.text}`)
    }, 100)
    card.current?.querySelector('[data-now] .veil-guide__words')?.scrollTo?.({ top: 0 })
    return () => window.clearTimeout(timer)
  }, [at])

  useEffect(() => {
    if (!leaving) return
    const timer = window.setTimeout(onGone, TOUR_TIMING.fade)
    return () => window.clearTimeout(timer)
  }, [leaving, onGone])

  const last = useRef(at)
  useLayoutEffect(() => {
    if (at !== last.current) changed.current = performance.now()
    last.current = at
  }, [at])
  const tooSoon = () => performance.now() - changed.current < READ_MS
  /** Every press on the card, Enter and Space too. Escape is no press on it, and always leaves. */
  const holdBack = (event: SyntheticEvent) => {
    if (!tooSoon()) return
    event.preventDefault()
    event.stopPropagation()
  }

  /** As "Try it with test money" does. The card stays until the page is gone. */
  const switchTo = (href: string) => {
    if (switching !== null) return
    setNotKept(false)
    if (!setActiveNetwork('testnet', href)) {
      setNotKept(true)
      return
    }
    setSwitching(href)
    ended.current = true
    onEnd('finished')
  }

  const go = (to: number | 'end' | null) => {
    if (to === null) return
    setAt(to)
    // A button that goes with this step takes the focus with it.
    card.current?.focus({ preventScroll: true })
  }
  /** Next and Back keep the focus, so that they can be pressed again. */
  const press = (to: number | 'end' | null, stays: boolean) => (stays && to !== null ? setAt(to) : go(to))

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    if (event.key === 'Escape') {
      event.preventDefault()
      quit()
      return
    }
    if (event.key === 'Tab') {
      const inside = Array.from(card.current!.querySelectorAll<HTMLElement>('[data-now] a[href], [data-now] button, .veil-guide__go button'))
      const edge = event.shiftKey ? inside[0] : inside[inside.length - 1]
      if (document.activeElement !== edge && !(event.shiftKey && document.activeElement === card.current)) return
      event.preventDefault()
      ;(event.shiftKey ? inside[inside.length - 1] : inside[0])?.focus()
      return
    }
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]
    if (!step) return
    event.preventDefault()
    const text = longWords()
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && text) {
      text.scrollBy({ top: step * 60 })
      return
    }
    if (!tooSoon()) go(step === 1 ? next : back)
  }

  if (nothing) return null
  const faces: [number | 'end', TourStop][] = [...stops.entries(), ...(end ? [['end', end] as ['end', TourStop]] : [])]
  return createPortal(
    <dialog
      ref={dialog}
      data-tour-dialog=""
      className="veil-guide"
      aria-label={`Tour of ${TOUR_PLACES[place]}`}
      aria-hidden={leaving || undefined}
      onKeyDown={onKeyDown}
      onCancel={(event) => {
        event.preventDefault()
        quit()
      }}
      onClose={(event) => {
        // The browser may close it by itself, such as with a phone's Back.
        if (!event.currentTarget.open) quit()
      }}
    >
      <svg className="veil-guide__shade" aria-hidden="true" focusable="false">
        <path ref={dark} fillRule="evenodd" />
        <rect ref={lit} className="veil-guide__lit" />
        <rect ref={line} className="veil-guide__line" />
      </svg>
      {/* What the tab bar and the phone's edge take, to be measured. */}
      <div ref={foot} className="veil-guide__foot" data-tabbar={showsTabBar(window.location.pathname) || undefined} />
      <div ref={card} tabIndex={-1} className="veil-guide__card on-sand" onClickCapture={holdBack}>
        {faces.map(([i, { ground, title, text }]) => (
          <div key={i} data-face={i} data-now={i === at || undefined} aria-hidden={i !== at || undefined} className={`veil-guide__face on-${ground}`}>
            <div className="veil-guide__words">
              <div className="veil-guide__text">
                <h2 className="veil-guide__title">{title}</h2>
                <p>{text}</p>
                {i === 'end' && (
                  <div className="veil-guide__groups">
                    {end!.groups.map(({ name, choices }) => (
                      <div key={name ?? ''}>
                        {name && <h3>{name}</h3>}
                        <ul className="veil-guide__choices" aria-label={name}>
                          {choices.map(({ label, href, switches }) => {
                            const arrow = <ArrowUpRight size={20} strokeWidth={1.75} aria-hidden="true" />
                            return (
                              <li key={href}>
                                {switches ? (
                                  <button type="button" onClick={() => switchTo(href)}>
                                    {switching === href ? 'Switching to testnet…' : label}
                                    {arrow}
                                  </button>
                                ) : (
                                  <Link href={href} onClick={() => leave('finished')}>
                                    {label}
                                    {arrow}
                                  </Link>
                                )}
                              </li>
                            )
                          })}
                        </ul>
                      </div>
                    ))}
                    {notKept && (
                      <p ref={intoView} role="alert" className="veil-error">
                        {NETWORK_NOT_KEPT_MESSAGE}
                      </p>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        ))}
        <div ref={buttons} className="veil-guide__go">
          <button type="button" className={`veil-btn veil-btn--sm ${at === 'end' ? 'veil-btn--line' : ''}`} onClick={() => (next === null ? leave('finished') : press(next, next !== 'end'))}>
            {next !== null ? 'Next' : at === 'end' ? 'Stay on Home' : 'Done'}
          </button>
          {back !== null && (
            <button type="button" className="veil-btn veil-btn--sm veil-btn--line" onClick={() => press(back, back !== here[0])}>
              Back
            </button>
          )}
          {at !== 'end' && (
            <span className="veil-guide__count">
              {number + 1} of {Math.max(1, here.length)}
            </span>
          )}
          {next !== null && (
            <button type="button" className="veil-guide__plain" onClick={quit}>
              Skip
            </button>
          )}
        </div>
      </div>
      <p className="sr-only" aria-live="polite">
        {heard}
      </p>
    </dialog>,
    document.body,
  )
}
