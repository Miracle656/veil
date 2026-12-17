/**
 * The Agent limits screen's top line: what it is for, and the test wallet's
 * and the agent's figures now.
 */
import { Stat, explorer, panel, shortAddress } from '@/components/defi/screen'
import { Pending, Tag } from '@/components/ui/primitives'

export type AgentKey = { limitXlm: number; removed: boolean }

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
    <header className={`${panel} px-4 py-3 lg:px-5 flex flex-col gap-3 xl:flex-row xl:items-center xl:gap-8`}>
      <div className="shrink-0">
        <div className="flex items-center gap-2">
          <h1 className="text-[17px] font-semibold text-off-white">Agent limits</h1>
          <Tag tone="teal">Testnet</Tag>
        </div>
        <p className="text-[11px] text-white/40">An agent that pays only where you say</p>
      </div>

      <div className="grid grid-cols-3 gap-x-4 gap-y-2.5 md:flex md:flex-wrap md:gap-x-7 md:gap-y-2">
        <Stat label="Test wallet">
          {wallet ? (
            <a href={explorer('contract', wallet)} target="_blank" rel="noreferrer" className="text-gold hover:underline">
              {shortAddress(wallet)}
            </a>
          ) : (
            'Not made yet'
          )}
        </Stat>
        <Stat label="Balance">{!wallet || balance === undefined ? '—' : balance === null ? <Pending /> : `${balance} XLM`}</Stat>
        <Stat label="Agent’s key">
          {!agentKey ? (
            'None yet'
          ) : agentKey.removed ? (
            <span className="text-gold">Taken away</span>
          ) : (
            <span className="text-teal">Active</span>
          )}
        </Stat>
        <Stat label="Daily limit">{agentKey ? `${agentKey.limitXlm} XLM` : '—'}</Stat>
        <Stat label="Spent by the agent">{agentKey && spent !== null ? `${spent} XLM` : '—'}</Stat>
        <Stat label="Network fees">{veilPays === null ? '—' : veilPays ? 'Paid by Veil' : 'Paid by a test account'}</Stat>
      </div>
    </header>
  )
}
