'use client'

/** The coins in the spending account, beside the swap (app/swap/page.tsx). Pressing one pays with it. */
import type { ReactNode } from 'react'

import { shortIssuer } from '@/components/AssetMenu'
import { Pending, PendingRows, TokenIcon } from '@/components/ui/primitives'
import { getRegisteredAsset } from '@/lib/assets'
import { formatHeld } from '@/lib/formatTxAmount'

export interface Held {
  key: string
  code: string
  issuer: string | null
  balance: string
  /** Why it cannot be swapped, when it cannot. */
  shut?: string
}

export function YouHave({ title, coins, reading, picked, onPick }: {
  title: string
  coins: Held[]
  /** They are being read, for the first time when there are none here yet. */
  reading: boolean
  /** The one that is paid with. */
  picked: string | null
  /** Left out where nothing is chosen any more. */
  onPick?: (key: string) => void
}) {
  // XLM pays every fee, so it comes first. The rest keep the ledger's order.
  const rows = [...coins].sort((a, b) => Number(b.issuer === null) - Number(a.issuer === null))
  return (
    <section aria-labelledby="swap-have" className="veil-youhave">
      <h2 id="swap-have" className="veil-h3">{title}</h2>
      {coins.length === 0 && reading ? (
        <PendingRows count={2} className="" icon={36} />
      ) : (
        <ul className="veil-list mt-2 list-none">
          {rows.map(({ key, code, issuer, balance, shut }) => {
            const known = getRegisteredAsset(code, issuer)
            const row: ReactNode = (
              <>
                <TokenIcon code={code} size={36} alt="" verified={!issuer || known !== null} />
                <span className="veil-words">
                  <strong>{code}</strong>
                  <small>{shut ?? (issuer ? known?.name ?? `Not checked by Veil, ${shortIssuer(issuer)}` : 'Stellar Lumens')}</small>
                </span>
                <span className="veil-youhave__sum">{reading ? <Pending /> : formatHeld(balance)}</span>
              </>
            )
            return (
              <li key={key}>
                {onPick && !shut && parseFloat(balance) > 0 ? (
                  <button type="button" className="veil-row" aria-pressed={key === picked} onClick={() => onPick(key)}>
                    <span className="sr-only">Pay with</span>
                    {row}
                  </button>
                ) : (
                  <div className="veil-row">{row}</div>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
