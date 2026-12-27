/**
 * Verified asset registry (V176) mapping short token keys to exact issuer
 * addresses and metadata.
 *
 * A code alone is not an asset: mainnet has eight assets called USDT0 and seven
 * are impostors. Anything that names, badges, prices or classifies an asset
 * must go through `verifiedAsset`, which checks the issuer, not just the code.
 */

/**
 * Portfolio (held-asset) helpers for the mobile wallet — the native counterpart
 * of the web wallet's assets view (`frontend/wallet/app/assets/page.tsx`) and
 * its `parseTrustlines` (`frontend/wallet/lib/trustlines.ts`).
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { Asset, Horizon, StrKey } from '@stellar/stellar-sdk';

import { getNetwork, NETWORKS } from './network';

/** AsyncStorage key holding the active wallet's public key (shared with backupFile). */
export const WALLET_PUBLIC_KEY_KEY = 'invisible_wallet_public_key';

/** Subset of a Horizon balance entry we depend on. */
export interface HorizonBalanceLike {
  asset_type: string;
  asset_code?: string;
  asset_issuer?: string;
  balance: string;
}

/** Verified asset metadata structure. */
export interface RegisteredAsset {
  code: string;
  issuer: string;
  name: string;
  issuerName: string;
  homeDomain?: string;
  network: 'mainnet' | 'testnet' | 'all';
  kind: 'treasury' | 'fund' | 'equity' | 'governance' | 'stablecoin' | 'native';
  reserveXlm?: number;
  sacContractId?: string;
}

export const USDY_MAINNET_ISSUER = 'GAJMPX5NBOG6TQFPQGRABJEEB2YE7RFRLUKJDZAZGAD5GFX4J7TADAZ6';
export const USDC_MAINNET_ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
export const USDC_TESTNET_ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
export const EURC_MAINNET_ISSUER = 'GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4ITNPP2';
export const AQUA_MAINNET_ISSUER = 'GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA';
export const USDT0_MAINNET_ISSUER = 'GATISXX6BZ6NC7IKQBY37CJD4SOZL3CYZJWXEDG6JVIY4WBS6KXJHN6Q';
export const USDT0_MAINNET_SAC = 'CBSJZEIO5C7KC2SF3MKSNXXJSW5G3VTNBX4ATMKUI3B2MR4JKM4R26YF';

export const ETHERFUSE_MAINNET_ISSUER = 'GCRYUGD5NVARGXT56XEZI5CIFCQETYHAPQQTHO2O3IQZTHDH4LATMYWC';

export const ASSET_REGISTRY: Record<string, RegisteredAsset> = {
  USDC: {
    code: 'USDC',
    issuer: USDC_MAINNET_ISSUER,
    name: 'USD Coin',
    issuerName: 'Circle',
    homeDomain: 'circle.com',
    network: 'mainnet',
    kind: 'stablecoin',
    reserveXlm: 0.5,
  },
  XLM: {
    code: 'XLM',
    issuer: '',
    name: 'Stellar Lumens',
    issuerName: 'Stellar Development Foundation',
    homeDomain: 'stellar.org',
    network: 'mainnet',
    kind: 'native',
  },
  EURC: {
    code: 'EURC',
    issuer: EURC_MAINNET_ISSUER,
    name: 'EUR Coin',
    issuerName: 'Circle',
    homeDomain: 'circle.com',
    network: 'mainnet',
    kind: 'stablecoin',
    reserveXlm: 0.5,
  },
  AQUA: {
    code: 'AQUA',
    issuer: AQUA_MAINNET_ISSUER,
    name: 'Aquarius',
    issuerName: 'Aquarius',
    homeDomain: 'aqua.network',
    network: 'mainnet',
    kind: 'governance',
    reserveXlm: 0.5,
  },
  USDY: {
    code: 'USDY',
    issuer: USDY_MAINNET_ISSUER,
    name: 'Ondo US Dollar Yield',
    issuerName: 'Ondo Finance',
    homeDomain: 'ondo.finance',
    network: 'mainnet',
    kind: 'treasury',
    reserveXlm: 0.5,
  },
  USDT0: {
    code: 'USDT0',
    issuer: USDT0_MAINNET_ISSUER,
    name: 'Tether USD',
    issuerName: 'Tether',
    network: 'mainnet',
    kind: 'stablecoin',
    reserveXlm: 0.5,
    sacContractId: USDT0_MAINNET_SAC,
  },
  CETES: {
    code: 'CETES',
    issuer: ETHERFUSE_MAINNET_ISSUER,
    name: 'Mexican Treasury Certificates',
    issuerName: 'Etherfuse',
    homeDomain: 'etherfuse.com',
    network: 'mainnet',
    kind: 'treasury',
  },
  USTRY: {
    code: 'USTRY',
    issuer: ETHERFUSE_MAINNET_ISSUER,
    name: 'US Treasury Notes',
    issuerName: 'Etherfuse',
    homeDomain: 'etherfuse.com',
    network: 'mainnet',
    kind: 'treasury',
  },
  TESOURO: {
    code: 'TESOURO',
    issuer: ETHERFUSE_MAINNET_ISSUER,
    name: 'Brazilian Treasury',
    issuerName: 'Etherfuse',
    homeDomain: 'etherfuse.com',
    network: 'mainnet',
    kind: 'treasury',
  },
};

