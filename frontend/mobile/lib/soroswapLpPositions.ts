import AsyncStorage from '@react-native-async-storage/async-storage';
import { Asset, nativeToScVal } from '@stellar/stellar-sdk';

import { getFeePayerAddress } from './activity';
import { ASSET_REGISTRY, getAssetIssuer } from './assets';
import { fetchPrice, usdValue } from './fetchPrice';
import { getNetwork } from './network';
import { simulateRead } from './contractInvoke';
import { pairsByNumber, sharesIn } from './soroswapLedger';

// These are the deployed Soroswap factories in soroswap/core's public
// mainnet.contracts.json and testnet.contracts.json. Pairs are discovered from
// each factory at runtime; no position or pair list is bundled here.
const FACTORY_IDS = {
  mainnet: 'CA4HEQTL2WPEUYKYKCDOHCDNIV4QHNJ7EL4J4NQ6VADP7SYHVRYZ7AW2',
  testnet: 'CDP3HMUH6SMS3S7NPGNDJLULCOXXEPSHY4JKUKMBNQMATHDHWXRRJTBY',
} as const;

const READ_CONCURRENCY = 8;
const MAX_TOKEN_DECIMALS = 38;

/** Pair list changes rarely (factory is append-only); cache for 6 hours. */
export const PAIR_LIST_CACHE_TTL_MS = 6 * 60 * 60 * 1_000;
/** Resolved user LP positions cache TTL (1 hour) to avoid repeated RPC scans. */
export const LP_POSITIONS_CACHE_TTL_MS = 60 * 60 * 1_000;

const PAIR_LIST_STORAGE_KEY_PREFIX = 'soroswap_lp_pair_ids_v1:';
const LP_POSITIONS_STORAGE_KEY_PREFIX = 'soroswap_lp_positions_v1:';

export type LpPosition = {
  pairId: string;
  tokenA: string;
  tokenB: string;
  tokenAVerified: boolean;
  tokenBVerified: boolean;
  hasUnverifiedToken: boolean;
  lpBalance: string;
  ownershipPercent: string;
  underlyingA: string;
  underlyingB: string;
  usd: number | null;
};

type UnderlyingAsset = {
  symbol: string;
  label: string;
  issuer: string | null;
  decimals: number;
  native: boolean;
  verified: boolean;
};

type CachedPairList = {
  pairIds: string[];
  fetchedAt: number;
};

type CachedPositions = {
  positions: LpPosition[];
  fetchedAt: number;
};

const pairListCache = new Map<string, CachedPairList>();
const positionsCache = new Map<string, CachedPositions>();
const inFlightPairLists = new Map<string, Promise<string[]>>();
const inFlightPositions = new Map<string, Promise<LpPosition[]>>();

export async function clearSoroswapLpCache(): Promise<void> {
  pairListCache.clear();
  positionsCache.clear();
  inFlightPairLists.clear();
  inFlightPositions.clear();
  try {
    const keys = await AsyncStorage.getAllKeys();
    const lpKeys = keys.filter(
      (k) => k.startsWith(PAIR_LIST_STORAGE_KEY_PREFIX) || k.startsWith(LP_POSITIONS_STORAGE_KEY_PREFIX)
    );
    if (lpKeys.length > 0) {
      await AsyncStorage.multiRemove(lpKeys);
    }
  } catch {
    // Best-effort storage clear.
  }
}

