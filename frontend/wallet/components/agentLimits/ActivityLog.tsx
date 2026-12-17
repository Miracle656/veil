/**
 * What happened on Agent limits, newest first, with the transaction behind
 * each thing that reached the network.
 */
import { Check, ShieldX, TriangleAlert } from 'lucide-react'
import type { ReactNode } from 'react'

import { explorer, panel, shortAddress } from '@/components/defi/screen'

import { heading, hint } from './ui'

/** A transaction to show: its hash, its fee and who paid it. */
export type Proof = { hash: string; feeXlm: number | null; byVeil: boolean; x402?: boolean }
export type Entry = {
  id: number
  who: 'You' | 'Agent'
  text: string
  /** Refused is the wallet saying no, as it should. Failed is anything that went wrong. */
  tone: 'done' | 'refused' | 'failed'
  /** The shop it concerns, by address, or OWN_LIST. */
  about?: string
  proof?: Proof
}
/** What the agent was about when it tried to change the list itself. */
export const OWN_LIST = 'own-list'

const ICON = { done: Check, refused: ShieldX, failed: TriangleAlert } as const

/** One outcome in words, with its mark: gone through, refused by the wallet, or gone wrong. */
export function Outcome({ entry, children }: { entry: Entry; children?: ReactNode }) {
  const Icon = ICON[entry.tone]
  return (
    <span className="veil-agent-outcome" data-tone={entry.tone}>
      <Icon size={15} strokeWidth={2.1} aria-hidden="true" />
      <span className="min-w-0">
        {children}
        {entry.tone === 'refused' && <b>Refused by the wallet. </b>}
        {entry.text}
      </span>
    </span>
  )
}

function ProofLine({ proof }: { proof: Proof }) {
  return (
    <span className={`${hint} pl-[25px] lg:pl-0 lg:text-right lg:shrink-0`}>
      <a href={explorer('tx', proof.hash)} target="_blank" rel="noreferrer" className="font-mono text-gold hover:underline">
        {shortAddress(proof.hash)}
      </a>
      {proof.feeXlm === null ? ' · fee' : ` · fee ${proof.feeXlm.toFixed(4)} XLM`}, paid by{' '}
      {proof.byVeil ? 'Veil' : 'the test account'}
      {proof.x402 && ' · x402'}
    </span>
  )
}

export function ActivityLog({ log }: { log: Entry[] }) {
  return (
    <section aria-label="What happened" data-area="log" className={`${panel} px-5 py-4`}>
      <h2 className={heading}>What happened</h2>
      {/* Always here, so a screen reader hears each line as it is added. */}
      <div role="log" aria-label="What happened">
        {log.length === 0 ? (
          <p className="py-6 text-center text-[13px] text-white/45">
            Nothing yet. Each step shows here, with its transaction on testnet.
          </p>
        ) : (
          <ol className="mt-1" data-testid="log">
            {log.map((entry) => (
              <li
                key={entry.id}
                data-tone={entry.tone}
                className="flex flex-col gap-1 py-3 border-b border-[rgba(255,255,255,0.06)] last:border-b-0 lg:flex-row lg:items-start lg:justify-between lg:gap-6"
              >
                <Outcome entry={entry}>
                  <span className={entry.who === 'Agent' ? 'text-lilac' : 'text-white/55'}>{entry.who}: </span>
                </Outcome>
                {entry.proof && <ProofLine proof={entry.proof} />}
              </li>
            ))}
          </ol>
        )}
      </div>
    </section>
  )
}
