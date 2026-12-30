/** The steps of the v2 wallet's test, how far they have come, and what came of each. */
import { useId } from 'react'

import { TxLink } from '@/components/ui/Job'

import { GROUPS, numberOf, type Result, type StepId } from './steps'

export type StepState = { status: 'running' | 'done' | 'failed'; result?: Result; error?: string }
export type Steps = Partial<Record<StepId, StepState>>

export function StepList({ steps, at, locked, isReady, onLook }: {
  steps: Steps
  /** The step beside this list. */
  at: StepId | null
  /** One is running, so no other can be looked at. */
  locked: boolean
  isReady: (id: StepId) => boolean
  onLook: (id: StepId) => void
}) {
  const id = useId()
  return GROUPS.map((group, g) => (
    <section key={group.title} aria-labelledby={`${id}${g}`}>
      <h2 id={`${id}${g}`} className="veil-h3">{group.title}</h2>
      <ol className="veil-way veil-way--steps" start={numberOf(group.steps[0].id)}>
        {group.steps.map((step) => {
          const state = steps[step.id]
          const status = state?.status ?? 'idle'
          const done = status === 'done' ? state?.result : undefined
          return (
            <li
              key={step.id}
              data-testid={`step-${step.id}`}
              data-status={status}
              data-state={status === 'running' ? 'now' : done && 'done'}
            >
              <span className="veil-way__stop"><b>{numberOf(step.id)}</b></span>
              <div>
                {state || isReady(step.id) ? (
                  <button
                    type="button"
                    aria-label={`Step ${numberOf(step.id)}: ${step.title}`}
                    aria-current={at === step.id ? 'step' : undefined}
                    disabled={locked}
                    onClick={() => onLook(step.id)}
                  >
                    <strong>{step.title}</strong>
                  </button>
                ) : (
                  <strong>{step.title}</strong>
                )}
                {status === 'failed' && <p className="veil-small">It did not work.</p>}
                {done && (
                  <p className="veil-small">
                    {done.said}
                    {done.hash && <> <TxLink hash={done.hash} network="testnet" inline>See it<span className="sr-only"> on Stellar’s ledger</span></TxLink></>}
                  </p>
                )}
              </div>
            </li>
          )
        })}
      </ol>
    </section>
  ))
}
