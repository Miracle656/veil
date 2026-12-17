'use client'

/**
 * Where the USDC is coming from: the test chains a deposit can start on, in a
 * dialog. Choosing one closes it.
 */

import { useEffect, useRef } from 'react'
import { ArrowUpRight, Check, X } from 'lucide-react'

import { ChainMark } from '@/components/defi/ChainMark'
import { Pending } from '@/components/ui/primitives'
import { SOURCE_CHAINS, type SourceChain } from '@/lib/cctpChains'
import type { DeliveryInfo } from '@/lib/cctpDeposit'

const TRIED = SOURCE_CHAINS.filter((c) => c.tried).map((c) => c.name)

/** Basis points as a percentage: 1.3 is 0.013%. */
const percent = (bps: number) => `${Number((bps / 100).toPrecision(3))}%`

export function ChainPicker({
  open,
  current,
  info,
  onPick,
  onClose,
}: {
  open: boolean
  current: SourceChain
  /** What the delivery server says, for Circle's fee from each chain. Undefined until it has answered. */
  info: DeliveryInfo | null | undefined
  onPick: (chain: SourceChain) => void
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

  const costs = (chain: SourceChain) => {
    if (!chain.fast) return 'No fee'
    if (info === undefined) return <Pending />
    const bps = info?.sources.find((s) => s.domain === chain.domain)?.fastFeeBps
    // With no Fast on offer the transfer is free, and this is how long it takes.
    return typeof bps === 'number' ? `${percent(bps)} fee` : chain.standard
  }

  return (
    <dialog
      ref={dialog}
      className="veil-sheet on-sand"
      aria-labelledby="chains-title"
      onClose={onClose}
      // The content covers the dialog, so a click on the dialog itself was on the backdrop.
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="veil-sheet__body">
        <header>
          <div>
            <h2 id="chains-title" className="veil-h2">
              Where is your USDC?
            </h2>
            <p className="veil-small">Pick the chain your EVM wallet holds it on. These are all test networks.</p>
          </div>
          <button type="button" className="veil-iconbtn" aria-label="Close" onClick={onClose}>
            <X size={18} aria-hidden="true" />
          </button>
        </header>

        <ul className="veil-sheet__list">
          {SOURCE_CHAINS.map((chain) => {
            const chosen = chain.domain === current.domain
            return (
              <li key={chain.domain}>
                <button type="button" aria-current={chosen || undefined} onClick={() => onPick(chain)}>
                  <ChainMark domain={chain.domain} size={30} />
                  <span>
                    <strong>{chain.name}</strong>
                  </span>
                  <span className="is-end">
                    <span>{costs(chain)}</span>
                  </span>
                  <Check size={20} strokeWidth={2.5} aria-hidden="true" className={chosen ? '' : 'invisible'} />
                </button>
              </li>
            )
          })}
        </ul>

        <footer>
          {TRIED.length < SOURCE_CHAINS.length && (
            <p className="veil-small">
              Veil has delivered real transfers from {TRIED.join(', ')}. The others use the same Circle contracts and are
              still to be tested.
            </p>
          )}
          <a href="https://faucet.circle.com" target="_blank" rel="noreferrer" className="veil-link">
            Get test USDC from Circle <ArrowUpRight size={18} aria-hidden="true" />
          </a>
        </footer>
      </div>
    </dialog>
  )
}
