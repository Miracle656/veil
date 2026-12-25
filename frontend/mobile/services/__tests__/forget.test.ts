/** Resetting a wallet takes its deposit addresses and transfers with it, on this network alone. */
import { clearNetworkOverride, hydrateNetwork, setNetwork } from '../../lib/network';
import { deviceStore } from '../../shared/lib/deviceStore';
import { clearWalletStore } from '../../lib/walletStore';

const NOTES = (network: string) => [
  `veil_deposits:${network}:addresses:C`,
  `veil_deposits:${network}:seen:G`,
  `veil_transfers:${network}:C`,
  `veil_blend_deposits:${network}`,
];
/** What says that money is on its way stays, for the account it belongs to: the same passkey makes the same account again. */
const ON_ITS_WAY = ['veil_pool_sent:testnet:G', 'veil_yield_move:testnet:G', 'veil_perps_sent:testnet:G'];

it('forgets this network’s notes, and no other’s', async () => {
  await hydrateNetwork();
  await setNetwork('testnet');
  for (const key of [...NOTES('testnet'), ...NOTES('mainnet'), ...ON_ITS_WAY]) deviceStore.set(key, '[]');
  await clearWalletStore();
  expect(deviceStore.keys().sort()).toEqual([...NOTES('mainnet'), ...ON_ITS_WAY].sort());
  await clearNetworkOverride();
});

it('does not stop the reset when the notes cannot be reached', async () => {
  const keys = jest.spyOn(deviceStore, 'keys').mockImplementation(() => {
    throw new Error('locked');
  });
  await expect(clearWalletStore()).resolves.toBeUndefined();
  keys.mockRestore();
});
