'use client'

/**
 * An asset in US dollars over time, drawn in SVG: the wallet has no chart
 * library. The line is each period's average price: lib/perpsMarketData.ts
 * says where it comes from, and why it is not candles. The
 * gold line is the price guard's price, the one every trade uses, and the other
 * lines are the trader's positions and the order being set up.
 *
 * It fills its parent, which must be positioned and sized by CSS: the drawing
 * is absolutely placed, so it never props its own box up.
 */
import { useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react'

import { DAY_MS, chartWords, type PricePoint } from '@/lib/perpsMarketData'
import type { PerpsMarketInfo } from '@/lib/perpsMarkets'

import { grouped } from './ui'

export interface ChartLine {
  price: number
  label: string
  tone: 'gold' | 'red' | 'dim'
}

/** The price line is plain whichever way it went: the day's change has its own colour in the market bar. */
const PRICE = 'var(--fg)'
const TONE: Record<ChartLine['tone'], { line: string; chip: string; text: string }> = {
  gold: { line: 'var(--gold)', chip: 'var(--gold)', text: 'var(--ink)' },
  red: { line: 'var(--coral)', chip: 'var(--coral)', text: 'var(--ink)' },
  dim: { line: 'var(--edge)', chip: 'var(--surface-raised)', text: 'var(--fg)' },
}
const LABEL = 'var(--muted)'

/** The price axis: as wide as this, or as the longest price at about this much a character. */
const AXIS_W = 72
const CHAR_W = 7.5
const TIME_H = 24
const TOP = 38
const INSET = 6
/** The share of the plot's height for prices where there is volume to show; volume has the rest, below. */
const PRICE_SHARE = 0.82
/**
 * How far past the prices shown a line may sit and still be drawn, as a share
 * of their range. One further out is named at the edge instead, so a 2x
 * liquidation price 45% away cannot flatten the chart into a strip.
 */
const LINE_REACH = 0.6
/** How tall a line's name is, and its price chip on the axis. */
const NAME_H = 20
const CHIP_H = 22

/** The heights, in percent, of the bars that stand in for a chart being read. */
const PENDING_BARS = [34, 38, 36, 43, 47, 44, 52, 57, 55, 61, 58, 53, 56, 63, 69, 66, 72, 70, 64, 60, 65, 71, 76, 73]

/** A round step near `raw`: 1, 2, 2.5 or 5 times a power of ten. */
function niceStep(raw: number): number {
  const power = 10 ** Math.floor(Math.log10(raw))
  const base = raw / power
  return (base <= 1 ? 1 : base <= 2 ? 2 : base <= 2.5 ? 2.5 : base <= 5 ? 5 : 10) * power
}

/** Enough decimals to tell the ticks of `step` apart. */
function decimalsFor(step: number): number {
  let digits = Math.max(0, Math.ceil(-Math.log10(step) - 1e-9))
  if (Math.abs(Math.round(step * 10 ** digits) - step * 10 ** digits) > 1e-6) digits += 1
  return Math.min(digits, 8)
}

export interface NameRow {
  y: number
  names: { text: string; tone: ChartLine['tone'] }[]
}

/**
 * Where the lines' names go. An order opens at the guard's price, so its entry
 * and the guard are often one line on the chart: lines too close together for
 * a name each share a row, highest price first. `chips` are the lines that keep
 * their price on the axis, the last drawn where two would overlap; the others
 * give theirs, as `show` writes it, beside the name.
 */
export function nameLines(
  lines: ChartLine[],
  y: (price: number) => number,
  show: (price: number) => string,
): { rows: NameRow[]; chips: ChartLine[] } {
  const chips = lines.filter((l, i) => lines.slice(i + 1).every((later) => Math.abs(y(later.price) - y(l.price)) >= CHIP_H))
  const rows: NameRow[] = []
  for (const l of [...lines].sort((a, b) => b.price - a.price)) {
    const name = { text: chips.includes(l) ? l.label : `${l.label} ${show(l.price)}`, tone: l.tone }
    const row = rows[rows.length - 1]
    if (row && y(l.price) - row.y <= NAME_H) row.names.push(name)
    else rows.push({ y: y(l.price), names: [name] })
  }
  return { rows, chips }
}

const clock = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false })
const day = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumSignificantDigits: 3 })

