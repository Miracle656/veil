/** The app's own files under the website's names: which network, and whose key. */
import { Keypair } from '@stellar/stellar-sdk';

const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockSecure.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => void mockSecure.set(key, value)),
  deleteItemAsync: jest.fn(async (key: string) => void mockSecure.delete(key)),
}));

const testKey = Keypair.random();
const realKey = Keypair.random();

beforeEach(() => {
  jest.resetModules();
  mockSecure.clear();
  mockSecure.set('veil_signer_secret', testKey.secret());
  mockSecure.set('veil_signer_secret_mainnet', realKey.secret());
});

describe('the network', () => {
  it('is not guessed before the person’s choice was read', async () => {
    const shared = require('../lib/network') as typeof import('../lib/network');
    const app = require('../../lib/network') as typeof import('../../lib/network');
    expect(() => shared.getNetwork()).toThrow(shared.NETWORK_UNKNOWN_MESSAGE);
    expect(() => shared.getUsdcIssuer()).toThrow(shared.NETWORK_UNKNOWN_MESSAGE);
    await app.hydrateNetwork();
    expect(shared.getNetworkName()).toBe('testnet');
    await app.setNetwork('mainnet');
    expect(shared.getNetwork().horizonUrl).toBe('https://horizon.stellar.org');
    expect(shared.buildFriendbotUrl(testKey.publicKey())).toBeNull();
    await app.setNetwork('testnet');
  });
});

describe('the spending account’s key', () => {
  const load = async () => {
    const app = require('../../lib/network') as typeof import('../../lib/network');
    await app.hydrateNetwork();
    return { app, signer: require('../lib/passkeySigner') as typeof import('../lib/passkeySigner') };
  };

  it('is at hand only while an action holds it, and is the one of that network', async () => {
    const { app, signer } = await load();
    expect(() => signer.getFeePayerKeypair()).toThrow(signer.NO_SPENDING_KEY_MESSAGE);
    await signer.withSpendingKey('testnet', async () => {
      expect(signer.getFeePayerKeypair().publicKey()).toBe(testKey.publicKey());
      // A test key never signs once the app is on mainnet.
      await app.setNetwork('mainnet');
      expect(() => signer.getFeePayerKeypair()).toThrow(signer.NO_SPENDING_KEY_MESSAGE);
    });
    expect(() => signer.getFeePayerKeypair()).toThrow(signer.NO_SPENDING_KEY_MESSAGE);
    await signer.withSpendingKey('mainnet', async (key) => expect(key.publicKey()).toBe(realKey.publicKey()));
    await expect(signer.withSpendingKey('testnet', async () => 'sent')).rejects.toThrow(signer.NO_SPENDING_KEY_MESSAGE);
    await app.setNetwork('testnet');
  });

  it('serves one action at a time, and is given back when that fails', async () => {
    const { signer } = await load();
    let end = () => {};
    const first = signer.withSpendingKey('testnet', () => new Promise<void>((resolve) => (end = resolve)));
    await new Promise((resolve) => setTimeout(resolve, 10));
    await expect(signer.withSpendingKey('testnet', async () => 'second')).rejects.toThrow('still sending something else');
    end();
    await first;
    await expect(signer.withSpendingKey('testnet', async () => { throw new Error('no'); })).rejects.toThrow('no');
    await expect(signer.withSpendingKey('testnet', async () => 'third')).resolves.toBe('third');
  });
});
