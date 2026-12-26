/** A payment and the fee beside it are one transaction. The feed keeps both, whichever source comes first. */
import { Keypair } from '@stellar/stellar-sdk';
import { act, draw } from '../../components/kit/testing';

import { hydrateActivityFeed, subscribeActivityFeed, useInitActivityFeed, type TxRecord } from '../activityFeed';
import { VEIL_FEE_ACCOUNT } from '../platformFee';

jest.mock('../wraithBase', () => ({ ...jest.requireActual('../wraithBase'), routedWraithUrl: async (url: string) => url }));
const me = Keypair.random().publicKey();
const bank = Keypair.random().publicKey();
const at = '2026-12-24T00:00:00Z';
const seconds = new Date(at).getTime() / 1000;
const transfer = (id: number, to: string, amount: string) => ({ id, eventType: 'transfer', fromAddress: me, toAddress: to, amount, ledger: 1, ledgerClosedAt: at, txHash: 'h1', contractId: '' });
const Feed = () => {
  useInitActivityFeed(me, 'https://indexer.example');
  return null;
};
const now = () => {
  let rows: TxRecord[] = [];
  subscribeActivityFeed((next) => (rows = next))();
  return rows;
};
const load = async () => {
  const fetching = jest.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, status: 200, json: async () => ({ transfers: [transfer(1, bank, '13700000'), transfer(2, VEIL_FEE_ACCOUNT, '200000')] }) } as Response);
  const tree = draw(<Feed />);
  await act(async () => new Promise((ok) => setTimeout(ok, 5)));
  act(() => tree.unmount());
  fetching.mockRestore();
};
beforeEach(() => act(() => hydrateActivityFeed([])));

it('has the payment and the fee of a transaction that only the indexer knows', async () => {
  await load();
  expect(now().map(({ counterparty, feeFor }) => [counterparty, feeFor])).toEqual([[bank, undefined], [VEIL_FEE_ACCOUNT, { to: bank }]]);
});

it('leaves a transaction as Horizon told it', async () => {
  const row = (id: string, more: Partial<TxRecord>): TxRecord => ({ id, type: 'sent', amount: '1.37', asset: 'USDC', counterparty: bank, timestamp: seconds, hash: 'h1', ...more });
  hydrateActivityFeed([row('1', {}), row('2', { amount: '0.02', counterparty: VEIL_FEE_ACCOUNT })]);
  await load();
  expect(now().map(({ id }) => id)).toEqual(['1', '2']);
});
