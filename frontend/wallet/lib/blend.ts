import { inclusionFee } from './fees'
import {
  Account,
  rpc as SorobanRpc,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk'
import { getNetwork } from '@/lib/network'
import { freeInPool, payableFrom, takeOutPlan } from './yield/free'
import type { PoolFacts } from './yield/lend'
import { largeLenderShare } from './yield/lender'
import { BLEND_FIXED_V2, BLEND_FIXED_V21, BLEND_POOLS_MAINNET, DEPOSIT_POOLS_MAINNET, MAINNET_USDC } from './yield/mainnet'
import { BLEND_LENDING_POOLS_TESTNET } from './yield/testnet'
import { verifiedCodeForContract, type BlendReserve } from './blendReserves'
import {
  PoolV1,
  PoolV2,
  PoolContractV1,
  PoolContractV2,
  RequestType,
  type Network,
  type PoolUser,
} from '@blend-capital/blend-sdk'
import { rpcOptions } from '@/lib/rpcOptions'
import { assembleCall } from '@veil/testnet-fees'
import { notSent } from '@/lib/txFailed'
import { TX_VALID_SECONDS } from '@/lib/txValidity'
import { whenFree } from './rpcAsk'

/** The network as it is when something is read or built, never as it was when this module loaded. */
function blendNetwork(): Network {
  const net = getNetwork()
  return { rpc: net.rpcUrl, passphrase: net.networkPassphrase, opts: rpcOptions(net.rpcUrl) }
}

/** Fixed V2's own storage calls it "Fixed", so both are called what the yield screen calls them. */
const KNOWN_NAMES: Record<string, string> = Object.fromEntries([BLEND_FIXED_V21, BLEND_FIXED_V2].map(({ id, name }) => [id, name]))

/** The pools of the other network that this module knows: an id on one network means nothing on the other. */
const poolsElsewhere = (mainnet: boolean): readonly string[] =>
  mainnet ? BLEND_LENDING_POOLS_TESTNET.map((pool) => pool.id) : BLEND_POOLS_MAINNET

/** The testnet pool with this id, when it is one Veil only takes money out of (lib/yield/testnet.ts). */
const olderTestnetPool = (poolId: string) => BLEND_LENDING_POOLS_TESTNET.find((pool) => pool.id === poolId && pool.takeOutOnly)

/**
 * The Blend pools Earn and Home read on this network.
 *
 * On mainnet: Fixed v2.1, where new money goes, and Fixed V2, where Earn put
 * it before, so what a person has there is always shown and can be taken out.
 * NEXT_PUBLIC_BLEND_POOL_IDS_MAINNET can add a pool to read, and cannot take
 * either of these away. On testnet: none unless configured. Blend's testnet
 * lending pools are the yield screen's (lib/yield/testnet.ts).
 */
export function configuredPoolIds(): string[] {
  const name = getNetwork().name
  const mainnet = name === 'mainnet'
  // Per-network first, then the shared variable.
  // Next.js inlines NEXT_PUBLIC_* at build time and only when referenced
  // literally, so these cannot be composed as `NEXT_PUBLIC_..._${suffix}`.
  const perNetwork =
    mainnet
      ? process.env.NEXT_PUBLIC_BLEND_POOL_IDS_MAINNET
      : process.env.NEXT_PUBLIC_BLEND_POOL_IDS_TESTNET

  const configured = (perNetwork?.trim() || process.env.NEXT_PUBLIC_BLEND_POOL_IDS?.trim() || '')
    .split(',')
    .map((v) => v.trim())
    .filter((id) => id !== '' && !poolsElsewhere(mainnet).includes(id))
  const ids = [...new Set([...(mainnet ? BLEND_POOLS_MAINNET : []), ...configured])]

  if (ids.length === 0) {
    console.warn(`[blend] no pools configured for ${name}`)
  }

  return ids
}

export interface BlendPool {
  id: string
  name: string
  /**
   * One row per asset the pool lends, each with its own rate. There is no
   * pool-wide rate: see lib/blendReserves.ts.
   */
  reserves: BlendReserve[]
  assets: string[]
  /**
   * The pool contract's status number, or null when it was not reported.
   * Read it through `poolStatusInfo` (lib/blendStatus.ts).
   */
  status: number | null
  /** Money may only be taken out of it: on mainnet, every pool but Fixed v2.1; on testnet, TestnetV2. Not a deposit choice. */
  takeOutOnly: boolean
  /** On mainnet, what is lent out and free of the pool's USDC, and its largest lender's share, for the words before a deposit. */
  usdc?: PoolFacts
}

export interface BlendPosition {
  poolId: string
  /** Soroban contract ID of the underlying reserve asset. */
  asset: string
  /**
   * Reserve token code from the pool metadata (e.g. "USDC"), when known.
   * A code alone does not identify the asset — pair it with the issuer (or
   * resolve the contract ID against the verified registry) before treating
   * it as a specific token.
   */
  assetCode?: string
  /**
   * What the position is worth now, interest included, in the asset's smallest
   * units: its bTokens at the pool's current rate. Not what went in: that is
   * kept on the device (lib/blendDeposits.ts). The name stays for the copies
   * Home keeps on the device (lib/homeSnapshot.ts).
   */
  deposited: string
  bTokenBalance: string
  /**
   * On mainnet, what of it the pool could pay out when it was read, in the
   * asset's smallest units: `deposited`, or less when most of the pool is lent
   * out (lib/yield/free.ts).
   */
  payable?: string
}

/** The status number from a loaded pool, or null when it is missing or not a whole number. */
export function readPoolStatus(pool: { metadata?: { status?: unknown } }): number | null {
  const status = pool.metadata?.status
  return typeof status === 'number' && Number.isInteger(status) ? status : null
}

type LoadedPool = PoolV1 | PoolV2

/** What Earn shows of a loaded pool: its reserves, each with its rate. */
async function shownPool(poolId: string, pool: LoadedPool): Promise<BlendPool> {
  const net = getNetwork()
  const mainnet = net.name === 'mainnet'
  const takeOutOnly = mainnet ? !DEPOSIT_POOLS_MAINNET.includes(poolId) : olderTestnetPool(poolId) !== undefined
  const usdc = mainnet && !takeOutOnly ? pool.reserves.get(MAINNET_USDC.contract) : undefined
  const facts = usdc && (await Promise.all([freeInPool(poolId, MAINNET_USDC.contract, usdc), largeLenderShare(pool, poolId, usdc)]))
  return {
    id: poolId,
    name: KNOWN_NAMES[poolId] ?? (pool.metadata.name || poolId.slice(0, 8)),
    reserves: [...pool.reserves.values()].map((reserve) => ({
      asset: reserve.assetId,
      code: verifiedCodeForContract(reserve.assetId, mainnet ? 'mainnet' : 'testnet', net.networkPassphrase),
      supplyApy: reserve.estSupplyApy,
      totalSupplied: reserve.totalSupplyFloat(),
    })),
    assets: pool.metadata.reserveList,
    status: readPoolStatus(pool),
    takeOutOnly,
    ...(usdc && facts && { usdc: { lentOut: usdc.getUtilizationFloat(), free: facts[0], topLender: facts[1] } }),
  }
}

/** What `user` has supplied to a pool, one position for each asset. */
function positionsIn(poolId: string, pool: LoadedPool, user: PoolUser): BlendPosition[] {
  const mainnet = getNetwork().name === 'mainnet'
  return [...pool.reserves.values()]
    .map((reserve): BlendPosition | null => {
      const bTokenBalance = user.getSupplyBTokens(reserve)
      if (bTokenBalance <= 0n) return null

      const deposited = user.getSupply(reserve)

      return {
        poolId,
        asset: reserve.assetId,
        // Reserve list order from the pool metadata, not a price signal:
        // the portfolio matches the contract ID against the verified
        // registry before it ever names the token.
        assetCode: pool.metadata.reserveList[reserve.config.index],
        deposited: deposited.toString(),
        bTokenBalance: bTokenBalance.toString(),
        ...(mainnet && {
          payable: takeOutPlan(deposited, payableFrom(reserve.totalSupply(), reserve.totalLiabilities())).amount.toString(),
        }),
      }
    })
    .filter((item): item is BlendPosition => item !== null)
}

/** What Earn shows (app/earn): the pools, and what an account has lent through them. */
export interface Lending {
  /** The pools that answered. */
  pools: BlendPool[]
  positions: BlendPosition[]
  /** The pools whose positions could not be read, by name: what the account has there is not known, never nothing. */
  unread: { id: string; name: string }[]
}

/** Reads the configured pools and `address`'s money in them, each pool on its own, so one that does not answer hides only itself. */
export async function readLending(address: string): Promise<Lending> {
  const lending: Lending = { pools: [], positions: [], unread: [] }
  const read = await Promise.all(
    configuredPoolIds().map(async (poolId) => {
      try {
        const pool = await loadPool(poolId)
        const [shown, positions] = await Promise.all([
          shownPool(poolId, pool),
          pool.loadUser(address).then(
            (user) => positionsIn(poolId, pool, user),
            (err: unknown) => {
              console.warn(`[blend] failed loading positions for pool ${poolId}:`, err)
              return null
            },
          ),
        ])
        return { poolId, shown, positions }
      } catch (err) {
        console.warn(`[blend] failed loading pool ${poolId}:`, err)
        return { poolId, shown: null, positions: null }
      }
    }),
  )
  for (const { poolId, shown, positions } of read) {
    if (shown) lending.pools.push(shown)
    if (positions) lending.positions.push(...positions)
    else lending.unread.push({ id: poolId, name: shown?.name ?? KNOWN_NAMES[poolId] ?? poolId.slice(0, 8) })
  }
  return lending
}

/**
 * Load supply positions for a user across configured pools, and across
 * `extraPools` too: Home adds Blend's testnet lending pools, which the yield
 * screen lends to and Earn leaves out.
 */
export async function loadBlendPositions(
  userAddress: string,
  {
    strict = false,
    extraPools = [],
  }: {
    /** Throw when a pool cannot be read, instead of leaving its positions out. */
    strict?: boolean
    /** Pools to read besides the configured ones; a pool in both is read once. */
    extraPools?: readonly string[]
  } = {},
): Promise<BlendPosition[]> {
  const poolIds = [...new Set([...configuredPoolIds(), ...extraPools])]
  if (poolIds.length === 0) return []

  const positions = await Promise.all(
    poolIds.map(async (poolId): Promise<BlendPosition[]> => {
      try {
        const pool = await loadPool(poolId)
        return positionsIn(poolId, pool, await pool.loadUser(userAddress))
      } catch (err) {
        if (strict) throw err
        console.warn(`[blend] failed loading positions for pool ${poolId}:`, err)
        return []
      }
    })
  )

  return positions.flat()
}

interface SupplyParams {
  poolId: string
  assetContract: string
  amountInStroops: bigint
  supplierAddress: string
  sourceAddress: string
}

/**
 * Build a Blend supply (deposit) transaction XDR, on testnet, for any pool but
 * TestnetV2, which is only to take money out of. On mainnet every deposit goes
 * through putIn (lib/yield/move.ts), which checks that it is open, the amount,
 * the pool and the transaction itself, so this throws there.
 */
export async function buildBlendSupplyXdr(params: SupplyParams): Promise<string | null> {
  if (getNetwork().name === 'mainnet') throw new Error('On mainnet, Veil puts money in through one checked path only. Nothing was built.')
  const older = olderTestnetPool(params.poolId)
  if (older) throw new Error(`Veil no longer puts money into ${older.name}. You can take money out of it, or move it. Nothing was built.`)
  return buildBlendSubmitXdr({
    poolId: params.poolId,
    sourceAddress: params.sourceAddress,
    fromAddress: params.supplierAddress,
    toAddress: params.supplierAddress,
    spenderAddress: params.supplierAddress,
    requests: [{ request_type: RequestType.Supply, address: params.assetContract, amount: params.amountInStroops }],
  })
}

/** One request in a pool's `submit`: what to do, with which asset, and how much of it. */
export interface BlendRequest {
  request_type: RequestType
  /** The asset's contract. */
  address: string
  /** In the asset's smallest units, for every request type. */
  amount: bigint
}

/**
 * The request that withdraws a whole supply position worth `value`. A pool
 * reads a withdraw amount in the asset's own units, never in bTokens, and pays
 * out the whole position when asked for more than it holds (`apply_withdraw`
 * in Blend's pool contract, v1 and v2). Twice the value asks for more, however
 * much interest the position earns before the transaction lands.
 */
export function withdrawAllRequest(assetContract: string, value: bigint): BlendRequest {
  return { request_type: RequestType.Withdraw, address: assetContract, amount: value * 2n }
}

interface WithdrawAllParams {
  poolId: string
  assetContract: string
  /** What the position is worth now (`BlendPosition.deposited`). */
  value: bigint
  supplierAddress: string
  sourceAddress: string
}

/** Build a Blend transaction that withdraws `amount` of a supply position, in the asset's smallest units, and leaves the rest. */
export async function buildBlendWithdrawXdr(params: Omit<WithdrawAllParams, 'value'> & { amount: bigint }): Promise<string | null> {
  return buildBlendSubmitXdr({
    poolId: params.poolId,
    sourceAddress: params.sourceAddress,
    fromAddress: params.supplierAddress,
    toAddress: params.supplierAddress,
    spenderAddress: params.supplierAddress,
    requests: [{ request_type: RequestType.Withdraw, address: params.assetContract, amount: params.amount }],
  })
}

/** Build a Blend transaction that withdraws a whole supply position, interest included. */
export async function buildBlendWithdrawAllXdr(params: WithdrawAllParams): Promise<string | null> {
  return buildBlendSubmitXdr({
    poolId: params.poolId,
    sourceAddress: params.sourceAddress,
    fromAddress: params.supplierAddress,
    toAddress: params.supplierAddress,
    spenderAddress: params.supplierAddress,
    requests: [withdrawAllRequest(params.assetContract, params.value)],
  })
}

/** A pool, read as Blend v2 and else as v1. */
export async function loadPool(poolId: string): Promise<PoolV1 | PoolV2> {
  const network = blendNetwork()
  try {
    return await PoolV2.load(network, poolId)
  } catch {
    return PoolV1.load(network, poolId)
  }
}

interface SubmitParams {
  poolId: string
  sourceAddress: string
  fromAddress: string
  toAddress: string
  spenderAddress: string
  requests: BlendRequest[]
}

/**
 * Build one pool `submit` holding `requests`, which the pool applies in order,
 * simulated and assembled. Throws with what stopped it: "Simulation failed: …"
 * when the pool would refuse it now.
 */
export async function buildBlendSubmit(params: SubmitParams): Promise<string> {
  const net = getNetwork()
  const rpc = new SorobanRpc.Server(net.rpcUrl, rpcOptions(net.rpcUrl))
  const sourceAccount = await rpc.getAccount(params.sourceAddress)

  const submitArgs = {
    from: params.fromAddress,
    spender: params.spenderAddress,
    to: params.toAddress,
    requests: params.requests,
  }

  let submitOpXdr: string
  try {
    submitOpXdr = new PoolContractV2(params.poolId).submit(submitArgs)
  } catch {
    submitOpXdr = new PoolContractV1(params.poolId).submit(submitArgs)
  }

  const operation = xdr.Operation.fromXDR(submitOpXdr, 'base64')

  const tx = new TransactionBuilder(
    new Account(sourceAccount.accountId(), sourceAccount.sequenceNumber()),
    {
      fee: inclusionFee(),
      networkPassphrase: net.networkPassphrase,
    }
  )
    .addOperation(operation)
    .setTimeout(TX_VALID_SECONDS)
    .build()

  const sim = await whenFree(() => rpc.simulateTransaction(tx))
  if (SorobanRpc.Api.isSimulationError(sim)) {
    throw notSent(sim.error)
  }

  return assembleCall(tx, sim).toXDR()
}

/** The same, giving null when it could not be built. */
export async function buildBlendSubmitXdr(params: SubmitParams): Promise<string | null> {
  try {
    return await buildBlendSubmit(params)
  } catch (err) {
    console.warn('[blend] build submit XDR failed:', err)
    return null
  }
}
