import { Keypair, StrKey } from '@stellar/stellar-sdk';

import type { TxRecord } from '../activityFeed';
import { amountWords, byDay, dayWords, NO_NAMES, saysOf, whenWords, type Names } from '../activityWords';
import { PERPS_MARKETS } from '../../shared/lib/perpsMarkets';
import { BLEND_LENDING_POOLS_TESTNET } from '../../shared/lib/yield/testnet';
import { CCTP_STELLAR_TESTNET } from '../../shared/lib/cctp';

const ada = Keypair.random().publicKey();
const mine = Keypair.random().publicKey();
const contract = StrKey.encodeContract(Buffer.alloc(32, 7));
const tx = (more: Partial<TxRecord>): TxRecord => ({ id: '1', type: 'received', amount: '5', asset: 'XLM', counterparty: ada, timestamp: 1, ...more });
const names: Names = { ...NO_NAMES, numbered: new Map([['7', 'Kemi']]), people: new Map([[ada, 'Ada']]), own: { wallet: contract, account: mine }, cashedOutTo: new Set(['GBANK']) };
const say = (more: Partial<TxRecord>, network: 'testnet' | 'mainnet' = 'testnet', known?: string) => saysOf(tx(more), names, network, known);

describe('what a row says', () => {
  it('names the person whose deposit address was paid, whoever paid it', () => {
    expect(say({ numbered: '7' })).toMatchObject({ kind: 'Received', name: 'Kemi paid you', about: 'Their own deposit address', sum: '+5', unit: 'XLM', gain: true });
    // A number that is on no list is nobody's.
    expect(say({ numbered: '8' }).name).toBe('Ada paid you');
  });

  it('names a contact, a name from the directory, and otherwise the address', () => {
    expect(say({ type: 'sent', amount: '25' })).toMatchObject({ kind: 'Sent', name: 'Sent to Ada', sum: '−25', gain: false, who: { label: 'To', address: ada } });
    expect(say({ type: 'received' }).name).toBe('Ada paid you');
    const other = Keypair.random().publicKey();
    const shortly = `${other.slice(0, 4)}…${other.slice(-4)}`;
    expect(say({ counterparty: other, type: 'sent' })).toMatchObject({ name: 'Sent', about: `To ${shortly}` });
    expect(say({ counterparty: other })).toMatchObject({ name: 'Received', about: `From ${shortly}` });
    expect(say({ counterparty: other, type: 'sent' }, 'testnet', 'bola.veil').name).toBe('Sent to bola.veil');
  });

  it('knows what the DeFi tools did, and does not call them payments', () => {
    const [pool] = BLEND_LENDING_POOLS_TESTNET;
    expect(say({ type: 'sent', counterparty: pool.id, amount: '4', asset: 'USDC' })).toMatchObject({ kind: 'DeFi', name: 'Put into Yield', about: pool.name, sum: '−4.00', unit: 'USDC' });
    expect(say({ counterparty: pool.id, amount: '4.0123', asset: 'USDC' })).toMatchObject({ name: 'Took out of Yield', sum: '+4.0123', gain: true });
    expect(say({ type: 'sent', counterparty: PERPS_MARKETS[0].contract })).toMatchObject({ kind: 'DeFi', name: 'Put into Perps', about: 'XLM-USD' });
    expect(say({ counterparty: CCTP_STELLAR_TESTNET.forwarder, asset: 'USDC', amount: '15' })).toMatchObject({ kind: 'DeFi', name: 'Brought in', about: 'From another chain', sum: '+15.00' });
    // The test network's contracts mean nothing on mainnet.
    expect(say({ type: 'sent', counterparty: pool.id }, 'mainnet').kind).toBe('Sent');
  });

  it('tells the sum of the coin whose page it stands on', () => {
    const pool = tx({ type: 'sent', pool: 'in', amount: '1', asset: 'XLM', destAmount: '1.97', destAsset: 'USDC' });
    expect(saysOf(pool, names, 'testnet', null, 'XLM')).toMatchObject({ sum: '−1', unit: 'XLM', other: { value: '1.97 USDC' } });
    expect(saysOf(pool, names, 'testnet', null, 'USDC')).toMatchObject({ sum: '−1.97', unit: 'USDC', other: { value: '1 XLM' } });
    const swap = tx({ type: 'swapped', amount: '5', asset: 'XLM', destAmount: '9.57', destAsset: 'USDC' });
    expect(saysOf(swap, names, 'testnet', null, 'XLM')).toMatchObject({ sum: '−5', unit: 'XLM', gain: false, other: { name: 'You got', value: '9.57 USDC' } });
    expect(saysOf(swap, names, 'testnet', null, 'USDC')).toMatchObject({ sum: '+9.57', unit: 'USDC', gain: true });
  });

  it('shows the dollars of a pool, and keeps the other half', () => {
    expect(say({ type: 'received', pool: 'out', amount: '1', asset: 'XLM', destAmount: '1.97', destAsset: 'USDC', counterparty: 'abc' })).toMatchObject({
      kind: 'DeFi', name: 'Took out of a pool', about: 'XLM and USDC', sum: '+1.97', unit: 'USDC', other: { name: 'And', value: '1 XLM' },
    });
  });

  it('says both sides of a swap', () => {
    expect(say({ type: 'swapped', amount: '25', asset: 'XLM', destAmount: '3.01', destAsset: 'USDC' })).toMatchObject({
      kind: 'Swap', name: 'Swapped', about: 'XLM to USDC', sum: '+3.01', unit: 'USDC', other: { name: 'You gave', value: '25 XLM' },
    });
  });

  it('does not call it sent when the money only changed its place', () => {
    expect(say({ type: 'sent', counterparty: mine })).toMatchObject({ kind: 'Moved', name: 'Moved', about: 'To your spending account', sum: '5' });
  });

  it('names a cash-out, the faucet, and an amount too small to read', () => {
    expect(say({ type: 'sent', counterparty: 'GBANK' })).toMatchObject({ name: 'Cashed out', about: 'To a bank account' });
    const faucet = ['GAIH3ULLFQ4DGSECF2AR555KZ4KN', 'DGEKN4AFI4SU2M7B43MGK3QJZNSR'].join('');
    expect(say({ counterparty: faucet, amount: '10,000' })).toMatchObject({ name: 'Received', about: 'From the test faucet', sum: '+10,000' });
    expect(say({ counterparty: faucet }, 'mainnet').about).not.toContain('faucet');
    expect(say({ amount: '0', isDust: true }).sum).toBe('< 0.0001');
  });

  it('gives cents to dollars and leaves the rest', () => {
    expect([amountWords('4', 'USDC'), amountWords('4.5', 'USDC'), amountWords('1,000', 'EURC'), amountWords('4.0123', 'USDC'), amountWords('10,000', 'XLM')]).toEqual(['4.00', '4.50', '1,000.00', '4.0123', '10,000']);
  });
});

describe('when', () => {
  const now = new Date(2026, 11, 24, 17, 21);
  const at = (...parts: [number, number, number, number?, number?]) => new Date(...parts).getTime() / 1000;
  it('speaks as people do', () => {
    expect([dayWords(at(2026, 11, 24, 9), now), dayWords(at(2026, 11, 23, 23), now), dayWords(at(2026, 11, 21), now), dayWords(at(2025, 11, 21), now)]).toEqual(['Today', 'Yesterday', '21 December', '21 December 2025']);
    expect(whenWords(at(2026, 11, 24, 17, 6), true, now)).toBe('5:06 PM');
    expect(whenWords(at(2026, 11, 21, 17, 6), true, now)).toBe('21 Dec');
    expect(whenWords(0)).toBe('');
  });
  it('puts the rows under their days', () => {
    const rows = [at(2026, 11, 24, 9), at(2026, 11, 24, 8), at(2026, 11, 20)];
    expect(byDay(rows, (row) => row, now).map(({ day, rows: r }) => [day, r.length])).toEqual([['Today', 2], ['20 December', 1]]);
  });
});