export function getRegisteredAsset(
  code: string,
  issuerOrNetwork?: string | null,
): RegisteredAsset | null {
  const upperCode = code.toUpperCase();
  const asset = ASSET_REGISTRY[upperCode];
  if (!asset) return null;

  if (issuerOrNetwork === undefined) return asset;

  if (issuerOrNetwork === 'mainnet' || issuerOrNetwork === 'testnet') {
    if (asset.network !== 'all' && asset.network !== issuerOrNetwork) {
      return null;
    }
    return asset;
  }

  if (upperCode === 'XLM' || asset.kind === 'native') {
    if (!issuerOrNetwork || issuerOrNetwork === '' || issuerOrNetwork === 'native') {
      return asset;
    }
    return null;
  }

  if (upperCode === 'USDC' && issuerOrNetwork === USDC_TESTNET_ISSUER) {
    return asset;
  }

  return asset.issuer === issuerOrNetwork ? asset : null;
}

export function getAssetIssuer(code: string, network: 'mainnet' | 'testnet' = 'mainnet'): string | null {
  if (code.toUpperCase() === 'USDC' && network === 'testnet') {
    return USDC_TESTNET_ISSUER;
  }
  const asset = getRegisteredAsset(code, network);
  if (!asset) return null;
  if (asset.network === 'mainnet' && network === 'testnet') {
    return null;
  }
  return asset.issuer;
}

export function isRegisteredIssuer(
  code: string,
  issuer: string,
  network: 'mainnet' | 'testnet' = 'mainnet',
): boolean {
  const upperCode = code.toUpperCase();
  if (upperCode === 'XLM') {
    return !issuer || issuer === '' || issuer === 'native';
  }
  if (upperCode === 'USDC') {
    return issuer === USDC_MAINNET_ISSUER || issuer === USDC_TESTNET_ISSUER;
  }
  const asset = ASSET_REGISTRY[upperCode];
  if (!asset) return false;
  if (asset.network === 'mainnet' && network === 'testnet') {
    return false;
  }
  return asset.issuer === issuer;
}

export function verifiedAsset(
  code: string,
  issuer: string | null | undefined,
  network: 'mainnet' | 'testnet' = 'mainnet',
): RegisteredAsset | null {
  if (!issuer) {
    if (code.toUpperCase() === 'XLM') return ASSET_REGISTRY.XLM;
    return null;
  }
  const registered = ASSET_REGISTRY[code.toUpperCase()];
  if (!registered || registered.code !== code) return null;
  return isRegisteredIssuer(code, issuer, network) ? registered : null;
}