async function readStorageJson<T>(key: string): Promise<T | null> {
  try {
    const raw = await AsyncStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

async function writeStorageJson(key: string, value: unknown): Promise<void> {
  try {
    await AsyncStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage write failures must not break position discovery.
  }
}

function readError(contractId: string, method: string): Error {
  return new Error(`Could not read Soroswap ${method} from ${contractId}.`);
}

async function requiredRead(
  contractId: string,
  method: string,
  args: Parameters<typeof simulateRead>[2] = []
): Promise<unknown> {
  // One more try, so that a single dropped read does not throw away the scan.
  const value =
    (await simulateRead(contractId, method, args)) ??
    (await simulateRead(contractId, method, args));
  if (value === null) throw readError(contractId, method);
  return value;
}

function integer(value: unknown, contractId: string, method: string): bigint {
  try {
    if (typeof value === 'bigint' && value >= 0n) return value;
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
      return BigInt(value);
    if (typeof value === 'string' && /^\d+$/.test(value)) return BigInt(value);
  } catch {
    // Report the same explicit contract-read error for malformed RPC values.
  }
  throw readError(contractId, method);
}

function decimalsValue(value: unknown, contractId: string): number {
  const decimals = integer(value, contractId, 'decimals');
  if (decimals > BigInt(MAX_TOKEN_DECIMALS)) {
    throw new Error(`Unsupported token precision reported by ${contractId}.`);
  }
  return Number(decimals);
}

function formatUnits(amount: bigint, decimals: number): string {
  const scale = 10n ** BigInt(decimals);
  const whole = amount / scale;
  const fraction =
    decimals === 0 ? '' : (amount % scale).toString().padStart(decimals, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

function shortContractId(contractId: string): string {
  return contractId.length > 10 ? `${contractId.slice(0, 4)}…${contractId.slice(-4)}` : contractId;
}

function resolveKnownAsset(
  contractId: string
): { symbol: string; issuer: string | null; native: boolean } | null {
  const network = getNetwork();
  if (contractId === Asset.native().contractId(network.networkPassphrase)) {
    return { symbol: 'XLM', issuer: null, native: true };
  }

  for (const code of Object.keys(ASSET_REGISTRY)) {
    if (code === 'XLM') continue;
    const entry = ASSET_REGISTRY[code];
    if (network.name === 'mainnet' && entry.sacContractId === contractId) {
      return { symbol: code, issuer: entry.issuer, native: false };
    }
    const issuer = getAssetIssuer(code, network.name);
    if (issuer && new Asset(code, issuer).contractId(network.networkPassphrase) === contractId) {
      return { symbol: code, issuer, native: false };
    }
  }
  return null;
}

async function readUnderlyingAsset(contractId: string): Promise<UnderlyingAsset> {
  const known = resolveKnownAsset(contractId);
  if (known) {
    const decimalsRaw = await requiredRead(contractId, 'decimals');
    return {
      symbol: known.symbol,
      label: known.symbol,
      issuer: known.issuer,
      decimals: decimalsValue(decimalsRaw, contractId),
      native: known.native,
      verified: true,
    };
  }

  // Tokens not in Veil's verified asset registry are always marked unverified:
  // an arbitrary Soroban token contract can return any symbol() it chooses.
  const [symbolValue, decimalsValueResult] = await Promise.all([
    simulateRead(contractId, 'symbol', []).catch(() => null),
    requiredRead(contractId, 'decimals'),
  ]);
  const rawSymbol = typeof symbolValue === 'string' ? symbolValue.trim() : '';
  const shortId = shortContractId(contractId);
  const symbol = rawSymbol || shortId;
  const label = rawSymbol ? `${rawSymbol} (unverified · ${shortId})` : `Unverified (${shortId})`;

  return {
    symbol,
    label,
    issuer: null,
    decimals: decimalsValue(decimalsValueResult, contractId),
    native: false,
    verified: false,
  };
}

async function mapInBatches<T, R>(values: T[], fn: (value: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < values.length; i += READ_CONCURRENCY) {
    results.push(...(await Promise.all(values.slice(i, i + READ_CONCURRENCY).map(fn))));
  }
  return results;
}

function formatPercent(balance: bigint, supply: bigint): string {
  const hundredths = (balance * 10_000n) / supply;
  if (balance > 0n && hundredths === 0n) return '<0.01';
  return (Number(hundredths) / 100).toFixed(2);
}

async function readPosition(pairId: string, balance: bigint): Promise<LpPosition> {
  const [tokenAIdValue, tokenBIdValue, reserveValues, supplyValue, lpDecimalsValue] =
    await Promise.all([
      requiredRead(pairId, 'token_0'),
      requiredRead(pairId, 'token_1'),
      requiredRead(pairId, 'get_reserves'),
      requiredRead(pairId, 'total_supply'),
      requiredRead(pairId, 'decimals'),
    ]);
  if (
    typeof tokenAIdValue !== 'string' ||
    typeof tokenBIdValue !== 'string' ||
    !Array.isArray(reserveValues) ||
    reserveValues.length !== 2
  ) {
    throw readError(pairId, 'pair metadata');
  }

  const supply = integer(supplyValue, pairId, 'total_supply');
  if (supply === 0n || balance > supply) throw readError(pairId, 'total_supply');
  const reserveA = integer(reserveValues[0], pairId, 'get_reserves');
  const reserveB = integer(reserveValues[1], pairId, 'get_reserves');
  const lpDecimals = decimalsValue(lpDecimalsValue, pairId);
  const [assetA, assetB] = await Promise.all([
    readUnderlyingAsset(tokenAIdValue),
    readUnderlyingAsset(tokenBIdValue),
  ]);
  const amountA = (reserveA * balance) / supply;
  const amountB = (reserveB * balance) / supply;
  const underlyingA = formatUnits(amountA, assetA.decimals);
  const underlyingB = formatUnits(amountB, assetB.decimals);
  const hasUnverifiedToken = !assetA.verified || !assetB.verified;

  // Unverified tokens are never priced or included in USD totals.
  const [priceA, priceB] = hasUnverifiedToken
    ? [null, null]
    : await Promise.all([
        fetchPrice(assetA.symbol, assetA.issuer),
        fetchPrice(assetB.symbol, assetB.issuer),
      ]);
  const valueA = usdValue(underlyingA, priceA);
  const valueB = usdValue(underlyingB, priceB);

  return {
    pairId,
    tokenA: assetA.label,
    tokenB: assetB.label,
    tokenAVerified: assetA.verified,
    tokenBVerified: assetB.verified,
    hasUnverifiedToken,
    lpBalance: formatUnits(balance, lpDecimals),
    ownershipPercent: formatPercent(balance, supply),
    underlyingA,
    underlyingB,
    usd: valueA === null || valueB === null ? null : valueA + valueB,
  };
}

async function getCachedPairList(networkName: string): Promise<CachedPairList | null> {
  const mem = pairListCache.get(networkName);
  if (mem) return mem;

  const stored = await readStorageJson<CachedPairList>(
    `${PAIR_LIST_STORAGE_KEY_PREFIX}${networkName}`
  );
  if (
    stored &&
    Array.isArray(stored.pairIds) &&
    stored.pairIds.every((id) => typeof id === 'string') &&
    typeof stored.fetchedAt === 'number'
  ) {
    pairListCache.set(networkName, stored);
    return stored;
  }
  return null;
}

async function loadFactoryPairIds(
  networkName: 'mainnet' | 'testnet',
  factoryId: string,
  forceRefresh: boolean
): Promise<string[]> {
  const now = Date.now();
  const cached = await getCachedPairList(networkName);
  if (!forceRefresh && cached && now - cached.fetchedAt < PAIR_LIST_CACHE_TTL_MS) {
    return cached.pairIds;
  }

  const existing = inFlightPairLists.get(networkName);
  if (existing) return existing;

  const task = (async () => {
    const count = Number(
      integer(await requiredRead(factoryId, 'all_pairs_length'), factoryId, 'all_pairs_length')
    );

    // Soroswap factory pairs are append-only: reuse cached prefix when count matches or grows.
    const reusablePrefix =
      cached && cached.pairIds.length <= count ? cached.pairIds : ([] as string[]);
    if (cached && reusablePrefix.length === count) {
      const refreshed: CachedPairList = { pairIds: reusablePrefix, fetchedAt: Date.now() };
      pairListCache.set(networkName, refreshed);
      await writeStorageJson(`${PAIR_LIST_STORAGE_KEY_PREFIX}${networkName}`, refreshed);
      return reusablePrefix;
    }

    const missingIndices = Array.from(
      { length: count - reusablePrefix.length },
      (_, offset) => reusablePrefix.length + offset
    );

    let failedCount = 0;
    let firstError: unknown = null;
    // Two hundred at a time. Whichever is missing there is asked of the factory.
    const known = missingIndices.length > 0 ? await pairsByNumber(factoryId, missingIndices) : new Map<number, string>();
    const fetched = await mapInBatches(missingIndices, async (index) => {
      const there = known.get(index);
      if (there) return there;
      try {
        const pairId = await requiredRead(factoryId, 'all_pairs', [
          nativeToScVal(index, { type: 'u32' }),
        ]);
        if (typeof pairId !== 'string') throw readError(factoryId, 'all_pairs');
        return pairId;
      } catch (err) {
        failedCount += 1;
        firstError ??= err;
        console.warn(
          `[soroswap-lp] failed reading factory pair #${index}:`,
          err instanceof Error ? `${err.name}: ${err.message}` : err
        );
        return null;
      }
    });

    const newPairs = fetched.filter((id): id is string => id !== null);
    if (missingIndices.length > 0 && newPairs.length === 0 && reusablePrefix.length === 0) {
      throw firstError ?? readError(factoryId, 'all_pairs');
    }

    const combined = [...reusablePrefix, ...newPairs];
    if (failedCount === 0) {
      const next: CachedPairList = { pairIds: combined, fetchedAt: Date.now() };
      pairListCache.set(networkName, next);
      await writeStorageJson(`${PAIR_LIST_STORAGE_KEY_PREFIX}${networkName}`, next);
    }
    return combined;
  })();

  inFlightPairLists.set(networkName, task);
  try {
    return await task;
  } finally {
    inFlightPairLists.delete(networkName);
  }
}

export type LoadSoroswapLpOptions = {
  forceRefresh?: boolean;
};

/**
 * Discover held Soroswap LP positions from the active network's factory.
 * The pair list and resolved results are cached across renders so dashboard focus
 * does not re-scan hundreds of pairs against quota-limited RPC endpoints.
 * Individual pair read failures are isolated so one broken pair does not blank
 * the rest of the section.
 */
export async function loadSoroswapLpPositions(
  address: string,
  options: LoadSoroswapLpOptions = {}
): Promise<LpPosition[]> {
  const network = getNetwork();
  const networkName = network.name;
  const cacheKey = `${networkName}:${address}`;
  const now = Date.now();
  const forceRefresh = Boolean(options.forceRefresh);

  if (!forceRefresh) {
    const mem = positionsCache.get(cacheKey);
    if (mem && now - mem.fetchedAt < LP_POSITIONS_CACHE_TTL_MS) {
      return mem.positions;
    }

    const stored = await readStorageJson<CachedPositions>(
      `${LP_POSITIONS_STORAGE_KEY_PREFIX}${cacheKey}`
    );
    if (stored && Array.isArray(stored.positions) && typeof stored.fetchedAt === 'number') {
      if (now - stored.fetchedAt < LP_POSITIONS_CACHE_TTL_MS) {
        positionsCache.set(cacheKey, stored);
        return stored.positions;
      }
    }
  }

  const existing = inFlightPositions.get(cacheKey);
  if (existing) return existing;

  const task = (async () => {
    const factoryId = FACTORY_IDS[networkName];
    const pairIds = await loadFactoryPairIds(networkName, factoryId, forceRefresh);

    const owners = [
      ...new Set([
        address,
        ...(address.startsWith('C')
          ? [await getFeePayerAddress()].filter((v): v is string => !!v)
          : []),
      ]),
    ];

    let balanceSucceededCount = 0;
    let balanceFailedCount = 0;
    let firstBalanceError: unknown = null;

    const shares = await sharesIn(pairIds, owners);
    if (shares) balanceSucceededCount = pairIds.length;
    const balances = shares ? pairIds.map((pairId, i) => ({ pairId, balance: shares[i] })) : await mapInBatches(pairIds, async (pairId) => {
      try {
        const ownerBalances = await Promise.all(
          owners.map((owner) =>
            requiredRead(pairId, 'balance', [nativeToScVal(owner, { type: 'address' })]).then(
              (value) => integer(value, pairId, 'balance')
            )
          )
        );
        balanceSucceededCount += 1;
        return { pairId, balance: ownerBalances.reduce((total, held) => total + held, 0n) };
      } catch (err) {
        balanceFailedCount += 1;
        firstBalanceError ??= err;
        console.warn(
          `[soroswap-lp] failed reading balance for pair ${pairId}:`,
          err instanceof Error ? `${err.name}: ${err.message}` : err
        );
        return null;
      }
    });

    if (pairIds.length > 0 && balanceSucceededCount === 0) {
      throw firstBalanceError ?? readError(factoryId, 'balance');
    }

    const held = balances.filter(
      (position): position is { pairId: string; balance: bigint } =>
        position !== null && position.balance > 0n
    );

    let positionFailedCount = 0;
    let firstPositionError: unknown = null;
    const resolved = await mapInBatches(held, async ({ pairId, balance }) => {
      try {
        return await readPosition(pairId, balance);
      } catch (err) {
        positionFailedCount += 1;
        firstPositionError ??= err;
        console.warn(
          `[soroswap-lp] failed reading position details for pair ${pairId}:`,
          err instanceof Error ? `${err.name}: ${err.message}` : err
        );
        return null;
      }
    });

    const positions = resolved.filter((pos): pos is LpPosition => pos !== null);
    if (held.length > 0 && positions.length === 0) {
      throw firstPositionError ?? readError(held[0].pairId, 'pair metadata');
    }

    if (balanceFailedCount === 0 && positionFailedCount === 0) {
      const next: CachedPositions = { positions, fetchedAt: Date.now() };
      positionsCache.set(cacheKey, next);
      await writeStorageJson(`${LP_POSITIONS_STORAGE_KEY_PREFIX}${cacheKey}`, next);
    }

    return positions;
  })();

  inFlightPositions.set(cacheKey, task);
  try {
    return await task;
  } finally {
    inFlightPositions.delete(cacheKey);
  }
}

/**
 * Whether `owner` has a share in any of Soroswap's pools now. Rejects unless every pool
 * was looked at, because the answer decides whether an account may be left.
 */
export async function holdsSoroswapShares(owner: string): Promise<boolean> {
  const { name } = getNetwork();
  const factoryId = FACTORY_IDS[name];
  const pairIds = await loadFactoryPairIds(name, factoryId, true);
  const count = integer(await requiredRead(factoryId, 'all_pairs_length'), factoryId, 'all_pairs_length');
  if (BigInt(pairIds.length) < count) throw readError(factoryId, 'all_pairs');
  const shares =
    (await sharesIn(pairIds, [owner])) ??
    (await mapInBatches(pairIds, async (pairId) =>
      integer(await requiredRead(pairId, 'balance', [nativeToScVal(owner, { type: 'address' })]), pairId, 'balance')
    ));
  return shares.some((share) => share > 0n);
}
