/**
 * Tests for the About screen's facts.
 *
 * The version comes from the native build (expo-application) and falls back to
 * the Expo config, both mocked with mutable objects; everything else takes its
 * network as an argument, so each case states the network it is describing
 * rather than depending on the ambient environment.
 *
 * These used to mock `nativeApplicationVersion` / `nativeBuildVersion` onto
 * expo-constants, where they no longer exist — the mock invented the API, so it
 * passed while the real screen read `undefined` and called a release build a
 * development one. Mocking the module the code actually imports is the point.
 */

import { Linking } from 'react-native';

import {
  EXTERNAL_LINKS,
  explorerAddressUrl,
  explorerNetworkSegment,
  explorerTxUrl,
  getAppVersion,
  getContractEntries,
  getNetworkFacts,
  openExternalUrl,
} from '../about';
import type { VeilNetwork } from '../network';

const mockConstants: { expoConfig: { version?: string } | null } = {
  expoConfig: { version: '0.1.0' },
};

const mockApplication: {
  nativeApplicationVersion: string | null;
  nativeBuildVersion: string | null;
} = { nativeApplicationVersion: null, nativeBuildVersion: null };

const mockOpenBrowserAsync = jest.fn<Promise<unknown>, [string]>();

// A getter, not a value: the mock factory runs while `../about` is imported,
// which is before the constants above are initialised.
jest.mock('expo-constants', () => ({
  __esModule: true,
  get default() {
    return mockConstants;
  },
}));

jest.mock('expo-application', () => ({
  __esModule: true,
  get nativeApplicationVersion() {
    return mockApplication.nativeApplicationVersion;
  },
  get nativeBuildVersion() {
    return mockApplication.nativeBuildVersion;
  },
}));

jest.mock('expo-web-browser', () => ({
  __esModule: true,
  openBrowserAsync: (url: string) => mockOpenBrowserAsync(url),
}));

const CONTRACT = 'CA3DHM4WL2VXPHR7NQKPZ7XK9FQJ2ULTQ6ZT4W2M5N6Q7RSTUVWXK9FQ';
const ACCOUNT = 'GA3DHM4WL2VXPHR7NQKPZ7XK9FQJ2ULTQ6ZT4W2M5N6Q7RSTUVWXK9FQ';

const TESTNET: VeilNetwork = {
  name: 'testnet',
  displayName: 'Stellar Testnet',
  networkPassphrase: 'Test SDF Network ; September 2015',
  horizonUrl: 'https://horizon-testnet.stellar.org',
  rpcUrl: 'https://soroban-testnet.stellar.org',
  factoryContractId: CONTRACT,
  friendbotUrl: 'https://friendbot.stellar.org',
};

const MAINNET: VeilNetwork = {
  name: 'mainnet',
  displayName: 'Stellar Mainnet',
  networkPassphrase: 'Public Global Stellar Network ; September 2015',
  horizonUrl: 'https://horizon.stellar.org',
  rpcUrl: '',
  factoryContractId: '',
  friendbotUrl: null,
};

let openURLSpy: jest.SpyInstance<Promise<unknown>, [string]>;

beforeEach(() => {
  mockApplication.nativeApplicationVersion = null;
  mockApplication.nativeBuildVersion = null;
  mockConstants.expoConfig = { version: '0.1.0' };
  mockOpenBrowserAsync.mockReset().mockResolvedValue(undefined);
  openURLSpy = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
});

afterEach(() => {
  openURLSpy.mockRestore();
});

describe('getAppVersion', () => {
  it('prefers the native build over the Expo config', () => {
    mockApplication.nativeApplicationVersion = '1.2.3';
    mockApplication.nativeBuildVersion = '42';

    expect(getAppVersion()).toEqual({ version: '1.2.3', build: '42' });
  });

  it('falls back to the Expo config version outside a native build', () => {
    expect(getAppVersion()).toEqual({ version: '0.1.0', build: null });
  });

  it('reports an unknown version rather than an empty one', () => {
    mockConstants.expoConfig = {};

    expect(getAppVersion().version).toBe('unknown');
  });
});

describe('getNetworkFacts', () => {
  it('describes the network the app signs against', () => {
    const facts = getNetworkFacts(TESTNET);

    expect(facts.map((fact) => fact.key)).toEqual(['network', 'rpc', 'horizon']);
    expect(facts[0]!.value).toBe('Stellar Testnet');
    expect(facts[1]!.value).toBe('https://soroban-testnet.stellar.org');
  });

  it('marks an unconfigured RPC url rather than showing a blank', () => {
    const rpc = getNetworkFacts(MAINNET).find((fact) => fact.key === 'rpc');

    expect(rpc!.value).toBe('Not configured');
  });
});

describe('getContractEntries', () => {
  it('reports the wallet and the factory for the given network', () => {
    expect(getContractEntries(ACCOUNT, TESTNET)).toEqual([
      { key: 'wallet', label: 'Your wallet', address: ACCOUNT },
      { key: 'factory', label: 'Wallet factory', address: CONTRACT },
    ]);
  });

  it('reports a missing address as null instead of an empty string', () => {
    const entries = getContractEntries(null, MAINNET);

    expect(entries.every((entry) => entry.address === null)).toBe(true);
  });
});

