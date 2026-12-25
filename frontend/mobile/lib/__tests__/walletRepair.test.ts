/** The address of a wallet on this phone is put right in one case only: it was worked out for the other network. */
import { generateKeyPairSync } from 'crypto';

import { computeWalletAddress } from '../../../../sdk/src/utils';
import { NETWORKS } from '../network';

const publicKey = () => generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey.export({ format: 'der', type: 'spki' }).subarray(-65);
const mockStored = { address: '', key: '' };
const mockWrite = jest.fn();
jest.mock('../walletStore', () => ({
  getWalletAddress: async () => mockStored.address,
  getPasskeyPublicKey: async () => mockStored.key,
  getSignerSecret: async () => 'S',
  setWalletAddress: async (address: string) => mockWrite(address),
}));
const mockBreadcrumbs = jest.fn(async () => undefined);
jest.mock('../walletBreadcrumbs', () => ({ writeBreadcrumbs: () => mockBreadcrumbs() }));

const addressOf = (key: Buffer, network: 'testnet' | 'mainnet') => computeWalletAddress(NETWORKS[network].factoryContractId, new Uint8Array(key), NETWORKS[network].networkPassphrase);
/** Once for each start of the app. */
const start = () => {
  let repair: () => Promise<string | null>;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    repair = require('../walletRepair').ensureCorrectWalletAddress;
  });
  return repair!();
};

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  mockWrite.mockReset();
  mockBreadcrumbs.mockClear();
});

it('an address that was worked out for the other network is put right', async () => {
  const key = publicKey();
  Object.assign(mockStored, { address: addressOf(key, 'mainnet'), key: key.toString('hex') });
  expect(await start()).toBe(addressOf(key, 'testnet'));
  expect(mockWrite).toHaveBeenCalledWith(addressOf(key, 'testnet'));
});

it('a wallet opened with its second passkey, or brought back, keeps its address', async () => {
  const [first, second] = [publicKey(), publicKey()];
  Object.assign(mockStored, { address: addressOf(first, 'testnet'), key: second.toString('hex') });
  expect(await start()).toBe(addressOf(first, 'testnet'));
  expect(mockWrite).not.toHaveBeenCalled();
  expect(mockBreadcrumbs).not.toHaveBeenCalled();
});

it('a right one is left as it is', async () => {
  const key = publicKey();
  Object.assign(mockStored, { address: addressOf(key, 'testnet'), key: key.toString('hex') });
  expect(await start()).toBe(addressOf(key, 'testnet'));
  expect(mockWrite).not.toHaveBeenCalled();
});
