/**
 * While a payment is on its way the app stays on the network it is for, and a
 * reading that writes down what it found ends before the network changes.
 */
type NetworkModule = typeof import('../network');

const KEY = 'veil_network_override';

function fresh(): { net: NetworkModule; storage: { setItem(k: string, v: string): Promise<void>; getItem: jest.Mock } } {
  jest.resetModules();
  const storage = require('@react-native-async-storage/async-storage');
  return { storage: storage.default ?? storage, net: require('../network') };
}

describe('holding the network', () => {
  it('refuses to change network while a payment is on its way, and allows it after', async () => {
    const { net } = fresh();
    await net.hydrateNetwork();
    const hold = net.holdNetwork('payment');
    await expect(net.setNetwork('mainnet')).rejects.toThrow(net.NETWORK_HELD_MESSAGE);
    await expect(net.clearNetworkOverride()).rejects.toThrow(net.NETWORK_HELD_MESSAGE);
    expect(net.getNetworkName()).toBe('testnet');
    hold.release();
    await expect(net.setNetwork('mainnet')).resolves.toBe(true);
  });

  it('tells a reading to stop, and waits for it before it changes', async () => {
    const { net } = fresh();
    await net.hydrateNetwork();
    const hold = net.holdNetwork('reading');
    const seen: string[] = [];
    hold.signal.addEventListener('abort', () => {
      seen.push(`told on ${net.getNetworkName()}`);
      setTimeout(() => { seen.push(`ended on ${net.getNetworkName()}`); hold.release(); }, 20);
    });
    await net.setNetwork('mainnet');
    expect(seen).toEqual(['told on testnet', 'ended on testnet']);
    expect(net.getNetworkName()).toBe('mainnet');
  });

  it('does not start a payment while the network is changing', async () => {
    const { net } = fresh();
    await net.hydrateNetwork();
    const reading = net.holdNetwork('reading');
    const change = net.setNetwork('mainnet');
    expect(() => net.holdNetwork('payment')).toThrow(net.NETWORK_CHANGING_MESSAGE);
    reading.release();
    await change;
    net.holdNetwork('payment').release();
  });

  it('knows whether the choice of network has been read, and does not guess when it could not be', async () => {
    const { net, storage } = fresh();
    expect(net.networkIsKnown()).toBe(false);
    await net.hydrateNetwork();
    expect(net.networkIsKnown()).toBe(true);

    jest.resetModules();
    const again = require('@react-native-async-storage/async-storage');
    const store = again.default ?? again;
    const real = store.getItem;
    store.getItem = jest.fn(async () => { throw new Error('locked'); });
    const other: NetworkModule = require('../network');
    await other.hydrateNetwork();
    expect(other.networkIsKnown()).toBe(false);
    store.getItem = real;
    await store.setItem(KEY, 'mainnet');
    await other.learnNetwork();
    expect(other.networkIsKnown()).toBe(true);
    expect(other.getNetworkName()).toBe('mainnet');
    await store.removeItem(KEY);
    void storage;
  });
});