export function PriceChart({
  market,
  points,
  intervalMs,
  lines,
  error,
  onRetry,
}: {
  market: PerpsMarketInfo
  points: PricePoint[] | null
  intervalMs: number
  lines: ChartLine[]
  error: string | null
  onRetry: () => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const { code, digits: priceDigits } = market
  const words = chartWords(market)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [hover, setHover] = useState<{ i: number; y: number } | null>(null)

  useEffect(() => {
    const el = box.current
    if (!el) return
    const observer = new ResizeObserver(([entry]) => {
      setSize({ w: Math.floor(entry.contentRect.width), h: Math.floor(entry.contentRect.height) })
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const layout = useMemo(() => {
    if (!points || points.length === 0) return null
    const n = points.length
    const values = points.map((p) => p.average)
    const last = values[n - 1]
    const show = (price: number) => grouped(price.toFixed(priceDigits))

    let lo = Math.min(...values)
    let hi = Math.max(...values)
    const top = hi
    const reach = Math.max((hi - lo) * LINE_REACH, last * 0.015)
    const near = lines.filter((l) => l.price >= lo - reach && l.price <= hi + reach)
    for (const l of near) {
      lo = Math.min(lo, l.price)
      hi = Math.max(hi, l.price)
    }
    const pad = (hi - lo || last * 0.01) * 0.1
    lo -= pad
    hi += pad

    const axisW = Math.max(AXIS_W, Math.ceil(14 + CHAR_W * show(hi).length))
    if (size.w < axisW + 60 || size.h < TIME_H + TOP + 60) return null
    const plotW = size.w - axisW
    const plotH = size.h - TIME_H
    const hasVolume = points.every((p) => p.volume !== null)
    const priceBottom = hasVolume ? TOP + (plotH - TOP) * PRICE_SHARE : plotH - 8

    const y = (price: number) => TOP + ((hi - price) / (hi - lo)) * (priceBottom - TOP)
    const x = (i: number) => (n === 1 ? plotW / 2 : INSET + ((plotW - 2 * INSET) * i) / (n - 1))
    const path = values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('')
    const bar = Math.max(1, Math.min(10, (plotW / n) * 0.6))
    const maxVolume = Math.max(...points.map((p) => p.volume ?? 0)) || 1

    const step = niceStep((hi - lo) / 5)
    const digits = decimalsFor(step)
    // A tick label under a line's price chip is dropped rather than drawn over.
    const chips = near.map((l) => y(l.price))
    const ticks: number[] = []
    for (let t = Math.ceil(lo / step) * step; t <= hi; t += step) {
      const tick = Number(t.toFixed(digits + 2))
      if (chips.every((c) => Math.abs(c - y(tick)) > 16)) ticks.push(tick)
    }

    // Time labels about every 110px, counted back from the newest period; a
    // new day is named instead of its time.
    const every = Math.max(1, Math.ceil(110 / (plotW / n)))
    const times: { x: number; text: string }[] = []
    let shownDay = ''
    for (let i = (n - 1) % every; i < n; i += every) {
      const at = x(i)
      if (at < 28 || at > plotW - 28) continue
      const today = day(points[i].time)
      const text = intervalMs >= DAY_MS || (shownDay !== '' && today !== shownDay) ? today : clock(points[i].time)
      shownDay = today
      times.push({ x: at, text })
    }

    // Compared with the prices themselves: the range above may have been
    // stretched past a line that is out of reach.
    const beyond = lines.filter((l) => !near.includes(l))
    const edges = beyond.map((l) => {
      const above = l.price > top
      const k = beyond.filter((e) => e.price > top === above).indexOf(l)
      return {
        y: above ? TOP + 4 + k * 20 : priceBottom - 20 - k * 20,
        tone: l.tone,
        text: `${above ? '↑' : '↓'} ${l.label} ${show(l.price)}`,
      }
    })

    return {
      n,
      hasVolume,
      show,
      axisW,
      plotW,
      plotH,
      priceBottom,
      y,
      x,
      path,
      bar,
      maxVolume,
      ticks,
      digits,
      times,
      lo,
      hi,
      near,
      edges,
      ...nameLines(near, y, show),
    }
  }, [points, size, lines, intervalMs, priceDigits])

  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    if (!layout) return
    const rect = e.currentTarget.getBoundingClientRect()
    const px = e.clientX - rect.left
    const py = e.clientY - rect.top
    if (px < 0 || px > layout.plotW || py < 0 || py > layout.plotH) return setHover(null)
    const i = layout.n === 1 ? 0 : Math.round(((px - INSET) / (layout.plotW - 2 * INSET)) * (layout.n - 1))
    setHover({ i: Math.min(layout.n - 1, Math.max(0, i)), y: py })
  }

  const shownIndex = points && points.length > 0 ? (hover?.i ?? points.length - 1) : null
  const shown = shownIndex !== null && points ? points[shownIndex] : null
  const previous = shownIndex !== null && shownIndex > 0 && points ? points[shownIndex - 1] : null
  const step = shown && previous ? ((shown.average - previous.average) / previous.average) * 100 : null
  const latest = points && points.length > 0 ? points[points.length - 1] : null

  return (
    <div ref={box} className="absolute inset-0 select-none" style={{ touchAction: 'pan-y' }}>
      {shown && (
        <div className="pointer-events-none absolute left-0 top-0 z-10 flex flex-wrap items-baseline gap-x-4 text-[0.8125rem] tabular-nums">
          <span className="text-muted">
            {intervalMs >= DAY_MS ? day(shown.time) : `${day(shown.time)} ${clock(shown.time)}`}
          </span>
          <span className="text-muted">
            Avg <span className="text-fg">{grouped(shown.average.toFixed(priceDigits))}</span>
          </span>
          {step !== null && (
            <span className={step >= 0 ? 'text-up' : 'text-down'}>
              {step >= 0 ? '+' : ''}
              {step.toFixed(2)}%
            </span>
          )}
          {shown.volume !== null && (
            <span className="text-muted">
              Vol {compact.format(shown.volume)} {code}
            </span>
          )}
          {shown.trades !== null && (
            <span className="text-muted max-sm:hidden">{shown.trades.toLocaleString('en-US')} trades</span>
          )}
        </div>
      )}

      {layout && points && latest && (
        <svg
          width={size.w}
          height={size.h}
          className="absolute inset-0 block font-sans"
          style={{ fontVariantNumeric: 'tabular-nums' }}
          role="img"
          aria-label={`${words.drawing} over ${points.length} periods, latest ${layout.show(latest.average)} US dollars`}
          onPointerMove={onMove}
          onPointerLeave={() => setHover(null)}
        >
          {layout.ticks.map((t) => (
            <g key={t}>
              <line x1={0} x2={layout.plotW} y1={layout.y(t)} y2={layout.y(t)} stroke="var(--line)" />
              <text x={layout.plotW + 10} y={layout.y(t) + 4} fontSize={12} fill={LABEL}>
                {grouped(t.toFixed(layout.digits))}
              </text>
            </g>
          ))}
          <line x1={0} x2={size.w} y1={layout.plotH} y2={layout.plotH} stroke="var(--line)" />

          {layout.hasVolume && points.map((c, i) => {
            const height = ((c.volume ?? 0) / layout.maxVolume) * (layout.plotH - layout.priceBottom - 6)
            return (
              <rect
                key={`v${c.time}`}
                x={Math.max(0, Math.min(layout.plotW - layout.bar, layout.x(i) - layout.bar / 2))}
                y={layout.plotH - height}
                width={layout.bar}
                height={Math.max(0.5, height)}
                fill="var(--edge)"
              />
            )
          })}

          <path d={layout.path} fill="none" stroke={PRICE} strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round" />

          {layout.near.map((l) => {
            const at = layout.y(l.price)
            const tone = TONE[l.tone]
            return (
              <g key={`${l.label}${l.price}`}>
                <line x1={0} x2={layout.plotW} y1={at} y2={at} stroke={tone.line} strokeDasharray={l.tone === 'gold' ? undefined : '5 5'} strokeWidth={1.5} />
                {layout.chips.includes(l) && (
                  <>
                    <rect x={layout.plotW} y={at - CHIP_H / 2} width={layout.axisW} height={CHIP_H} rx={CHIP_H / 2} fill={tone.chip} />
                    <text x={layout.plotW + 10} y={at + 4.5} fontSize={12} fontWeight={600} fill={tone.text}>
                      {layout.show(l.price)}
                    </text>
                  </>
                )}
              </g>
            )
          })}

          {layout.times.map((t) => (
            <text key={`${t.x}`} x={t.x} y={layout.plotH + 18} fontSize={12} fill={LABEL} textAnchor="middle">
              {t.text}
            </text>
          ))}

          {hover && shown && (
            <g pointerEvents="none">
              <line
                x1={layout.x(hover.i)}
                x2={layout.x(hover.i)}
                y1={TOP - 6}
                y2={layout.plotH}
                stroke="var(--edge)"
              />
              <circle cx={layout.x(hover.i)} cy={layout.y(shown.average)} r={5} fill={PRICE} stroke="var(--page)" strokeWidth={2} />
              {hover.y >= TOP && hover.y <= layout.priceBottom && (
                <>
                  <line x1={0} x2={layout.plotW} y1={hover.y} y2={hover.y} stroke="var(--edge)" />
                  <rect x={layout.plotW} y={hover.y - CHIP_H / 2} width={layout.axisW} height={CHIP_H} rx={CHIP_H / 2} fill="var(--chosen)" />
                  <text x={layout.plotW + 10} y={hover.y + 4.5} fontSize={12} fontWeight={600} fill="var(--chosen-on)">
                    {layout.show(layout.hi - ((hover.y - TOP) / (layout.priceBottom - TOP)) * (layout.hi - layout.lo))}
                  </text>
                </>
              )}
            </g>
          )}
        </svg>
      )}

      {/* The names are HTML, so each box is as wide as its text. Hidden like the drawing's own text: the panels beside it say the same. */}
      {layout && (
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
          {layout.rows.map((row) => (
            <span key={row.y} className="absolute left-0 flex gap-1" style={{ top: row.y - NAME_H / 2 }}>
              {row.names.map((n) => (
                <LineName key={n.text} tone={n.tone}>
                  {n.text}
                </LineName>
              ))}
            </span>
          ))}
          {layout.edges.map((e) => (
            <span key={e.text} className="absolute" style={{ top: e.y, right: layout.axisW + 6 }}>
              <LineName tone={e.tone}>{e.text}</LineName>
            </span>
          ))}
        </div>
      )}

      {!layout && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 px-6 text-center text-[0.9375rem] text-muted">
          {error ? (
            <>
              <span role="alert">{error}</span>
              <button
                type="button"
                onClick={onRetry}
                className="vw-pill"
              >
                Try again
              </button>
            </>
          ) : points && points.length === 0 ? (
            words.none
          ) : (
            <>
              <span aria-hidden="true" className="absolute inset-x-0 bottom-8 top-6 flex items-end gap-[1%]">
                {PENDING_BARS.map((height, i) => (
                  <span key={i} className="skeleton flex-1" style={{ height: `${height}%` }} />
                ))}
              </span>
              <span className="sr-only">Loading prices</span>
            </>
          )}
        </div>
      )}
    </div>
  )
}

function LineName({ tone, children }: { tone: ChartLine['tone']; children: ReactNode }) {
  return (
    <span
      className="flex items-center whitespace-nowrap rounded-full px-2 text-[0.75rem] font-medium tabular-nums"
      style={{ height: NAME_H, color: TONE[tone].text, background: TONE[tone].chip }}
    >
      {children}
    </span>
  )
}
