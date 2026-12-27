/**
 * What is said of the network's fee, and the XLM that is looked for before a payment, held
 * against what Stellar's mainnet asked when each step was simulated on 26 December 2026,
 * with keys made for that. A place in a ledger then took 0.00002 XLM from 99 of 100
 * contract calls, of the 0.01 that Veil offers.
 */
import { NETWORKS, clearNetworkOverride, hydrateNetwork, setNetwork } from '../network';
import { MAINNET_FEE_BID } from '../fees';
import { XLM_FOR } from '../feePayerCheck';
import { USUAL_FEE, feeSaid, firstFee } from '../feeSaid';
import { checkFee } from '../../shared/lib/fees';

/** In units of XLM: seven decimals. */
const ASKED = { making: 847_674n, moving: 118_624n, movingToContract: 549_652n };
const FROM_ACCOUNT_TO_CONTRACT = 443_065n;
const TAKEN = 200n;
const OFFERED = BigInt(MAINNET_FEE_BID);

const xlm = (units: bigint) => Number(units) / 1e7;
/** The first figure in some words. */
const figure = (words: string) => Number(/\d[\d.]*/.exec(words)![0]);

beforeAll(() => hydrateNetwork());
beforeEach(() => setNetwork('mainnet'));
afterEach(() => clearNetworkOverride());

it('a payment usually takes less than is said, and not much less', () => {
  for (const [words, asked] of [
    [USUAL_FEE, ASKED.moving],
    [feeSaid({ first: false, toContract: false }), ASKED.moving],
    [feeSaid({ first: false, toContract: true }), ASKED.movingToContract],
    [feeSaid({ first: false, toContract: true }), FROM_ACCOUNT_TO_CONTRACT],
    [feeSaid({ first: null, toContract: false }), ASKED.moving],
    [feeSaid({ first: null, toContract: true }), ASKED.movingToContract],
  ] as const) {
    expect(figure(words)).toBeGreaterThan(xlm(asked + TAKEN));
    expect(figure(words)).toBeLessThan(2 * xlm(asked));
  }
});

it('a wallet’s first payment takes about what is said', () => {
  for (const [words, asked] of [
    [feeSaid({ first: true, toContract: false }), ASKED.making + ASKED.moving],
    [feeSaid({ first: true, toContract: true }), ASKED.making + ASKED.movingToContract],
    [firstFee(), ASKED.making],
    [feeSaid({ first: null, toContract: false }).split(', ')[1], ASKED.making],
  ] as const) {
    expect(figure(words) / xlm(asked)).toBeGreaterThan(1);
    expect(figure(words) / xlm(asked)).toBeLessThan(1.2);
  }
});

it('says the limit that is kept, and none on the test network, which has none', async () => {
  const said = () => [feeSaid({ first: false, toContract: false }), feeSaid({ first: true, toContract: true }), feeSaid({ first: null, toContract: false }), firstFee()];
  const most = /never more than ([\d.]+) XLM/;
  for (const words of said()) {
    const limit = BigInt(Math.round(Number(most.exec(words)![1]) * 1e7));
    expect(() => checkFee(limit, NETWORKS.mainnet.networkPassphrase)).not.toThrow();
    expect(() => checkFee(limit + 1n, NETWORKS.mainnet.networkPassphrase)).toThrow('far more than usual');
  }
  await setNetwork('testnet');
  for (const words of said()) expect(words).not.toMatch(/never/i);
  expect(() => checkFee(10_000_000_000n, NETWORKS.testnet.networkPassphrase)).not.toThrow();
});

it('looks for what each step asks and offers, and about a quarter more', () => {
  for (const step of ['making', 'moving', 'movingToContract'] as const) {
    const has = Number(XLM_FOR[step]) / Number(ASKED[step] + OFFERED);
    expect(has).toBeGreaterThan(1.2);
    expect(has).toBeLessThan(1.4);
  }
  // Turning a coin on asks for nothing but its place in a ledger, beside the 0.5 XLM kept aside.
  expect(XLM_FOR.turningOn).toBe(5_000_000n + OFFERED);
});