describe('explorerAddressUrl', () => {
  it('links contracts and accounts to their own explorer paths', () => {
    expect(explorerAddressUrl(CONTRACT, TESTNET)).toBe(
      `https://stellar.expert/explorer/testnet/contract/${CONTRACT}`
    );
    expect(explorerAddressUrl(ACCOUNT, TESTNET)).toBe(
      `https://stellar.expert/explorer/testnet/account/${ACCOUNT}`
    );
  });

  it('uses the public network segment on mainnet', () => {
    expect(explorerNetworkSegment('mainnet')).toBe('public');
    expect(explorerAddressUrl(CONTRACT, MAINNET)).toContain('/explorer/public/contract/');
  });

  it('returns null for anything that is not a Stellar address', () => {
    expect(explorerAddressUrl(null, TESTNET)).toBeNull();
    expect(explorerAddressUrl('', TESTNET)).toBeNull();
    expect(explorerAddressUrl('not-an-address', TESTNET)).toBeNull();
    // Right shape, wrong length.
    expect(explorerAddressUrl(CONTRACT.slice(0, 55), TESTNET)).toBeNull();
    // Right length, neither a contract nor an account.
    expect(explorerAddressUrl(`M${CONTRACT.slice(1)}`, TESTNET)).toBeNull();
  });
});

describe('explorerTxUrl', () => {
  const HASH = 'a'.repeat(64);

  it('links a transaction hash to the testnet explorer', () => {
    expect(explorerTxUrl(HASH, TESTNET)).toBe(`https://stellar.expert/explorer/testnet/tx/${HASH}`);
  });

  it('uses the public network segment on mainnet', () => {
    expect(explorerTxUrl(HASH, MAINNET)).toBe(`https://stellar.expert/explorer/public/tx/${HASH}`);
  });

  it('normalises an upper-case hash', () => {
    expect(explorerTxUrl(HASH.toUpperCase(), TESTNET)).toBe(
      `https://stellar.expert/explorer/testnet/tx/${HASH}`
    );
  });

  it('trims surrounding whitespace', () => {
    expect(explorerTxUrl(`  ${HASH}  `, TESTNET)).toBe(
      `https://stellar.expert/explorer/testnet/tx/${HASH}`
    );
  });

  it('returns null for anything that is not a 64-character hex hash', () => {
    expect(explorerTxUrl(null, TESTNET)).toBeNull();
    expect(explorerTxUrl(undefined, TESTNET)).toBeNull();
    expect(explorerTxUrl('', TESTNET)).toBeNull();
    // Too short, too long, and non-hex characters.
    expect(explorerTxUrl(HASH.slice(0, 63), TESTNET)).toBeNull();
    expect(explorerTxUrl(`${HASH}a`, TESTNET)).toBeNull();
    expect(explorerTxUrl(`z${HASH.slice(1)}`, TESTNET)).toBeNull();
  });
});

describe('EXTERNAL_LINKS', () => {
  it('only points at https urls', () => {
    for (const link of EXTERNAL_LINKS) {
      expect(link.url).toMatch(/^https:\/\//);
    }
  });

  it('includes invest rail disclosures pointing to docs', () => {
    const investLink = EXTERNAL_LINKS.find((link) => link.key === 'invest-docs');
    expect(investLink).toBeDefined();
    expect(investLink?.url).toBe('https://docs.useveilapp.xyz/invest');
  });
});

describe('openExternalUrl', () => {
  it('opens an https url in the in-app browser', async () => {
    await expect(openExternalUrl('https://example.com')).resolves.toBe(true);

    expect(mockOpenBrowserAsync).toHaveBeenCalledWith('https://example.com');
    expect(openURLSpy).not.toHaveBeenCalled();
  });

  it('refuses any other scheme', async () => {
    await expect(openExternalUrl('http://example.com')).resolves.toBe(false);
    await expect(openExternalUrl('javascript:alert(1)')).resolves.toBe(false);
    await expect(openExternalUrl('veil://settings')).resolves.toBe(false);
    expect(mockOpenBrowserAsync).not.toHaveBeenCalled();
  });

  it('falls back to the platform when no in-app browser is available', async () => {
    mockOpenBrowserAsync.mockRejectedValue(new Error('unavailable'));

    await expect(openExternalUrl('https://example.com')).resolves.toBe(true);

    expect(openURLSpy).toHaveBeenCalledWith('https://example.com');
  });

  it('reports failure when nothing can open the url', async () => {
    mockOpenBrowserAsync.mockRejectedValue(new Error('unavailable'));
    openURLSpy.mockRejectedValue(new Error('no handler'));

    await expect(openExternalUrl('https://example.com')).resolves.toBe(false);
  });
});

describe('openDownloadUrl', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { openDownloadUrl } = require('../about') as typeof import('../about');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const RN = require('react-native') as typeof import('react-native');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const WB = require('expo-web-browser') as typeof import('expo-web-browser');
  const APK = 'https://github.com/Miracle656/veil/releases/latest/download/veil.apk';

  it('hands a download to the phone\'s own browser, not the in-app tab', async () => {
    const open = jest.spyOn(RN.Linking, 'openURL').mockResolvedValue(true as never);
    const tab = jest.spyOn(WB, 'openBrowserAsync');
    tab.mockClear();
    await expect(openDownloadUrl(APK)).resolves.toBe(true);
    expect(open).toHaveBeenCalledWith(APK);
    expect(tab).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it('says so when nothing could open it', async () => {
    const open = jest.spyOn(RN.Linking, 'openURL').mockRejectedValue(new Error('no browser'));
    await expect(openDownloadUrl(APK)).resolves.toBe(false);
    open.mockRestore();
  });

  it('refuses anything that is not https', async () => {
    const open = jest.spyOn(RN.Linking, 'openURL').mockResolvedValue(true as never);
    await expect(openDownloadUrl('http://example.com/veil.apk')).resolves.toBe(false);
    await expect(openDownloadUrl('file:///sdcard/veil.apk')).resolves.toBe(false);
    expect(open).not.toHaveBeenCalled();
    open.mockRestore();
  });
});
