import { useCallback, useEffect, useRef, useState } from 'react';

import { useNetwork } from '../../hooks/useNetwork';
import { CHAINS, MOST_LEVERAGE, money, perpsFact, poolsFact, readToUse, yieldFact } from '../../services/facts';
import { readLentBefore } from '../../services/lentBefore';
import { closed } from '../../services/open';
import { readTrader } from '../../services/perps';
import { readPools } from '../../services/pools';
import { useRead } from '../../services/useRead';
import { readYield } from '../../services/yield';
import { useAgentFact } from '../agent/visit';
import { TOOLS, type ToolId } from './tools';

export type Facts = { tools: Partial<Record<ToolId, string>>; toUse: string | null };

const EVERY = 60_000;
/** What stands at the end of a strip that is closed with real money. */
export const TEST_ONLY = 'With test money';

/**
 * What is yours in each tool, for the deck: read when DeFi is first shown, once a
 * minute there, and again when a card is put back. What was not read is not said.
 */
export function useFacts(on: boolean, hidden: boolean, away: boolean): Facts {
  const { networkName } = useNetwork();
  const open = useCallback((id: ToolId) => !closed(TOOLS.find((tool) => tool.id === id)!.feature, networkName), [networkName]);
  // Once DeFi was shown, what was read stays, so the strips have their words at once when somebody comes back to it.
  const [shown, setShown] = useState(on);
  if (on && !shown) setShown(true);
  const how = { every: EVERY, pause: away || !on };
  const trader = useRead(shown && open('perps') ? readTrader : null, how);
  const lent = useRead(shown && open('yield') ? readYield : null, how);
  const before = useRead(shown && open('yield') ? readLentBefore : null, how);
  const pools = useRead(shown && open('pools') ? readPools : null, how);
  const usable = useRead(shown ? readToUse : null, how);
  const agent = useAgentFact();

  const again = useRef<() => void>(() => undefined);
  useEffect(() => {
    again.current = () => [trader, lent, before, pools, usable].forEach((one) => one.again());
  });
  const was = useRef(away);
  useEffect(() => {
    if (was.current && !away) again.current();
    was.current = away;
  }, [away]);

  const known = <T,>(read: { is: string; value?: T }): T | undefined => (read.is === 'ready' ? read.value : undefined);
  const has = known(usable);
  return {
    tools: factsOf({ trader: known(trader), lent: known(lent), before: known(before), pools: known(pools), agent }, open, hidden),
    toUse: has == null ? null : `${hidden ? '••' : money(has)} USDC to use`,
  };
}

/** The end of each strip. With the eye closed: dots where there is something, and the fixed facts as they are. */
export function factsOf(
  now: { trader?: Awaited<ReturnType<typeof readTrader>>; lent?: Awaited<ReturnType<typeof readYield>>; before?: Awaited<ReturnType<typeof readLentBefore>>; pools?: Awaited<ReturnType<typeof readPools>>; agent?: string },
  open: (id: ToolId) => boolean,
  hidden: boolean,
): Partial<Record<ToolId, string>> {
  const mine = (words: string | undefined) => (words && hidden ? '••' : words);
  const perps = perpsFact(now.trader);
  const facts: Partial<Record<ToolId, string>> = {
    perps: perps === MOST_LEVERAGE ? perps : mine(perps),
    yield: mine(yieldFact(now.lent, now.before)),
    'cross-chain': CHAINS,
    'agent-limits': mine(now.agent),
    pools: mine(poolsFact(now.pools)),
  };
  return Object.fromEntries(TOOLS.map(({ id }) => [id, open(id) ? facts[id] : TEST_ONLY]));
}
