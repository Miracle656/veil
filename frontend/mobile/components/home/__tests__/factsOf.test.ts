import 'react-native-gesture-handler/jestSetup';

import { closed } from '../../../services/open';
import { factsOf, TEST_ONLY } from '../useFacts';

// The screens of the tools are not needed to know what stands on their strips.
jest.mock('../tools', () => ({
  TOOLS: [
    ['perps', 'perps'],
    ['yield', 'yield'],
    ['cross-chain', 'other-chain'],
    ['agent-limits', 'agent'],
    ['pools', 'pools'],
  ].map(([id, feature]) => ({ id, feature })),
}));
jest.mock('../../agent/visit', () => ({ useAgentFact: () => undefined }));

const on = (network: 'testnet' | 'mainnet') => (id: string) => !closed(({ 'cross-chain': 'other-chain', 'agent-limits': 'agent' }[id] ?? id) as never, network);
const now = { lent: { places: [{ held: 40_000_000n }] } as never, agent: '2 of 4 XLM left' };

it('says what is yours, and leaves the end of a strip empty when it was not read', () => {
  expect(factsOf(now, on('testnet'), false)).toEqual({ perps: 'Up to 10x', yield: '4.00 USDC lent out', 'cross-chain': '9 chains', 'agent-limits': '2 of 4 XLM left', pools: undefined });
});

it('puts dots with the eye closed where there is something, and keeps the fixed facts', () => {
  expect(factsOf(now, on('testnet'), true)).toEqual({ perps: 'Up to 10x', yield: '••', 'cross-chain': '9 chains', 'agent-limits': '••', pools: undefined });
});

it('promises nothing with real money that works with test money only', () => {
  expect(factsOf(now, on('mainnet'), false)).toEqual({ perps: TEST_ONLY, yield: '4.00 USDC lent out', 'cross-chain': TEST_ONLY, 'agent-limits': TEST_ONLY, pools: undefined });
});
