import { closed, mustBeOpen, type Feature } from '../open';

const all: Feature[] = ['perps', 'pools', 'pools-put-in', 'yield', 'yield-put-in', 'deposits', 'agent', 'other-chain'];

it('with real money the app offers what the website offers', () => {
  expect(all.filter((feature) => !closed(feature, 'mainnet'))).toEqual(['pools', 'pools-put-in', 'yield', 'deposits', 'other-chain']);
});

it('what is closed says so in one plain sentence, and stays closed for whoever asks', () => {
  for (const feature of ['perps', 'yield-put-in', 'agent'] as const) {
    const why = closed(feature, 'mainnet')!;
    expect(why).toMatch(/^[A-Z][^.!?]*\.$/);
    expect(why).not.toMatch(/mainnet|testnet/i);
    expect(() => mustBeOpen(feature, 'mainnet')).toThrow(why);
  }
});

it('nothing is closed with test money', () => expect(all.filter((feature) => closed(feature, 'testnet'))).toEqual([]));
