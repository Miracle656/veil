/** A payment request that opens the app, through the router the app has: what it asks for reaches Send as it was written. */
import { useLocalSearchParams } from 'expo-router';
import { ExpoRoot } from 'expo-router/build/ExpoRoot';
import { inMemoryContext } from 'expo-router/build/testing-library/context-stubs';
import { Account, Keypair, MuxedAccount, Networks } from '@stellar/stellar-sdk';

import { act } from '../components/kit/testing';

jest.mock('../lib/passkey', () => ({ requirePasskey: async () => {}, assertWithPrf: jest.fn() }));

import Pay from '../app/pay';
import { carried, resolveDeepLink } from '../lib/deepLinks';
import { hydrateNetwork } from '../lib/network';
import { readTo } from '../services/send';

const other = Keypair.random().publicKey();
const HASH = Buffer.from('fb'.repeat(32), 'hex').toString('base64');

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { create } = require('react-test-renderer') as { create: (element: unknown) => { unmount: () => void } };

let got: Record<string, string> | null;
function Send() {
  got = Object.fromEntries(Object.entries(useLocalSearchParams<Record<string, string>>()).map(([name, value]) => [name, carried(value)]));
  return null;
}
/** What Send is opened with, for a link that opened the app. */
const follow = async (url: string): Promise<Record<string, string>> => {
  got = null;
  let tree!: ReturnType<typeof create>;
  const context = inMemoryContext({ index: () => null, pay: Pay, send: Send });
  await act(async () => {
    tree = create(<ExpoRoot context={context as never} location={new URL(resolveDeepLink(url), 'https://veil.test') as never} />);
  });
  await act(async () => new Promise((ok) => setTimeout(ok, 20)));
  await act(async () => tree.unmount());
  expect(got).not.toBeNull();
  return got!;
};

beforeAll(() => hydrateNetwork());

it('one of SEP-7 goes to Send whole, so that Send refuses it whole', async () => {
  const uri = `web+stellar:pay?destination=${other}&amount=3&network_passphrase=Public%20Global%20Stellar%20Network%20%3B%20September%202015`;
  expect(await follow(uri)).toEqual({ link: uri });
});

it('a link of ours keeps the network it names', async () => {
  for (const url of [`https://app.useveilapp.xyz/pay?to=${other}&amount=3&network=mainnet`, `veil://pay?to=${other}&amount=3&n=mainnet`, `veil://send?to=${other}&amount=3&network=mainnet`]) {
    const { network, n, ...rest } = await follow(url);
    expect(network ?? n).toBe('mainnet');
    expect(rest).toEqual({ to: other, amount: '3' });
  }
});

describe.each(['INV77', 'INV&77', 'Order #12', 'A+B', '50%25', '100%', 'a%2Bb', 'hex-41', 'Ade, 5€'])('the memo %s', (memo) => {
  it('of a SEP-7 request that opened the app is the one that would be scanned', async () => {
    const uri = `web+stellar:pay?destination=${other}&amount=3&memo=${encodeURIComponent(memo)}&network_passphrase=${encodeURIComponent(Networks.TESTNET)}`;
    const scanned = await readTo(uri);
    expect(scanned).toMatchObject({ is: 'ready', asked: { amount: '3', memo: { text: memo } } });
    expect(await readTo((await follow(uri)).link)).toEqual(scanned);
  });

  it('of a link of ours arrives as it was written', async () => {
    for (const start of ['https://app.useveilapp.xyz/pay', 'veil://pay', 'veil://send']) {
      expect((await follow(`${start}?to=${other}&amount=3&memo=${encodeURIComponent(memo)}`)).memo).toBe(memo);
    }
  });
});

it('a memo that is a hash, in base64 as SEP-7 has it', async () => {
  const uri = `web+stellar:pay?destination=${other}&amount=3&memo=${encodeURIComponent(HASH)}&memo_type=MEMO_HASH`;
  expect(await readTo((await follow(uri)).link)).toMatchObject({ is: 'ready', asked: { memo: { text: HASH } } });
});

it('the pay link of a deposit address goes to Send whole', async () => {
  const numbered = new MuxedAccount(new Account(other, '0'), '42').accountId();
  const url = `https://app.useveilapp.xyz/pay/${numbered}?n=testnet&asset=XLM&amount=5&for=Rent%20%26%20light%2050%25`;
  expect(await follow(url)).toEqual({ link: url });
});
