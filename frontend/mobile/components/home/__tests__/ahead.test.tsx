/** The balance is read while the lock is answered, and stands there at Home's first drawing. */
import { act, draw } from '../../kit/testing';

import { readAhead, useHome } from '../useHome';

const mockRead = jest.fn();
jest.mock('expo-router', () => ({ useFocusEffect: () => undefined, useRouter: () => null }));
jest.mock('../../../services/home', () => ({ ...jest.requireActual('../../../services/home'), readHome: () => mockRead(), readPrices: async () => ({ XLM: 0.12 }) }));
jest.mock('../../../hooks/useNetwork', () => ({ useNetwork: () => ({ networkName: 'testnet' }) }));
jest.mock('../../../hooks/usePolling', () => ({ usePolling: () => undefined }));
jest.mock('../../../hooks/useCurrency', () => ({ useCurrency: () => ({ format: String }) }));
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
