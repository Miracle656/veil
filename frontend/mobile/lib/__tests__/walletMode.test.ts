/**
 * Tests for the Basic / DeFi choice and its persistence.
 *
 * `lib/walletMode.ts` holds module state read once from storage, so each case
 * loads a fresh copy, as the theme tests do.
 */

const mockStorage = new Map<string, string>();
let mockGetItemError: Error | null = null;
let mockSetItemError: Error | null = null;

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async (key: string) => {
      if (mockGetItemError) throw mockGetItemError;
      return mockStorage.get(key) ?? null;
    }),
    setItem: jest.fn(async (key: string, value: string) => {
      if (mockSetItemError) throw mockSetItemError;
      mockStorage.set(key, value);
    }),
  },
}));

type ModeModule = typeof import('../walletMode');

const STORAGE_KEY = 'veil_wallet_mode';

/** Import a fresh copy of lib/walletMode.ts and wait for the stored choice to be read. */
async function loadMode(): Promise<ModeModule> {
  jest.resetModules();
  // A fresh copy per test, so module state never leaks between tests.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod: ModeModule = require('../walletMode');
  await mod.hydrateWalletMode();
  return mod;
}

beforeEach(() => {
  mockStorage.clear();
  mockGetItemError = null;
  mockSetItemError = null;
});

describe('default', () => {
  it('is Basic when nothing has been stored', async () => {
    const mode = await loadMode();
    expect(mode.getWalletMode()).toBe('basic');
    expect(mode.isWalletModeHydrated()).toBe(true);
  });

  it("uses the web wallet's storage key, so both clients name the choice alike", async () => {
    const mode = await loadMode();
    expect(mode.WALLET_MODE_STORAGE_KEY).toBe(STORAGE_KEY);
  });
});

describe('persistence', () => {
  it('restores a stored DeFi choice', async () => {
    mockStorage.set(STORAGE_KEY, 'defi');
    const mode = await loadMode();
    expect(mode.getWalletMode()).toBe('defi');
  });

  it('treats an unrecognised stored value as Basic', async () => {
    mockStorage.set(STORAGE_KEY, 'pro');
    const mode = await loadMode();
    expect(mode.getWalletMode()).toBe('basic');
  });

  it('falls back to Basic when storage cannot be read', async () => {
    mockStorage.set(STORAGE_KEY, 'defi');
    mockGetItemError = new Error('storage locked');
    const mode = await loadMode();
    expect(mode.getWalletMode()).toBe('basic');
    expect(mode.isWalletModeHydrated()).toBe(true);
  });

  it('stores the choice', async () => {
    const mode = await loadMode();
    await mode.setWalletMode('defi');
    expect(mockStorage.get(STORAGE_KEY)).toBe('defi');

    // And a fresh launch reads it back.
    const relaunched = await loadMode();
    expect(relaunched.getWalletMode()).toBe('defi');
  });

  it('keeps the choice on screen when storage cannot be written', async () => {
    const mode = await loadMode();
    mockSetItemError = new Error('disk full');
    await expect(mode.setWalletMode('defi')).resolves.toBeUndefined();
    expect(mode.getWalletMode()).toBe('defi');
  });
});

describe('switching', () => {
  it('notifies subscribers once per actual change', async () => {
    const mode = await loadMode();
    const listener = jest.fn();
    mode.subscribeToWalletMode(listener);

    await mode.setWalletMode('defi');
    await mode.setWalletMode('defi');
    expect(listener).toHaveBeenCalledTimes(1);

    await mode.setWalletMode('basic');
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('stops notifying after unsubscribing', async () => {
    const mode = await loadMode();
    const listener = jest.fn();
    const unsubscribe = mode.subscribeToWalletMode(listener);
    unsubscribe();
    await mode.setWalletMode('defi');
    expect(listener).not.toHaveBeenCalled();
  });

  it('refuses an unknown mode', async () => {
    const mode = await loadMode();
    await expect(mode.setWalletMode('pro' as never)).rejects.toThrow('Unknown wallet mode');
    expect(mode.getWalletMode()).toBe('basic');
  });

  it('does not let a slow storage read undo a choice made before it finished', async () => {
    mockStorage.set(STORAGE_KEY, 'defi');
    jest.resetModules();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const storage = require('@react-native-async-storage/async-storage').default;
    storage.getItem.mockImplementationOnce(async (key: string) => {
      await gate;
      return mockStorage.get(key) ?? null;
    });

    // Importing starts the read, which is now held at the gate.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mode: ModeModule = require('../walletMode');
    await mode.setWalletMode('basic');
    release();
    await mode.hydrateWalletMode();

    expect(mode.getWalletMode()).toBe('basic');
    expect(mockStorage.get(STORAGE_KEY)).toBe('basic');
  });
});
