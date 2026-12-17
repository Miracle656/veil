'use client'

/**
 * An asset in US dollars over time, drawn in SVG: the wallet has no chart
 * library. The line is each period's average trade price where the asset
 * trades; lib/perpsMarketData.ts says where, and why it is not candles. The
 * gold line is the price guard's price, the one every trade uses, and the other
 * lines are the trader's positions and the order being set up.
 *
 * It fills its parent, which must be positioned and sized by CSS: the drawing
 * is absolutely placed, so it never props its own box up.
 */
import { useEffect, useId, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react'

import { DAY_MS, type Candle } from '@/lib/perpsMarketData'
import type { PerpsMarketInfo } from '@/lib/perpsMarkets'

import { grouped } from './ui'

export interface ChartLine {
  price: number
  label: string
  tone: 'gold' | 'teal' | 'red' | 'dim'
}

export const UP = '#00A7B5'
export const DOWN = '#E5484D'
/** The price line is lilac whichever way it went: the day's change has its own colour in the market bar. */
const PRICE = '#B7ACE8'
const TONE: Record<ChartLine['tone'], { line: string; chip: string; text: string }> = {
  gold: { line: '#FDDA24', chip: '#FDDA24', text: '#0F0F0F' },
  teal: { line: UP, chip: UP, text: '#0F0F0F' },
  red: { line: DOWN, chip: DOWN, text: '#0F0F0F' },
  dim: { line: 'rgba(246,247,248,0.45)', chip: 'rgba(246,247,248,0.22)', text: '#F6F7F8' },
}
const LABEL = 'rgba(246,247,248,0.45)'

/** The price axis: as wide as this, or as the longest price at about this much a character. */
const AXIS_W = 66
const CHAR_W = 6.9
const TIME_H = 24
const TOP = 28
const INSET = 6
/** The share of the plot's height for prices; volume has the rest, below. */
const PRICE_SHARE = 0.82
/**
 * How far past the prices shown a line may sit and still be drawn, as a share
 * of their range. One further out is named at the edge instead, so a 2x
 * liquidation price 45% away cannot flatten the chart into a strip.
 */
const LINE_REACH = 0.6
/** How tall a line's name is, and its price chip on the axis. */
const NAME_H = 16
const CHIP_H = 18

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
  candles,
  intervalMs,
  lines,
  error,
  onRetry,
}: {
  market: PerpsMarketInfo
  candles: Candle[] | null
  intervalMs: number
  lines: ChartLine[]
  error: string | null
  onRetry: () => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const fillId = useId().replace(/:/g, '')
  const { code, digits: priceDigits } = market
  const { venue } = market.chart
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
    if (!candles || candles.length === 0) return null
    const n = candles.length
    const values = candles.map((c) => c.average)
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
    const priceBottom = TOP + (plotH - TOP) * PRICE_SHARE

    const y = (price: number) => TOP + ((hi - price) / (hi - lo)) * (priceBottom - TOP)
    const x = (i: number) => (n === 1 ? plotW / 2 : INSET + ((plotW - 2 * INSET) * i) / (n - 1))
    const path = values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('')
    const area = `${path}L${x(n - 1).toFixed(1)},${priceBottom.toFixed(1)}L${x(0).toFixed(1)},${priceBottom.toFixed(1)}Z`
    const bar = Math.max(1, Math.min(10, (plotW / n) * 0.6))
    const maxVolume = Math.max(...candles.map((c) => c.volume)) || 1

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
      const today = day(candles[i].time)
      const text = intervalMs >= DAY_MS || (shownDay !== '' && today !== shownDay) ? today : clock(candles[i].time)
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
      show,
      axisW,
      plotW,
      plotH,
      priceBottom,
      y,
      x,
      path,
      area,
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
  }, [candles, size, lines, intervalMs, priceDigits])

  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    if (!layout) return
    const rect = e.currentTarget.getBoundingClientRect()
    const px = e.clientX - rect.left
    const py = e.clientY - rect.top
    if (px < 0 || px > layout.plotW || py < 0 || py > layout.plotH) return setHover(null)
    const i = layout.n === 1 ? 0 : Math.round(((px - INSET) / (layout.plotW - 2 * INSET)) * (layout.n - 1))
    setHover({ i: Math.min(layout.n - 1, Math.max(0, i)), y: py })
  }

  const shownIndex = candles && candles.length > 0 ? (hover?.i ?? candles.length - 1) : null
  const shown = shownIndex !== null && candles ? candles[shownIndex] : null
  const previous = shownIndex !== null && shownIndex > 0 && candles ? candles[shownIndex - 1] : null
  const step = shown && previous ? ((shown.average - previous.average) / previous.average) * 100 : null
  const latest = candles && candles.length > 0 ? candles[candles.length - 1] : null

  return (
    <div ref={box} className="absolute inset-0 select-none" style={{ touchAction: 'pan-y' }}>
      {shown && (
        <div className="pointer-events-none absolute left-3 top-1 z-10 flex flex-wrap items-baseline gap-x-3 text-[11px] tabular-nums">
          <span className="text-white/40">
            {intervalMs >= DAY_MS ? day(shown.time) : `${day(shown.time)} ${clock(shown.time)}`}
          </span>
          <span className="text-white/40">
            Avg <span className="text-off-white">{grouped(shown.average.toFixed(priceDigits))}</span>
          </span>
          {step !== null && (
            <span style={{ color: step >= 0 ? UP : DOWN }}>
              {step >= 0 ? '+' : ''}
              {step.toFixed(2)}%
            </span>
          )}
          <span className="text-white/40">
            Vol {compact.format(shown.volume)} {code}
          </span>
          <span className="text-white/40">{shown.trades.toLocaleString()} trades</span>
        </div>
      )}

      {layout && candles && latest && (
        <svg
          width={size.w}
          height={size.h}
          className="absolute inset-0 block font-sans"
          style={{ fontVariantNumeric: 'tabular-nums' }}
          role="img"
          aria-label={`${code}’s average price on ${venue} over ${candles.length} periods, latest ${layout.show(latest.average)} US dollars`}
          onPointerMove={onMove}
          onPointerLeave={() => setHover(null)}
        >
          <defs>
            <linearGradient id={fillId} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor={PRICE} stopOpacity={0.2} />
              <stop offset="100%" stopColor={PRICE} stopOpacity={0} />
            </linearGradient>
          </defs>

          {layout.ticks.map((t) => (
            <g key={t}>
              <line x1={0} x2={layout.plotW} y1={layout.y(t)} y2={layout.y(t)} stroke="rgba(255,255,255,0.05)" />
              <text x={layout.plotW + 8} y={layout.y(t) + 4} fontSize={11} fill={LABEL}>
                {grouped(t.toFixed(layout.digits))}
              </text>
            </g>
          ))}
          <line x1={layout.plotW} x2={layout.plotW} y1={0} y2={layout.plotH} stroke="rgba(255,255,255,0.08)" />
          <line x1={0} x2={size.w} y1={layout.plotH} y2={layout.plotH} stroke="rgba(255,255,255,0.08)" />

          {candles.map((c, i) => {
            const height = (c.volume / layout.maxVolume) * (layout.plotH - layout.priceBottom - 6)
            const rose = i === 0 || c.average >= candles[i - 1].average
            return (
              <rect
                key={`v${c.time}`}
                x={Math.max(0, Math.min(layout.plotW - layout.bar, layout.x(i) - layout.bar / 2))}
                y={layout.plotH - height}
                width={layout.bar}
                height={Math.max(0.5, height)}
                fill={rose ? UP : DOWN}
                opacity={0.3}
              />
            )
          })}

          <path d={layout.area} fill={`url(#${fillId})`} />
          <path d={layout.path} fill="none" stroke={PRICE} strokeWidth={1.6} strokeLinejoin="round" />

          {layout.near.map((l) => {
            const at = layout.y(l.price)
            const tone = TONE[l.tone]
            return (
              <g key={`${l.label}${l.price}`}>
                <line x1={0} x2={layout.plotW} y1={at} y2={at} stroke={tone.line} strokeDasharray="4 4" strokeWidth={1} />
                {layout.chips.includes(l) && (
                  <>
                    <rect x={layout.plotW + 2} y={at - CHIP_H / 2} width={layout.axisW - 4} height={CHIP_H} rx={3} fill={tone.chip} />
                    <text x={layout.plotW + 7} y={at + 4} fontSize={11} fontWeight={600} fill={tone.text}>
                      {layout.show(l.price)}
                    </text>
                  </>
                )}
              </g>
            )
          })}

          {layout.times.map((t) => (
            <text key={`${t.x}`} x={t.x} y={layout.plotH + 16} fontSize={11} fill={LABEL} textAnchor="middle">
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
                stroke="rgba(246,247,248,0.35)"
                strokeDasharray="3 3"
              />
              <circle cx={layout.x(hover.i)} cy={layout.y(shown.average)} r={3.5} fill={PRICE} stroke="#0F0F0F" strokeWidth={1.5} />
              {hover.y >= TOP && hover.y <= layout.priceBottom && (
                <>
                  <line x1={0} x2={layout.plotW} y1={hover.y} y2={hover.y} stroke="rgba(246,247,248,0.25)" strokeDasharray="3 3" />
                  <rect x={layout.plotW + 2} y={hover.y - 9} width={layout.axisW - 4} height={18} rx={3} fill="#2A2A2A" />
                  <text x={layout.plotW + 7} y={hover.y + 4} fontSize={11} fill="#F6F7F8">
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
            <span key={row.y} className="absolute left-1.5 flex gap-1" style={{ top: row.y - NAME_H / 2 }}>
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
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-[13px] text-white/45">
          {error ? (
            <>
              <span role="alert">{error}</span>
              <button
                type="button"
                onClick={onRetry}
                className="px-3 py-1.5 rounded-pill border border-border-dim text-off-white text-[12px] hover:border-gold"
              >
                Try again
              </button>
            </>
          ) : candles && candles.length === 0 ? (
            `No trades on ${venue} in this stretch.`
          ) : (
            <>
              <span aria-hidden="true" className="absolute inset-x-4 bottom-8 top-6 flex items-end gap-[1%] opacity-70">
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
      className="flex items-center whitespace-nowrap rounded-[3px] border bg-near-black px-1.5 text-[10px] tabular-nums"
      style={{
        height: NAME_H,
        color: tone === 'dim' ? 'rgba(246,247,248,0.7)' : TONE[tone].line,
        borderColor: 'color-mix(in srgb, currentColor 50%, transparent)',
      }}
    >
      {children}
    </span>
  )
}
