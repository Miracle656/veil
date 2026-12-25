import { PoolV1, PoolV2, type Network } from '@blend-capital/blend-sdk';
import { Asset, StrKey } from '@stellar/stellar-sdk';

import { getNetwork } from './network';
import { usdcIssuerFor } from './receiveReadiness';

/**
 * What Blend's lending pools pay, for the places that list it. Putting money in and
 * taking it out is Yield's (services/yield.ts, services/lentBefore.ts), and nothing
 * here builds a transaction.
 */

/**
 * Resolved per call, never captured at module load.
 *
 * The network is a runtime choice in this app — `setNetwork()` persists a
 * switch and the UI re-renders — so a module-scope `getNetwork()` freezes
 * whichever chain happened to be active when this file was first imported.
 * Blend would then keep talking to the old chain after a switch.
 */
function blendNet(): Network {
  const net = getNetwork();
  return { rpc: net.rpcUrl, passphrase: net.networkPassphrase };
}

/**
 * Blend's public Fixed V2 pool on mainnet. A pool id is public and permanent,
 * so shipping it as the default means its rates show in any build rather than only
 * in one whose environment was set up right.
 *
 * Mainnet reserve check (verified on-chain against https://mainnet.sorobanrpc.com
 * on 2026-11-19 for pool CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD,
 * pool name "Fixed"):
 *   - XLM  (CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA)
 *   - USDC (CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75)
 *   - EURC (CDTKPWPLOURQA2SGTKTUQOWRCBZEORB4BWBOMJ3D3ZTQQSGE5F6JBQLV)
 */
export const DEFAULT_BLEND_MAINNET_POOL_ID =
  'CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD';

export const BLEND_FIXED_V2_MAINNET_POOL_ID = DEFAULT_BLEND_MAINNET_POOL_ID;

const DEFAULT_POOL_IDS: Record<'mainnet' | 'testnet', string> = {
  mainnet: DEFAULT_BLEND_MAINNET_POOL_ID,
  testnet: '',
};

/**
 * Pool ids are per network. A Blend pool is a contract, and a contract id on
 * testnet addresses nothing on mainnet — so one shared list cannot serve both.
 * The per-network variable wins, then the unsuffixed one, then the default.
 *
 * Every variable is read by its full literal name. Expo inlines a public env
 * var into the bundle only when the name is written out; this used to build it
 * as `EXPO_PUBLIC_BLEND_POOL_IDS_${suffix}`, which the bundler cannot see, so
 * the release APK shipped with no pools and Earn said it was unavailable on
 * mainnet while the pool was live. Tests and the dev server resolve env at
 * runtime, which is why nothing caught it before a real build.
 */
function configuredPoolIds(): string[] {
  const name = getNetwork().name;
  const perNetwork =
    name === 'mainnet'
      ? process.env.EXPO_PUBLIC_BLEND_POOL_IDS_MAINNET
      : process.env.EXPO_PUBLIC_BLEND_POOL_IDS_TESTNET;
  const configured: string =
    perNetwork?.trim() ||
    process.env.EXPO_PUBLIC_BLEND_POOL_IDS?.trim() ||
    DEFAULT_POOL_IDS[name === 'mainnet' ? 'mainnet' : 'testnet'];
  const ids = configured
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value.length > 0 && StrKey.isValidContract(value));

  if (ids.length === 0) {
    console.warn(`[blend] no pools configured for ${name}`);
  }

  return ids;
}

/** The assets this app can fund a deposit in, from either of the wallet's accounts. */
export type EarnAsset = 'XLM' | 'USDC';

/**
 * The asset a reserve lends, if it is one the wallet can deposit.
 *
 * Matched on the SAC contract id, derived from the asset and the passphrase, so
 * it cannot drift from what the pool actually lists. Anything else (EURC, a
 * testnet-only token) is left out rather than shown with a deposit button that
 * could never be funded.
 */
export function earnAssetFor(assetId: string): EarnAsset | null {
  const net = getNetwork();
  if (assetId === Asset.native().contractId(net.networkPassphrase)) return 'XLM';
  const usdcIssuer = usdcIssuerFor(net.name);
  if (!StrKey.isValidEd25519PublicKey(usdcIssuer)) return null;
  const usdc = new Asset('USDC', usdcIssuer);
  if (assetId === usdc.contractId(net.networkPassphrase)) return 'USDC';
  return null;
}

export interface BlendReserve {
  assetId: string;
  code: EarnAsset;
  /** This reserve's own supply APY, e.g. 0.042 = 4.2%. */
  supplyApy: number;
  totalSupply: string;
}

export interface BlendPool {
  id: string;
  name: string;
  /**
   * One entry per depositable reserve. A pool has no single APY: the old
   * average across reserves blended XLM, USDC and EURC into one figure that
   * matched none of them, next to a button that deposited whichever reserve
   * happened to be listed first.
   */
  reserves: BlendReserve[];
  /**
   * The pool contract's status number, or null when it was not reported.
   * Read it through `poolStatusInfo` (lib/blendStatus.ts).
   */
  status: number | null;
}

/** The status number from a loaded pool, or null when it is missing or not a whole number. */
export function readPoolStatus(pool: { metadata?: { status?: unknown } }): number | null {
  const status = pool.metadata?.status;
  return typeof status === 'number' && Number.isInteger(status) ? status : null;
}

/** Load configured Blend pools and the APY of each reserve the wallet can use. */
export async function loadBlendPools(): Promise<BlendPool[]> {
  const poolIds = configuredPoolIds();
  if (poolIds.length === 0) return [];

  const pools = await Promise.all(
    poolIds.map(async (poolId): Promise<BlendPool | null> => {
      try {
        const pool = await loadPool(poolId);
        const reserves: BlendReserve[] = [];
        for (const reserve of pool.reserves.values()) {
          const code = earnAssetFor(reserve.assetId);
          if (!code) continue;
          reserves.push({
            assetId: reserve.assetId,
            code,
            supplyApy: Number.isFinite(reserve.estSupplyApy) ? reserve.estSupplyApy : 0,
            totalSupply: reserve.totalSupply().toString(),
          });
        }

        return {
          id: pool.id,
          name: pool.metadata.name || pool.id.slice(0, 8),
          reserves,
          status: readPoolStatus(pool),
        };
      } catch (error) {
        console.warn(`[blend] failed loading pool ${poolId}:`, error);
        return null;
      }
    })
  );

  return pools.filter((pool): pool is BlendPool => pool !== null);
}

async function loadPool(poolId: string): Promise<PoolV1 | PoolV2> {
  try {
    return await PoolV2.load(blendNet(), poolId);
  } catch {
    return PoolV1.load(blendNet(), poolId);
  }
}
