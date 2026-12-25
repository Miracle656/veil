import AsyncStorage from '@react-native-async-storage/async-storage';
import { Asset, Keypair, Networks, scValToNative, StrKey } from '@stellar/stellar-sdk';
import {
  clearSoroswapLpCache,
  holdsSoroswapShares,
  loadSoroswapLpPositions,
  LP_POSITIONS_CACHE_TTL_MS,
  PAIR_LIST_CACHE_TTL_MS,
} from '../soroswapLpPositions';

const mockSimulateRead = jest.fn();
const mockGetFeePayerAddress = jest.fn();
const mockFetchPrice = jest.fn();

jest.mock('../contractInvoke', () => ({
  simulateRead: (...args: unknown[]) => mockSimulateRead(...args),
}));
const mockPairs = jest.fn();
const mockShares = jest.fn();
jest.mock('../soroswapLedger', () => ({ pairsByNumber: (...args: unknown[]) => mockPairs(...args), sharesIn: (...args: unknown[]) => mockShares(...args) }));
jest.mock('../activity', () => ({ getFeePayerAddress: () => mockGetFeePayerAddress() }));
jest.mock('../network', () => ({
  getNetwork: () => ({
    name: 'mainnet',
    networkPassphrase: ['Public Global Stellar Network', 'September 2015'].join(' ; '),
    horizonUrl: 'https://horizon.stellar.org',
  }),
}));
jest.mock('../fetchPrice', () => ({
  fetchPrice: (...args: unknown[]) => mockFetchPrice(...args),
  usdValue: (amount: string | number, price: number | null) =>
    price === null ? null : Number(amount) * price,
}));

const NETWORK = Networks.PUBLIC;
const WALLET = StrKey.encodeContract(Buffer.alloc(32, 0x33));
const FEE_PAYER = Keypair.random().publicKey();
const PAIR = StrKey.encodeContract(Buffer.alloc(32, 0x44));
const EMPTY_PAIR = StrKey.encodeContract(Buffer.alloc(32, 0x55));
const UNKNOWN_TOKEN_A = StrKey.encodeContract(Buffer.alloc(32, 0x66));
const UNKNOWN_TOKEN_B = StrKey.encodeContract(Buffer.alloc(32, 0x77));
const XLM = Asset.native().contractId(NETWORK);
const USDC_ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
const USDC = new Asset('USDC', USDC_ISSUER).contractId(NETWORK);

function nativeArg(arg: unknown): string {
  return String(scValToNative(arg as Parameters<typeof scValToNative>[0]));
}

function shortId(id: string): string {
  return `${id.slice(0, 4)}…${id.slice(-4)}`;
}

