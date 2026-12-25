import AsyncStorage from '@react-native-async-storage/async-storage';

import { getNetworkName, NETWORK_OVERRIDE_KEY, setNetwork } from '../network';
import { clearPendingRecovery, savePendingRecovery } from '../recovery';
import { toTheWalletThereIs, walletOn } from '../whichWallet';

let mockKept: Record<string, string> = {};
let mockFails = false;
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (key: string) => {
    if (mockFails) throw new Error('keystore');
    return mockKept[key] ?? null;
  },
}));

const TEST = { invisible_wallet_address: 'C1', invisible_wallet_key_id: 'id' };
const REAL = { invisible_wallet_address_mainnet: 'C2', veil_signer_secret_mainnet: 's' };

beforeEach(async () => {
  mockKept = {};
  mockFails = false;
  await clearPendingRecovery();
  await setNetwork('testnet');
});

it('knows each kind of money by itself, and wants an address and something that signs', async () => {
  mockKept = { ...TEST, invisible_wallet_address_mainnet: 'C2' };
  expect(await walletOn('testnet')).toBe(true);
  expect(await walletOn('mainnet')).toBe(false);
});

it.each([
  ['test money', 'mainnet', TEST, 'testnet'],
  ['real money', 'testnet', REAL, 'mainnet'],
] as const)('goes back to %s when that is the only wallet, and remembers it', async (_name, chosen, kept, there) => {
  await setNetwork(chosen);
  mockKept = kept;
  expect(await toTheWalletThereIs()).toBe('back');
  expect(getNetworkName()).toBe(there);
  expect(await AsyncStorage.getItem(NETWORK_OVERRIDE_KEY)).toBe(there);
});

it('stays where there is a wallet, and where there is none at all', async () => {
  mockKept = { ...TEST, ...REAL };
  expect(await toTheWalletThereIs()).toBe('here');
  mockKept = {};
  expect(await toTheWalletThereIs()).toBe('none');
  expect(getNetworkName()).toBe('testnet');
});

it('stays on the money whose wallet recovery servers are giving back', async () => {
  const awaited = { walletAddress: 'C2', recoveryAddress: 'C', credentialId: 'A', publicKeyHex: '04', requestedAt: 1, unlockAt: 2, txHash: 'x' };
  await setNetwork('mainnet');
  mockKept = TEST;
  // One without its network: it is not known, so nothing is changed.
  for (const network of ['mainnet', undefined] as const) {
    await savePendingRecovery({ ...awaited, network });
    expect(await toTheWalletThereIs()).toBe('here');
    expect(getNetworkName()).toBe('mainnet');
  }
  await savePendingRecovery({ ...awaited, network: 'testnet' });
  expect(await toTheWalletThereIs()).toBe('back');
  expect(getNetworkName()).toBe('testnet');
});

it('changes nothing when the phone cannot say what is kept', async () => {
  mockFails = true;
  await expect(toTheWalletThereIs()).rejects.toThrow('keystore');
  expect(getNetworkName()).toBe('testnet');
});
