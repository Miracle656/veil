/** The Services page names only what can be done on the network that is chosen. */
import fs from 'node:fs';
import path from 'node:path';

import { NOT_IN_APP } from '../notInApp';
import { SERVICES, servicesOn } from '../services';

const ids = (network: 'testnet' | 'mainnet', ready: boolean) => servicesOn(network, ready).map(({ id }) => id);

it('on the test network: a swap and a money link', () => {
  expect(ids('testnet', true)).toEqual(['swap', 'link']);
  expect(ids('testnet', false)).toEqual(['swap', 'link']);
});

it('with real money: everything, and what is ordered from the naira server only while that answers', () => {
  expect(ids('mainnet', true)).toEqual(['swap', 'link', 'name', 'airtime', 'buy', 'cash-out']);
  // Airtime is paid from this wallet. Buying and cashing out come and go together.
  expect(ids('mainnet', false)).toEqual(['swap', 'link', 'name', 'airtime']);
});

it('leads to a screen that is there, for each', () => {
  for (const { route } of SERVICES) {
    const bare = route.split('?')[0];
    expect(fs.existsSync(path.join(__dirname, '../../app', `${bare}.tsx`))).toBe(true);
    expect(NOT_IN_APP[bare]).toBeUndefined();
  }
});

it('does not list bills that cannot be paid', () => {
  const named = SERVICES.map(({ id, name }) => `${id} ${name}`.toLowerCase()).join(' ');
  for (const gone of ['data', 'power', 'electric', 'tv', 'bills', 'betting']) expect(named).not.toContain(gone);
});
