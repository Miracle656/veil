'use client'

/**
 * The perps markets to choose from, in a dialog: each one's price, its change
 * over the day, and how much its pool holds. Choosing one closes it.
 */
import { useEffect, useRef } from 'react'
import { Check, X } from 'lucide-react'

import { Pending } from '@/components/ui/primitives'
import type { PerpsMarket } from '@/lib/perps'
import { PERPS_MARKETS, pairOf, type PerpsMarketInfo } from '@/lib/perpsMarkets'

import { AssetMark } from './AssetMark'
import { change24hText, dollars, signTone, usd } from './ui'

/** What the picker shows of one market. Undefined is still being read, null could not be. */
export interface MarketFigures {
  market: PerpsMarket | null | undefined
  change: number | null | undefined
}

export function MarketPicker({
  open,
  current,
  figures,
  onPick,
  onClose,
}: {
  open: boolean
  current: PerpsMarketInfo
  figures: (market: PerpsMarketInfo) => MarketFigures
  onPick: (market: PerpsMarketInfo) => void
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)

  // showModal, not the open attribute: it keeps the keyboard inside, closes on
  // Escape, and gives the focus back when it is done.
  useEffect(() => {
    const el = dialog.current
    if (!el || el.open === open) return
    if (!open) return el.close()
    el.showModal()
    el.querySelector<HTMLElement>('[aria-current]')?.focus()
  }, [open])

  return (
    <dialog
      ref={dialog}
      className="veil-sheet veil-markets"
      aria-labelledby="markets-title"
      onClose={onClose}
      // The content covers the dialog, so a click on the dialog itself was on the backdrop.
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="veil-sheet__body">
        <header>
          <div>
            <h2 id="markets-title">Markets</h2>
            <p>Each is priced by three oracles and settled in USDC on Stellar.</p>
          </div>
          <button type="button" className="veil-sheet__close" aria-label="Close" onClick={onClose}>
            <X size={18} aria-hidden="true" />
          </button>
        </header>

        <ul>
          {PERPS_MARKETS.map((info) => {
            const chosen = info.slug === current.slug
            const { market, change } = figures(info)
            const price = market?.price ?? null
            return (
              <li key={info.slug}>
                <button type="button" aria-current={chosen || undefined} onClick={() => onPick(info)}>
                  <span className="veil-sheet__mark">
                    <AssetMark code={info.code} size={38} />
                    {chosen && (
                      <i>
                        <Check size={11} strokeWidth={3.2} aria-hidden="true" />
                      </i>
                    )}
                  </span>
                  <span className="veil-markets__name">
                    <strong>{pairOf(info)}</strong>
                    <span>{info.name}</span>
                  </span>
                  <span className="veil-markets__price">
                    <strong>
                      {price !== null ? usd(price, info.digits) : market === undefined ? <Pending /> : market ? 'Paused' : '—'}
                    </strong>
                    <span className={change == null ? undefined : signTone(change)}>
                      {change === undefined ? <Pending /> : change === null ? '—' : change24hText(change)}
                    </span>
                  </span>
                  <span className="veil-markets__pool">
                    <span>Pool</span>
                    <strong>{market ? dollars(market.pool) : market === undefined ? <Pending /> : '—'}</strong>
                  </span>
                </button>
              </li>
            )
          })}
        </ul>

        <footer>
          <p>On testnet, with test money. The change is over 24 hours.</p>
        </footer>
      </div>
    </dialog>
  )
}
