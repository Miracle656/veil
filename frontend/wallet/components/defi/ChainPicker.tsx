'use client'

/**
 * Where the USDC is coming from: the chains it is given, in a dialog. Choosing
 * one closes it. On mainnet the chains that are not open yet stand below them,
 * greyed, as plain words: there is nothing there to press or to focus.
 */

import { ArrowUpRight, Check } from 'lucide-react'

import { ChainMark, Soon } from '@/components/defi/ChainMark'
import { Sheet } from '@/components/ui/Sheet'
import { Pending } from '@/components/ui/primitives'
import { notOpenYet, type CctpNetwork, type SourceChain } from '@/lib/cctpChains'
import type { DeliveryInfo } from '@/lib/cctpDeposit'
import { listed } from '@/lib/perpsMarkets'

/** Basis points as a percentage: 1.3 is 0.013%. */
const percent = (bps: number) => `${Number((bps / 100).toPrecision(3))}%`

export function ChainPicker({
  open,
  chains,
  current,
  info,
  network = 'testnet',
  onPick,
  onClose,
}: {
  open: boolean
  /** The chains a deposit can come from now: on mainnet, those Veil's server lists. */
  chains: readonly SourceChain[]
  current: SourceChain
  /** What the delivery server says, for Circle's fee from each chain. Undefined until it has answered. */
  info: DeliveryInfo | null | undefined
  /** The Stellar network the USDC goes to. On mainnet it is real USDC. */
  network?: CctpNetwork
  onPick: (chain: SourceChain) => void
  onClose: () => void
}) {
  const tried = chains.filter((c) => c.tried).map((c) => c.name)
  const untried = chains.filter((c) => !c.tried).map((c) => c.name)
  const mainnet = network === 'mainnet'
  // Until Veil's server has answered, nobody knows which chains are not open.
  const soon = mainnet && info ? notOpenYet(chains) : []

  const costs = (chain: SourceChain) => {
    if (!chain.fast) return 'No fee'
    if (info === undefined) return <Pending />
    const bps = info?.sources.find((s) => s.domain === chain.domain)?.fastFeeBps
    // With no Fast on offer the transfer is free, and this is how long it takes.
    return typeof bps === 'number' ? `${percent(bps)} fee` : chain.standard
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Where is your USDC?"
      lead={
        mainnet
          ? 'Pick the chain your EVM wallet holds it on. This is real USDC.'
          : 'Pick the chain your EVM wallet holds it on. These are all test networks.'
      }
    >
      <ul className="veil-sheet__list">
        {chains.map((chain) => {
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
        {soon.map((chain) => (
          <li key={chain.domain} className="is-soon">
            <ChainMark domain={chain.domain} size={30} />
            <strong>{chain.name}</strong>
            <span className="is-end">
              <Soon />
            </span>
          </li>
        ))}
      </ul>

      {mainnet ? (
        untried.length > 0 && (
          <footer>
            <p className="veil-small">Veil has not delivered a transfer from {listed(untried, 'or')} yet.</p>
          </footer>
        )
      ) : (
        <footer>
          {tried.length < chains.length && (
            <p className="veil-small">
              Veil has delivered real transfers from {tried.join(', ')}. The others use the same Circle contracts and are
              still to be tested.
            </p>
          )}
          <a href="https://faucet.circle.com" target="_blank" rel="noreferrer" className="veil-link">
            Get test USDC from Circle <ArrowUpRight size={18} aria-hidden="true" />
          </a>
        </footer>
      )}
    </Sheet>
  )
}