describe('loadSoroswapLpPositions', () => {
  beforeEach(async () => {
    mockSimulateRead.mockReset();
    mockGetFeePayerAddress.mockReset();
    mockFetchPrice.mockReset();
    // As if the ledger kept them in another way: then the contracts are asked, as in most tests here.
    mockPairs.mockReset().mockResolvedValue(new Map());
    mockShares.mockReset().mockResolvedValue(null);
    await AsyncStorage.clear();
    await clearSoroswapLpCache();
    mockGetFeePayerAddress.mockResolvedValue(FEE_PAYER);
    mockFetchPrice.mockImplementation(async (code: string) =>
      code === 'XLM' ? 0.1 : code === 'USDC' ? 1 : null
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('says whether an account has a share in any pool, by every pool and by nothing remembered', async () => {
    mockSimulateRead.mockImplementation(async (_: string, method: string) => (method === 'all_pairs_length' ? 2 : null));
    mockPairs.mockResolvedValue(new Map([[0, PAIR], [1, EMPTY_PAIR]]));
    mockShares.mockResolvedValue([0n, 0n]);
    expect(await holdsSoroswapShares(FEE_PAYER)).toBe(false);
    // An hour is not waited for: it is asked again at once.
    mockShares.mockResolvedValue([0n, 1n]);
    expect(await holdsSoroswapShares(FEE_PAYER)).toBe(true);
    expect(mockShares).toHaveBeenLastCalledWith([PAIR, EMPTY_PAIR], [FEE_PAYER]);
    mockShares.mockRejectedValue(new Error('no answer'));
    await expect(holdsSoroswapShares(FEE_PAYER)).rejects.toThrow();
  });

  it('does not say that there is none while a pool was not looked at', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    mockSimulateRead.mockImplementation(async (_: string, method: string) => (method === 'all_pairs_length' ? 2 : null));
    mockPairs.mockResolvedValue(new Map([[0, PAIR]]));
    mockShares.mockImplementation(async (pairs: string[]) => pairs.map(() => 0n));
    await expect(holdsSoroswapShares(FEE_PAYER)).rejects.toThrow('all_pairs');
    // Asked of each contract: one that does not answer is not empty.
    mockPairs.mockResolvedValue(new Map([[0, PAIR], [1, EMPTY_PAIR]]));
    mockShares.mockResolvedValue(null);
    await expect(holdsSoroswapShares(FEE_PAYER)).rejects.toThrow('balance');
  });

  it('discovers and values a held pair, combining smart-wallet and fee-payer balances', async () => {
    mockSimulateRead.mockImplementation(
      async (_contract: string, method: string, args: unknown[] = []) => {
        if (method === 'all_pairs_length') return 2;
        if (method === 'all_pairs')
          return Number(scValToNative(args[0] as Parameters<typeof scValToNative>[0])) === 0
            ? PAIR
            : EMPTY_PAIR;
        if (method === 'balance' && _contract === PAIR) {
          const owner = nativeArg(args[0]);
          if (owner === WALLET) return 200_000_000n;
          if (owner === FEE_PAYER) return 50_000_000n;
          return 0n;
        }
        if (method === 'balance') return 0n;
        if (method === 'token_0') return XLM;
        if (method === 'token_1') return USDC;
        if (method === 'get_reserves') return [50_000_000_000n, 120_000_000_000n];
        if (method === 'total_supply') return 10_000_000_000n;
        if (method === 'decimals') return 7;
        throw new Error(`Unexpected contract call: ${method}`);
      }
    );

    await expect(loadSoroswapLpPositions(WALLET)).resolves.toEqual([
      {
        pairId: PAIR,
        tokenA: 'XLM',
        tokenB: 'USDC',
        tokenAVerified: true,
        tokenBVerified: true,
        hasUnverifiedToken: false,
        lpBalance: '25',
        ownershipPercent: '2.50',
        underlyingA: '125',
        underlyingB: '300',
        usd: 312.5,
      },
    ]);
    expect(mockGetFeePayerAddress).toHaveBeenCalledTimes(1);
    expect(mockFetchPrice).toHaveBeenCalledWith('XLM', null);
    expect(mockFetchPrice).toHaveBeenCalledWith('USDC', USDC_ISSUER);
  });

  it('reads pairs and shares from the ledger, and asks a contract only about what is held', async () => {
    const many = Array.from({ length: 1_393 }, (_, i) => (i === 700 ? PAIR : EMPTY_PAIR));
    mockPairs.mockImplementation(async (_factory: string, numbers: number[]) => new Map(numbers.map((n) => [n, many[n]])));
    mockShares.mockImplementation(async (pairs: string[]) => pairs.map((pair) => (pair === PAIR ? 250_000_000n : 0n)));
    mockSimulateRead.mockImplementation(async (_contract: string, method: string) => {
      if (method === 'all_pairs_length') return many.length;
      if (method === 'token_0') return XLM;
      if (method === 'token_1') return USDC;
      if (method === 'get_reserves') return [50_000_000_000n, 120_000_000_000n];
      if (method === 'total_supply') return 10_000_000_000n;
      if (method === 'decimals') return 7;
      throw new Error(`Unexpected contract call: ${method}`);
    });
    const positions = await loadSoroswapLpPositions(WALLET);
    expect(positions).toMatchObject([{ pairId: PAIR, underlyingA: '125', underlyingB: '300' }]);
    expect(mockShares).toHaveBeenCalledWith(many, [WALLET, FEE_PAYER]);
    // The number of pairs, and five things of the one pair with its two coins.
    expect(mockSimulateRead.mock.calls.length).toBeLessThan(10);
  });

  it('says that it failed when the ledger does not answer, and does not ask a thousand times instead', async () => {
    mockSimulateRead.mockImplementation(async (_contract: string, method: string) => (method === 'all_pairs_length' ? 1_393 : EMPTY_PAIR));
    mockPairs.mockRejectedValue(new Error('Network request failed'));
    await expect(loadSoroswapLpPositions(FEE_PAYER)).rejects.toThrow('Network request failed');
    expect(mockSimulateRead).toHaveBeenCalledTimes(1);
  });

  it('caches both pair list and resolved positions across repeated calls', async () => {
    mockSimulateRead.mockImplementation(async (_contract: string, method: string) => {
      if (method === 'all_pairs_length') return 1;
      if (method === 'all_pairs') return EMPTY_PAIR;
      if (method === 'balance') return 0n;
      throw new Error(`Unexpected contract call: ${method}`);
    });

    await expect(loadSoroswapLpPositions(FEE_PAYER)).resolves.toEqual([]);
    expect(mockSimulateRead).toHaveBeenCalledTimes(3);

    // Within TTL: served from cache with zero additional RPC calls.
    await expect(loadSoroswapLpPositions(FEE_PAYER)).resolves.toEqual([]);
    expect(mockSimulateRead).toHaveBeenCalledTimes(3);

    // Advance past positions TTL, but within pair list TTL: only checks balance, not factory!
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + LP_POSITIONS_CACHE_TTL_MS + 1);
    await expect(loadSoroswapLpPositions(FEE_PAYER)).resolves.toEqual([]);
    expect(mockSimulateRead).toHaveBeenCalledTimes(4);

    // Advance past pair list TTL too: checks all_pairs_length (still 1, so reuses cached pair ID).
    nowSpy.mockReturnValue(Date.now() + PAIR_LIST_CACHE_TTL_MS + 1);
    await expect(loadSoroswapLpPositions(FEE_PAYER)).resolves.toEqual([]);
    expect(mockSimulateRead).toHaveBeenCalledTimes(6);
  });

  it('asks once more when a read is dropped, and still caches the result', async () => {
    let dropped = false;
    mockSimulateRead.mockImplementation(async (_contract: string, method: string) => {
      if (method === 'all_pairs_length') return 1;
      if (method === 'all_pairs') return EMPTY_PAIR;
      if (method === 'balance') {
        if (dropped) return 0n;
        dropped = true;
        return null;
      }
      throw new Error(`Unexpected contract call: ${method}`);
    });

    await expect(loadSoroswapLpPositions(FEE_PAYER)).resolves.toEqual([]);
    expect(mockSimulateRead).toHaveBeenCalledTimes(4);

    await expect(loadSoroswapLpPositions(FEE_PAYER)).resolves.toEqual([]);
    expect(mockSimulateRead).toHaveBeenCalledTimes(4);
  });

  it('marks tokens not in the verified asset registry as unverified and excludes them from USD value', async () => {
    mockSimulateRead.mockImplementation(async (_contract: string, method: string) => {
      if (method === 'all_pairs_length') return 1;
      if (method === 'all_pairs') return PAIR;
      if (method === 'balance') return 2_500_000n;
      if (method === 'token_0') return UNKNOWN_TOKEN_A;
      if (method === 'token_1') return UNKNOWN_TOKEN_B;
      // Even if a fake token claims symbol "USDC", it is not in ASSET_REGISTRY.
      if (method === 'symbol') return _contract === UNKNOWN_TOKEN_A ? 'USDC' : 'BAR';
      if (method === 'get_reserves') return [2_500_000n, 1_000_000_000n];
      if (method === 'total_supply') return 10_000_000n;
      if (method === 'decimals')
        return _contract === UNKNOWN_TOKEN_A ? 6 : _contract === UNKNOWN_TOKEN_B ? 8 : 7;
      throw new Error(`Unexpected contract call: ${method}`);
    });

    await expect(loadSoroswapLpPositions(FEE_PAYER)).resolves.toEqual([
      {
        pairId: PAIR,
        tokenA: `USDC (unverified · ${shortId(UNKNOWN_TOKEN_A)})`,
        tokenB: `BAR (unverified · ${shortId(UNKNOWN_TOKEN_B)})`,
        tokenAVerified: false,
        tokenBVerified: false,
        hasUnverifiedToken: true,
        lpBalance: '0.25',
        ownershipPercent: '25.00',
        underlyingA: '0.625',
        underlyingB: '2.5',
        usd: null,
      },
    ]);
    expect(mockFetchPrice).not.toHaveBeenCalled();
  });

  it('does not let one failed pair blank other held LP positions', async () => {
    const BROKEN_PAIR = StrKey.encodeContract(Buffer.alloc(32, 0x88));
    mockSimulateRead.mockImplementation(
      async (contract: string, method: string, args: unknown[] = []) => {
        if (method === 'all_pairs_length') return 2;
        if (method === 'all_pairs')
          return Number(scValToNative(args[0] as Parameters<typeof scValToNative>[0])) === 0
            ? BROKEN_PAIR
            : PAIR;
        if (method === 'balance' && contract === BROKEN_PAIR) return null;
        if (method === 'balance' && contract === PAIR) return 100_000_000n;
        if (method === 'token_0') return XLM;
        if (method === 'token_1') return USDC;
        if (method === 'get_reserves') return [50_000_000_000n, 120_000_000_000n];
        if (method === 'total_supply') return 10_000_000_000n;
        if (method === 'decimals') return 7;
        throw new Error(`Unexpected contract call: ${method}`);
      }
    );

    const positions = await loadSoroswapLpPositions(FEE_PAYER);
    expect(positions).toHaveLength(1);
    expect(positions[0].pairId).toBe(PAIR);
  });

  it('surfaces a failed factory read instead of presenting it as an empty portfolio', async () => {
    mockSimulateRead.mockResolvedValue(null);

    await expect(loadSoroswapLpPositions(FEE_PAYER)).rejects.toThrow(
      'Could not read Soroswap all_pairs_length'
    );
  });
});
