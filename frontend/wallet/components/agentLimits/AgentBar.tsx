/**
 * The Agent limits screen's top: what it is for, the steps, the last of which
 * leads to the shopping once the agent has its key, and the test wallet's and the agent's figures once there are any.
 */
import { ArrowDown, Check } from 'lucide-react'

import { Stat, shortAddress } from '@/components/defi/screen'
import { ShowAround } from '@/components/tour/ShowAround'
import { PageHeader, Pending } from '@/components/ui/primitives'

import { onTestnet } from './ui'

export type AgentKey = { limitXlm: number; removed: boolean }

/** Where the agent shops: the last step leads there. */
export const SHOPPING_ID = 'let-it-shop'

const STEPS = ['A test wallet', 'The agent’s key', 'Let it shop'] as const

function Steps({ at }: { at: number }) {
  return (
    <ol className="veil-steps" aria-label="Steps">
      {STEPS.map((name, i) => (
        <li key={name} data-state={i < at ? 'done' : i === at ? 'now' : 'next'} aria-current={i === at ? 'step' : undefined}>
          {i < at ? <Check size={18} strokeWidth={2.5} aria-label="Done" /> : <span>{i + 1}</span>}
          {i === 2 && at === 2 ? (
            <a href={`#${SHOPPING_ID}`}>
              {name} <ArrowDown size={16} strokeWidth={2.5} aria-hidden="true" />
            </a>
          ) : (
            name
          )}
        </li>
      ))}
    </ol>
  )
}

export function AgentBar({
  wallet,
  balance,
  agentKey,
  spent,
  veilPays,
}: {
  wallet: string | null
  /** The test wallet's XLM: null while it is read, undefined when it could not be. */
  balance: number | null | undefined
  agentKey: AgentKey | null
  /** What the agent has paid the shops, in XLM: null when it is not known. */
  spent: number | null
  /** Who pays the network's fees: null before the visit has started. */
  veilPays: boolean | null
}) {
  return (
    <div className="veil-agent__top">
      <PageHeader
        title="Agent limits"
        lead="On testnet, with test money and three test shops."
        action={<ShowAround place="agent-limits" />}
      />

      {!agentKey?.removed && <Steps at={agentKey ? 2 : wallet ? 1 : 0} />}

      {wallet && (
        <dl className="veil-stats">
          <Stat label="Test wallet">
            <a href={onTestnet('contract', wallet)} target="_blank" rel="noreferrer" className="veil-inline veil-mono">
              {shortAddress(wallet)}
            </a>
          </Stat>
          <Stat label="Balance">{balance === undefined ? '—' : balance === null ? <Pending /> : `${balance} XLM`}</Stat>
          <Stat label="Agent’s key">{!agentKey ? 'None yet' : agentKey.removed ? 'Taken away' : 'Active'}</Stat>
          <Stat label="Daily limit">{agentKey ? `${agentKey.limitXlm} XLM` : '—'}</Stat>
          <Stat label="Spent by the agent">{agentKey && spent !== null ? `${spent} XLM` : '—'}</Stat>
          <Stat label="Network fees">{veilPays === null ? '—' : veilPays ? 'Paid by Veil' : 'Paid by a test account'}</Stat>
        </dl>
      )}
    </div>
  )
}
