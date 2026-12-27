'use client'

/**
 * What the coin one pays with has bought of the other in the last seven days,
 * beside the swap (app/swap/page.tsx). Read from the trades on Stellar's own
 * exchange. Prices on the test network are made up, so that is said in its
 * place there. Nothing is shown for two coins that hardly trade.
 */
import { useEffect, useState, type ReactNode } from 'react'

import { Pending } from '@/components/ui/primitives'
import { getNetwork } from '@/lib/network'
import { isOld, readPairWeek, weekChange, type PairHour } from '@/lib/pairPrice'
import { swapAssetKey, type SwapAsset } from '@/lib/swapAssets'

/** The line is drawn in a box of this size, and stretched to the room there is. */
const WIDE = 1000
const HIGH = 200

const day = (time: number) => new Date(time).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
const percent = (part: number) => `${(part * 100).toFixed(1)}%`

/** What stands under the line, and under the grey block that holds its room until it is read. */
const Days = ({ first, last }: { first: ReactNode; last: ReactNode }) => (
  <p className="veil-pairprice__days">
    <span>{first}</span>
    <span>Trades on Stellar’s own exchange</span>
    <span>{last}</span>
  </p>
)

export function PairPrice({ from, to }: { from: SwapAsset; to: SwapAsset }) {
  const network = getNetwork()
  const pair = `${swapAssetKey(from)} ${swapAssetKey(to)}`
  const [read, setRead] = useState<{ pair: string; hours: PairHour[] } | null>(null)

  useEffect(() => {
    if (network.name !== 'mainnet') return
    let here = true
    const show = (hours: PairHour[]) => { if (here) setRead({ pair, hours }) }
    readPairWeek(network.horizonUrl, from, to).then(show, () => show([]))
    return () => { here = false }
    // `pair` names both coins.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pair, network.name, network.horizonUrl])

  if (network.name !== 'mainnet') return <p className="veil-small">Test money has no value, and the prices here are made up.</p>
  const hours = read && read.pair === pair ? read.hours : null
  if (hours?.length === 0) return null
  if (!hours) {
    return (
      <section aria-hidden="true" className="veil-pairprice">
        <p className="veil-h3"><Pending width="15em" /></p>
        <div className="veil-pairprice__box skeleton" />
        <Days first={<Pending width="3.1em" />} last={<Pending width="2.1em" />} />
      </section>
    )
  }

  const last = hours[hours.length - 1]
  const prices = hours.map(({ price }) => price)
  const [low, high] = [Math.min(...prices), Math.max(...prices)]
  // The box stands for two percent at the least, so that a price that hardly moves is a line that hardly moves.
  const room = Math.max(0, (high + low) * 0.01 - (high - low)) / 2
  const length = last.time - hours[0].time || 1
  const x = (time: number) => (time - hours[0].time) / length
  const y = (price: number) => (high + room - price) / (high - low + 2 * room)
  const line = hours.map(({ time, price }, i) => `${i ? 'L' : 'M'}${(x(time) * WIDE).toFixed(1)},${(y(price) * HIGH).toFixed(1)}`).join('')
  // Both in as many decimals as the lower one needs to show four digits.
  const decimals = Math.max(0, 3 - Math.floor(Math.log10(low)))
  const said = (price: number) => price.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
  /** One of the two, over or under the hour that had it, and never past the ends of the line. */
  const priceAt = (price: number, away: string) => {
    const left = percent(x(hours[prices.indexOf(price)].time))
    return <span className="veil-pairprice__at" style={{ left, top: percent(y(price)), transform: `translate(-${left}, ${away})` }}>{said(price)} {to.code}</span>
  }
  const change = weekChange(hours, Date.now())
  const much = change === null ? null : Math.abs(change).toFixed(1)
  const title =
    much === null
      ? `What 1 ${from.code} bought in ${to.code}`
      : much === '0.0'
        ? `1 ${from.code} buys as much ${to.code} as a week ago`
        : `1 ${from.code} buys ${much}% ${change! > 0 ? 'more' : 'less'} ${to.code} than a week ago`

  return (
    <section aria-labelledby="swap-price" className="veil-pairprice">
      <h2 id="swap-price" className="veil-h3">{title}</h2>
      <div className="veil-pairprice__box" role="img" aria-label={`Between ${said(low)} and ${said(high)} ${to.code} for 1 ${from.code} since ${day(hours[0].time)}`}>
        <div className="veil-pairprice__line" key={pair}>
          <svg viewBox={`0 0 ${WIDE} ${HIGH}`} preserveAspectRatio="none" aria-hidden="true">
            <path d={line} />
          </svg>
          <i style={{ top: percent(y(last.price)) }} />
          {priceAt(high, 'calc(-100% - 7px)')}
          {priceAt(low, '7px')}
        </div>
      </div>
      <Days first={day(hours[0].time)} last={isOld(last, Date.now()) ? day(last.time) : 'Now'} />
    </section>
  )
}