export function formatAssetLabel(
  code: string,
  issuer?: string | null,
  network: 'mainnet' | 'testnet' = 'mainnet',
): string {
  const asset = verifiedAsset(code, issuer, network) ?? (code.toUpperCase() === 'XLM' ? ASSET_REGISTRY.XLM : null);
  if (asset) return asset.code;

  const shortIssuer = issuer ? `${issuer.slice(0, 4)}…` : 'unknown';
  return `Unverified: ${code.toUpperCase()} (issuer ${shortIssuer})`;
}

/**
 * Soroban SAC contract IDs for registry assets, per network. Keyed by the
 * *registered* code, so a contract ID resolved through this map always belongs
 * to a verified issuer — the whole point of the map. Mainnet values are the
 * canonical SACs (USDT0's also lives in the registry as `sacContractId`);
 * testnet's is the SDF anchor's USDC.
 */
export const KNOWN_SAC_CONTRACT_IDS: Record<'mainnet' | 'testnet', Record<string, string>> = {
  mainnet: {
    USDC: 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75',
    USDT0: USDT0_MAINNET_SAC,
  },
  testnet: {
    USDC: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
  },
};

/**
 * The Soroban SAC contract ID for a registered asset's issuer, or null when the
 * code is not registered on that network or its SAC is not pinned here.
 * Resolved from constants only — no SDK import (the web counterpart of this
 * module must stay import-free for the parity harness); a new registry entry
 * needs its SAC added to `KNOWN_SAC_CONTRACT_IDS` (or a `sacContractId` on its
 * registry entry) rather than deriving one at runtime. Mirrors
 * `frontend/wallet/lib/assets.ts` — edit both together.
 */
export function sacContractIdForCode(code: string, network: 'mainnet' | 'testnet'): string | null {
  const asset = getRegisteredAsset(code, network);
  if (!asset) return null;
  if (asset.sacContractId && network === 'mainnet') return asset.sacContractId;
  return KNOWN_SAC_CONTRACT_IDS[network][asset.code] ?? null;
}

/**
 * Reverse of the registry: the verified asset code whose SAC contract id is
 * `contractId` on `network`, or null when no registered asset derives it.
 *
 * The contract id is derived per registry entry with
 * `new Asset(code, issuer).contractId(passphrase)`, so the match is pinned by
 * issuer, never by code alone — an impostor USDC from another issuer derives a
 * different contract id and resolves to null here. The native asset is
 * included. A mainnet-only registry entry is not matched on testnet (USDC's
 * testnet issuer is the one exception, as in `getAssetIssuer`).
 */
const contractIdToCodeCache = new Map<'mainnet' | 'testnet', Map<string, string>>();

export function assetCodeForContractId(
  contractId: string,
  network: 'mainnet' | 'testnet',
): string | null {
  if (!contractId) return null;
  let byContractId = contractIdToCodeCache.get(network);
  if (!byContractId) {
    const passphrase = NETWORKS[network].networkPassphrase;
    byContractId = new Map<string, string>();
    byContractId.set(Asset.native().contractId(passphrase), 'XLM');
    for (const asset of Object.values(ASSET_REGISTRY)) {
      if (asset.kind === 'native' || !asset.issuer) continue;
      if (asset.code === 'USDC' && network === 'testnet') {
        byContractId.set(
          new Asset(asset.code, USDC_TESTNET_ISSUER).contractId(passphrase),
          asset.code,
        );
        continue;
      }
      if (asset.network !== 'all' && asset.network !== network) continue;
      byContractId.set(new Asset(asset.code, asset.issuer).contractId(passphrase), asset.code);
    }
    contractIdToCodeCache.set(network, byContractId);
  }
  return byContractId.get(contractId) ?? null;
}

/** A single non-native asset held by the wallet. */
export interface HeldAsset {
  code: string;
  issuer: string;
  balance: string;
  assetType: string;
  name?: string;
  /** How many lines of pools that use it have nothing left in them: those go when it does. */
  emptyPools?: number;
}

/**
 * Extracts the classic (non-native, non-pool-share) assets from a set of
 * Horizon balances — everything the wallet holds beyond XLM.
 */
