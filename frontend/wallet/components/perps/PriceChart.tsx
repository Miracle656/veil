'use client'

/**
 * XLM in US dollars over time, drawn in SVG: the wallet has no chart library.
 * The line is each period's average trade price on Stellar's exchange,
 * mainnet; lib/perpsMarketData.ts says why it is not candles. The gold line is
 * the price guard's price, the one every trade uses, and the other lines are
 * the trader's positions and the order being set up.
 *
 * It fills its parent, which must be positioned and sized by CSS: the drawing
 * is absolutely placed, so it never props its own box up.
 */
import { useEffect, useId, useMemo, useRef, useState, type PointerEvent } from 'react'

import { DAY_MS, type Candle } from '@/lib/perpsMarketData'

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

const AXIS_W = 66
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

/** A round step near `raw`: 1, 2, 2.5 or 5 times a power of ten. */
function niceStep(raw: number): number {
  const power = 10 ** Math.floor(Math.log10(raw))
  const base = raw / power
  return (base <= 1 ? 1 : base <= 2 ? 2 : base <= 2.5 ? 2.5 : base <= 5 ? 5 : 10) * power
}

/** Enough decimals to tell the ticks of `step` apart. */
function decimalsFor(step: number): number {
  let digits = Math.max(2, Math.ceil(-Math.log10(step) - 1e-9))
  if (Math.abs(Math.round(step * 10 ** digits) - step * 10 ** digits) > 1e-6) digits += 1
  return Math.min(digits, 8)
}

const clock = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false })
const day = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 })

export function PriceChart({
  candles,
  intervalMs,
  lines,
  error,
  onRetry,
}: {
  candles: Candle[] | null
  intervalMs: number
  lines: ChartLine[]
  error: string | null
  onRetry: () => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const fillId = useId().replace(/:/g, '')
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
    if (!candles || candles.length === 0 || size.w < AXIS_W + 60 || size.h < TIME_H + TOP + 60) return null
    const n = candles.length
    const plotW = size.w - AXIS_W
    const plotH = size.h - TIME_H
    const priceBottom = TOP + (plotH - TOP) * PRICE_SHARE
    const values = candles.map((c) => c.average)
    const last = values[n - 1]

    let lo = Math.min(...values)
    let hi = Math.max(...values)
    const reach = Math.max((hi - lo) * LINE_REACH, last * 0.015)
    const near = lines.filter((l) => l.price >= lo - reach && l.price <= hi + reach)
    for (const l of near) {
      lo = Math.min(lo, l.price)
      hi = Math.max(hi, l.price)
    }
    const pad = (hi - lo || last * 0.01) * 0.1
    lo -= pad
    hi += pad

    const y = (price: number) => TOP + ((hi - price) / (hi - lo)) * (priceBottom - TOP)
    const x = (i: number) => (n === 1 ? plotW / 2 : INSET + ((plotW - 2 * INSET) * i) / (n - 1))
    const path = values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('')
    const area = `${path}L${x(n - 1).toFixed(1)},${priceBottom.toFixed(1)}L${x(0).toFixed(1)},${priceBottom.toFixed(1)}Z`
    const bar = Math.max(1, Math.min(10, (plotW / n) * 0.6))
    const maxVolume = Math.max(...candles.map((c) => c.volume), 1)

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

    return {
      n,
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
      chipDigits: Math.max(4, digits + 1),
      times,
      lo,
      hi,
      near,
      edges: lines.filter((l) => !near.includes(l)),
    }
  }, [candles, size, lines, intervalMs])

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
  const legendDigits = layout ? layout.chipDigits : 5

  return (
    <div ref={box} className="absolute inset-0 select-none" style={{ touchAction: 'pan-y' }}>
      {shown && (
        <div className="pointer-events-none absolute left-3 top-1 z-10 flex flex-wrap items-baseline gap-x-3 text-[11px] tabular-nums">
          <span className="text-white/40">
            {intervalMs >= DAY_MS ? day(shown.time) : `${day(shown.time)} ${clock(shown.time)}`}
          </span>
          <span className="text-white/40">
            Avg <span className="text-off-white">{shown.average.toFixed(legendDigits)}</span>
          </span>
          {step !== null && (
            <span style={{ color: step >= 0 ? UP : DOWN }}>
              {step >= 0 ? '+' : ''}
              {step.toFixed(2)}%
            </span>
          )}
          <span className="text-white/40">Vol {compact.format(shown.volume)} XLM</span>
          <span className="text-white/40">{shown.trades.toLocaleString()} trades</span>
        </div>
      )}

      {layout && candles && (
        <svg
          width={size.w}
          height={size.h}
          className="absolute inset-0 block font-sans"
          style={{ fontVariantNumeric: 'tabular-nums' }}
          role="img"
          aria-label={`XLM's average price on Stellar's exchange over ${candles.length} periods, latest ${candles[candles.length - 1].average.toFixed(legendDigits)} US dollars`}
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
                {t.toFixed(layout.digits)}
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
                <rect x={6} y={at - 8} width={l.label.length * 5.6 + 12} height={16} rx={3} fill="#0F0F0F" stroke={tone.line} strokeOpacity={0.5} />
                <text x={12} y={at + 3.5} fontSize={10} fill={tone.line}>
                  {l.label}
                </text>
                <rect x={layout.plotW + 2} y={at - 9} width={AXIS_W - 4} height={18} rx={3} fill={tone.chip} />
                <text x={layout.plotW + 7} y={at + 4} fontSize={11} fontWeight={600} fill={tone.text}>
                  {l.price.toFixed(layout.chipDigits)}
                </text>
              </g>
            )
          })}

          {layout.edges.map((l) => {
            const above = l.price > layout.hi
            const k = layout.edges.filter((e) => e.price > layout.hi === above).indexOf(l)
            const at = above ? TOP + 4 + k * 20 : layout.priceBottom - 20 - k * 20
            const text = `${above ? '↑' : '↓'} ${l.label} ${l.price.toFixed(layout.chipDigits)}`
            const width = text.length * 6 + 14
            return (
              <g key={`e${l.label}${l.price}`}>
                <rect
                  x={layout.plotW - 6 - width}
                  y={at}
                  width={width}
                  height={17}
                  rx={4}
                  fill="#0F0F0F"
                  stroke={TONE[l.tone].line}
                  strokeOpacity={0.6}
                />
                <text x={layout.plotW - 13} y={at + 12} fontSize={10} fill={TONE[l.tone].line} textAnchor="end">
                  {text}
                </text>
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
                  <rect x={layout.plotW + 2} y={hover.y - 9} width={AXIS_W - 4} height={18} rx={3} fill="#2A2A2A" />
                  <text x={layout.plotW + 7} y={hover.y + 4} fontSize={11} fill="#F6F7F8">
                    {(layout.hi - ((hover.y - TOP) / (layout.priceBottom - TOP)) * (layout.hi - layout.lo)).toFixed(layout.chipDigits)}
                  </text>
                </>
              )}
            </g>
          )}
        </svg>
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
            'No trades on Stellar’s exchange in this stretch.'
          ) : (
            'Loading prices…'
          )}
        </div>
      )}
    </div>
  )
}
