/**
 * What happened on Agent limits, newest first, with the transaction behind
 * each thing that reached the network.
 */
import { Check, ShieldX, TriangleAlert } from 'lucide-react'
import type { ReactNode } from 'react'

import { shortAddress } from '@/components/defi/screen'
import { TestFeesNote } from '@/components/ui/TestFeesNote'

import { onTestnet } from './ui'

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
  /** Behind a refusal: the contract that raised the error, what it is to the wallet, and its number. */
  refused?: { code: number; part: 'list' | 'daily limit' | 'wallet'; address: string }
}
/** What the agent was about when it tried to change the list itself. */
export const OWN_LIST = 'own-list'

const ICON = { done: Check, refused: ShieldX, failed: TriangleAlert } as const

/** One outcome in words, with its mark: gone through, refused by the wallet, or gone wrong. */
export function Outcome({ entry, children }: { entry: Entry; children?: ReactNode }) {
  const Icon = ICON[entry.tone]
  return (
    <span className="veil-outcome" data-tone={entry.tone}>
      <Icon size={18} strokeWidth={2} aria-hidden="true" />
      <span className="min-w-0">
        {children}
        {entry.tone === 'refused' && <b>Refused by the wallet. </b>}
        {entry.text}
        {entry.refused && (
          <small className="veil-outcome__why">
            Its{' '}
            <a href={onTestnet('contract', entry.refused.address)} target="_blank" rel="noreferrer" className="veil-inline">
              {entry.refused.part === 'wallet' ? 'contract' : `${entry.refused.part} contract`}
            </a>{' '}
            said no in a dry run, with error {entry.refused.code}. Nothing was sent, so there is nothing on chain.
          </small>
        )}
      </span>
    </span>
  )
}

function ProofLine({ proof }: { proof: Proof }) {
  return (
    <span className="veil-log__proof">
      <a href={onTestnet('tx', proof.hash)} target="_blank" rel="noreferrer" className="veil-inline veil-mono">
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
    <section aria-label="What happened" data-area="log">
      <h2 className="veil-h2">What happened</h2>
      {log.some(({ proof }) => proof && proof.feeXlm !== null) && <TestFeesNote className="veil-small mt-2" />}
      {/* Always here, so a screen reader hears each line as it is added. */}
      <div role="log" aria-label="What happened">
        {log.length === 0 ? (
          <p className="veil-text mt-3">Nothing yet. Each step shows here, with its transaction on testnet.</p>
        ) : (
          <ol className="veil-log" data-testid="log">
            {log.map((entry) => (
              <li key={entry.id} data-tone={entry.tone}>
                <Outcome entry={entry}>
                  <span className={entry.who === 'Agent' ? 'text-lilac' : 'text-muted'}>{entry.who}: </span>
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
