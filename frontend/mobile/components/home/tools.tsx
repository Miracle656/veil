import type { ReactNode } from 'react';

import { AgentLimits } from '../agent/AgentLimits';
import { OtherChains } from '../chains/OtherChains';
import type { GroundName } from '../kit';
import { Perps } from '../perps/Perps';
import { Pools } from '../pools/Pools';
import type { Feature } from '../../services/open';
import { Yield } from '../yield/Yield';

/*
 * The five cards of the deck on Home, in order. Whoever builds a tool puts its screen
 * here: one line. Its `Head` has the same title as `name`. A link opens one by its id:
 * `/dashboard?tool=yield`, and `/defi/yield` leads to the same place.
 */

export type ToolId = 'perps' | 'yield' | 'cross-chain' | 'agent-limits' | 'pools';

export type Tool = {
  id: ToolId;
  name: string;
  on: GroundName;
  /** Under the name: what it does, in plain words. */
  line: string;
  /** A line along its top: gold lies on gold. */
  edge?: boolean;
  /** Asked of services/open.ts: closed with real money, the strip says so. */
  feature: Feature;
  screen: () => ReactNode;
};

export const TOOLS: readonly Tool[] = [
  { id: 'perps', name: 'Perps', on: 'gold', edge: true, line: 'Gain or lose as a price moves', feature: 'perps', screen: () => <Perps /> },
  { id: 'yield', name: 'Yield', on: 'teal', line: 'Lend dollars, earn interest', feature: 'yield', screen: () => <Yield /> },
  { id: 'cross-chain', name: 'Other chains', on: 'sand', line: 'Bring USDC into this wallet', feature: 'other-chain', screen: () => <OtherChains /> },
  { id: 'agent-limits', name: 'Agent limits', on: 'lilac', line: 'Your agent pays only shops you pick', feature: 'agent', screen: () => <AgentLimits /> },
  { id: 'pools', name: 'Pools', on: 'ink', line: 'Earn a share of each swap’s fee', feature: 'pools', screen: () => <Pools /> },
];

export const isTool = (id: unknown): id is ToolId => TOOLS.some((tool) => tool.id === id);
