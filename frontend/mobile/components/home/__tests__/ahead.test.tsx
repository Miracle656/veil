/** The balance is read while the lock is answered, and stands there at Home's first drawing. */
import { act, draw } from '../../kit/testing';

import { Keypair } from '@stellar/stellar-sdk';

import { USDC_MAINNET_ISSUER } from '../../../lib/assets';
import type { HomeNow } from '../../../services/home';
import { readAhead, useHome, useWords } from '../useHome';

const mockRead = jest.fn();
jest.mock('expo-router', () => ({ useFocusEffect: () => undefined, useRouter: () => null }));
jest.mock('../../../services/home', () => ({ ...jest.requireActual('../../../services/home'), readHome: () => mockRead(), readPrices: async () => ({ XLM: 0.12 }) }));
jest.mock('../../../hooks/useNetwork', () => ({ useNetwork: () => ({ networkName: 'testnet' }) }));
jest.mock('../../../hooks/usePolling', () => ({ usePolling: () => undefined }));
jest.mock('../../../hooks/useCurrency', () => ({ useCurrency: () => ({ format: (usd: number) => `₦${Math.round(usd * 1_500)}` }) }));
jest.mock('../../../lib/walletRepair', () => ({ ensureCorrectWalletAddress: async () => 'C1' }));
jest.mock('../../../lib/walletBreadcrumbs', () => ({ ensureBreadcrumbs: async () => undefined }));
jest.mock('../../../lib/passkeyLogin', () => ({ recoverStoredWalletFeePayer: async () => ({ swept: false }) }));

it('gives Home its figure at once, and says nothing when it could not be read', async () => {
  mockRead.mockRejectedValueOnce(new Error('Network request failed'));
  await readAhead();
  mockRead.mockResolvedValue({ network: 'testnet', address: 'C1', held: [{ code: 'XLM', issuer: null, units: 99_850_000_000n }] });
  await readAhead();
  await readAhead();
  expect(mockRead).toHaveBeenCalledTimes(2);

  const first: (string | undefined)[] = [];
  function Look() {
    first.push(useHome().total?.text);
    return null;
  }
  const tree = draw(<Look />);
  expect(first[0]).toBe('9,985');
  await act(async () => undefined);
  act(() => tree.unmount());
});

it('says what XLM costs in the money that the person chose, with test money too', () => {
  const now = { network: 'testnet', address: 'C1', held: [{ code: 'XLM', issuer: null, units: 50_000_000n }] } as unknown as HomeNow;
  let about: string | undefined;
  function Look() {
    about = useWords(now, { XLM: 0.12 }).assets?.[0].about;
    return null;
  }
  const tree = draw(<Look />);
  expect(about).toBe('1 XLM is ₦180');
  act(() => tree.unmount());
});

it('counts only coins that Veil knows by their issuer, and says so of every other', () => {
  const [circle, stranger] = [USDC_MAINNET_ISSUER, Keypair.random().publicKey()];
  const held = [
    { code: 'XLM', issuer: null, units: 100_000_000n },
    { code: 'USDC', issuer: circle, units: 50_000_000n },
    { code: 'USDC', issuer: stranger, units: 10_000_000_000n },
    { code: 'GIFT', issuer: stranger, units: 10_000_000_000n },
  ];
  const now = { network: 'mainnet', address: 'C1', held } as unknown as HomeNow;
  let words: ReturnType<typeof useWords> | undefined;
  function Look() {
    // Also when somebody gave their coin a price.
    words = useWords(now, { XLM: 0.2, [`USDC:${circle}`]: 1, [`USDC:${stranger}`]: 50_000, [`GIFT:${stranger}`]: null });
    return null;
  }
  const tree = draw(<Look />);
  expect(words?.total).toEqual({ text: '₦10500', unit: '' });
  expect(words?.assets?.map(({ name, about, unknown }) => [name, about, unknown])).toEqual([
    ['Stellar Lumens', '1 XLM is ₦300', undefined],
    ['USD Coin', '1 USDC is ₦1500', undefined],
    ['Unknown token', 'Not verified by Veil, so not in the total', true],
    ['GIFT', 'Not verified by Veil, so not in the total', true],
  ]);
  act(() => tree.unmount());
});