export function parseHeldAssets(balances: HorizonBalanceLike[]): HeldAsset[] {
  return balances
    .filter(
      (b) => b.asset_type === 'credit_alphanum4' || b.asset_type === 'credit_alphanum12',
    )
    .filter((b) => b.asset_code && b.asset_issuer)
    .map((b) => ({
      code: b.asset_code as string,
      issuer: b.asset_issuer as string,
      balance: b.balance,
      assetType: b.asset_type,
    }));
}

/** Reads the active wallet's public key, or `null` when no wallet is stored. */
export async function loadWalletAddress(): Promise<string | null> {
  return AsyncStorage.getItem(WALLET_PUBLIC_KEY_KEY);
}

/** A Horizon 404 means the account isn't funded yet — an empty portfolio, not an error. */
/**
 * Whether Horizon's answer means "this account does not exist yet".
 *
 * The stellar-sdk's `NotFoundError` extends `Error`, and a class extending a
 * built-in loses its prototype chain once Babel has compiled it for Hermes — so
 * `err instanceof Error` is FALSE on device for an error whose `name` is exactly
 * 'NotFoundError'. This required it, which is why the Assets screen reported
 * "NotFoundError" as a failure for a wallet whose classic account simply does
 * not exist yet, while the dashboard — whose own copy of this check never had
 * the gate — handled the same response from the same account without complaint.
 *
 * Duck-type it: a 404, or something calling itself NotFoundError.
 */
function isAccountNotFound(err: unknown): boolean {
  const e = err as { name?: string; response?: { status?: number } };
  return e?.name === 'NotFoundError' || e?.response?.status === 404;
}


/**
 * Flags the ISSUER sets, which travel with the asset rather than the holder,
 * so they read the same for everyone who holds it.
 */
export interface HorizonIssuerFlags {
  auth_required?: boolean;
  auth_revocable?: boolean;
  auth_clawback_enabled?: boolean;
  auth_immutable?: boolean;
}

/**
 * What the issuer can do to a balance of this asset, in a sentence, or null
 * when it can do neither.
 *
 * Shares its wording with the web wallet so the two cannot drift into saying
 * different things about the same asset. It matters most for USDT0, whose
 * issuer has both flags set: the only place mobile used to say so was a line
 * inside the "enable USDT0" banner, which a holder never sees again after they
 * tap it once. This is the asset behaving as designed, not Veil holding
 * anything back.
 */
export function getAssetControlDisclosure(flags?: HorizonIssuerFlags | null): string | null {
  if (!flags) return null;
  if (flags.auth_revocable && flags.auth_clawback_enabled) {
    return 'The issuer can freeze this balance or take it back, and this is a property of the asset, not of Veil.';
  }
  if (flags.auth_clawback_enabled) {
    return 'The issuer can take this balance back, and this is a property of the asset, not of Veil.';
  }
  if (flags.auth_revocable) {
    return 'The issuer can freeze this balance, and this is a property of the asset, not of Veil.';
  }
  return null;
}

/**
 * The issuing account's flags, or null when Horizon cannot answer.
 *
 * Null means "unknown", and callers show nothing rather than implying the
 * issuer is powerless — the web wallet had a bug of exactly that shape, where
 * a Horizon failure silently dropped the disclosure.
 */
export async function fetchIssuerFlags(issuer: string): Promise<HorizonIssuerFlags | null> {
  if (!issuer) return null;
  try {
    const account = await new Horizon.Server(getNetwork().horizonUrl).loadAccount(issuer);
    return (account.flags as HorizonIssuerFlags) ?? null;
  } catch {
    return null;
  }
}

/**
 * Whether the last read found a classic account behind the address.
 *
 * A smart wallet can hold XLM in its contract with no classic account at all.
 * The dashboard reads that fine, but a trustline needs the classic account, so
 * the screen has to be able to say so rather than offering adds that fail.
 */
let lastAccountExists = true;

export function classicAccountExists(): boolean {
  return lastAccountExists;
}
/**
 * Loads every non-native asset held by `publicKey` from Horizon.
 *
 * A smart wallet's address is a CONTRACT, and Horizon only knows classic
 * accounts, so asking it about a C-address fails on every attempt — which is
 * why this screen broke on exactly the wallets it was built for. Trustlines
 * are a property of the classic account regardless (a contract holds issued
 * assets as SAC storage and needs no trustline at all), so the account to read
 * is the fee payer, which is what the dashboard has resolved all along.
 *
 * `./activity` is imported at call time, not at module load. #1120 took the
 * static edge out on purpose so the asset registry does not drag the keystore
 * into every module that reads a code or an issuer; resolving it here keeps
 * that graph clean while the behaviour comes back.
 */
export async function fetchHeldAssets(publicKey: string): Promise<HeldAsset[]> {
  // Refuse anything that is not a Stellar address at all. This screen was
  // passing the stored WebAuthn public key — `04` then 128 hex characters —
  // straight through, and Horizon answered with a bare transport error whose
  // only readable field was `name: "Unknown"`. That read as a network fault
  // for three rounds. A wrong question deserves a different answer from an
  // unreachable server.
  if (!StrKey.isValidContract(publicKey) && !StrKey.isValidEd25519PublicKey(publicKey)) {
    throw new Error(
      `"${publicKey.slice(0, 8)}…" is not a Stellar address, so there are no assets to read for it.`,
    );
  }

  let effective = publicKey;
  if (StrKey.isValidContract(publicKey)) {
    // Required at call time, with a TYPE-only import for the signature, so no
    // runtime edge is created at module load. Jest cannot run a dynamic
    // `import()` without --experimental-vm-modules; `require` is what both
    // Metro and the test environment handle.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { getFeePayerAddress } = require('./activity') as typeof import('./activity');
    const feePayer = await getFeePayerAddress();
    // No fee payer stored means no classic account exists for this wallet yet,
    // so there are no trustlines to report — empty, not broken.
    if (!feePayer) {
      lastAccountExists = false;
      return [];
    }
    effective = feePayer;
  }

  const server = new Horizon.Server(getNetwork().horizonUrl);

  // Retry once, and say what failed. Android drops one of the several Horizon
  // calls this app fires on mount with that same bare "Unknown".
  let last: unknown = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const account = await server.loadAccount(effective);
      lastAccountExists = true;
      const balances = account.balances as unknown as HorizonBalanceLike[];
      // Required here for the same reason as `./activity` above.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { emptyPoolLines } = require('../shared/lib/pools/list') as typeof import('../shared/lib/pools/list');
      return parseHeldAssets(balances).map((held) => ({ ...held, emptyPools: emptyPoolLines(balances, held).length }));
    } catch (err) {
      // Definitive, not a transport failure: the account simply is not funded.
      if (isAccountNotFound(err)) {
        lastAccountExists = false;
        return [];
      }
      last = err;
      if (attempt === 0) await new Promise((r) => setTimeout(r, 400));
    }
  }

  // Carry the cause into the message. A flat "could not reach the network" is
  // the same sentence whether Horizon is down, the URL is wrong, or the address
  // is one Horizon cannot answer for — and those need different fixes. Read the
  // fields directly rather than through `instanceof Error`, for the same Hermes
  // reason `isAccountNotFound` cannot use it.
  const e = last as { name?: string; message?: string } | null;
  const detail = [e?.name, e?.message].filter(Boolean).join(': ') || String(last ?? 'no detail');
  const which = effective === publicKey ? 'this wallet' : 'the fee payer';
  const shortId = `${effective.slice(0, 4)}…${effective.slice(-4)}`;
  console.warn(`[assets] loadAccount failed twice for ${effective} (${which}) — ${detail}`);
  throw new Error(
    `Could not read ${which} (${shortId}) from ${new URL(getNetwork().horizonUrl).host}. ${detail}`,
  );
}


/** Restored in the feat/buy-with-naira merge: main-only, used by fetchPrice. */
export function stellarAssetTypeForCode(code: string): 'credit_alphanum4' | 'credit_alphanum12' {
  if (!/^[A-Za-z0-9]{1,12}$/.test(code)) {
    throw new Error('Stellar asset codes must contain 1 to 12 alphanumeric characters.');
  }
  return code.length <= 4 ? 'credit_alphanum4' : 'credit_alphanum12';
}
