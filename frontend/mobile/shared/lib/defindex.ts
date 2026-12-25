// Copied from frontend/wallet/lib/defindex.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * Reading a DeFindex vault (github.com/defindex-io/stellar-contracts).
 *
 * A vault takes deposits of its assets and mints shares for them. The vault is
 * itself the share token (SEP-41), so a holder's shares are its `balance`. Its
 * manager moves the money between idle, in the vault itself, and the
 * strategies fixed when it was deployed. A strategy is a contract of its own
 * that puts the asset somewhere: DeFindex's Blend strategy supplies it to one
 * Blend pool, which it names in its instance storage (`Config`).
 *
 * Every function name and argument here was checked against the deployed
 * contracts with `stellar contract info interface` on 18 December 2026.
 * Reading is a simulation or a ledger read: no transaction, no fee and no key.
 * docs/DEFINDEX_EVALUATION.md has what Veil found of DeFindex on mainnet.
 */
import { Address, nativeToScVal, rpc as SorobanRpc } from '@stellar/stellar-sdk'

import { rpcOptions } from './rpcOptions'
import { readContractInstance, simulateRead, type ContractInstance } from './sorobanRead'

/** Where a vault is read. */
export type DefindexNetwork = { rpcUrl: string; networkPassphrase: string }

/** One strategy's part of an asset, as `fetch_total_managed_funds` gives it. */
export interface StrategyAllocation {
  strategy: string
  /** In the asset's smallest units. */
  amount: bigint
  paused: boolean
}

/** What a vault manages of one of its assets (`fetch_total_managed_funds`). */
export interface ManagedFunds {
  /** The asset's contract. */
  asset: string
  /** In the vault itself, in the asset's smallest units. */
  idle: bigint
  /** Out in its strategies. */
  invested: bigint
  total: bigint
  strategies: StrategyAllocation[]
}

/** A vault's fees (`get_fees`), in basis points. */
export interface VaultFees {
  /** Taken from what the vault gains: 100 is 1% of the gains. */
  vaultFeeBps: number
  /** DeFindex's part of that fee: 2000 is 20% of the fee, not of the gains. */
  protocolShareBps: number
}

/** Who can change a vault, and whether its code can be replaced. */
export interface VaultRoles {
  manager: string
  emergencyManager: string
  rebalanceManager: string
  feeReceiver: string
  /** `Upgradable` in its instance storage, fixed when it was deployed. DeFindex reads a missing flag as true. */
  upgradable: boolean
  /** Who can replace its code: the manager, since `upgrade` requires that role, or nobody when it is not upgradable. */
  upgrader: string | null
  /** The code it runs now, in hex. */
  wasmHash: string | null
}

/** One of a vault's assets and the strategies it may use for it (`get_assets`). */
export interface VaultAsset {
  asset: string
  strategies: { strategy: string; name: string; paused: boolean }[]
}

/** A holder's shares in a vault and what they are worth. */
export interface VaultHolding {
  shares: bigint
  /**
   * What the shares are worth in each of the vault's assets, in the order
   * `fetch_total_managed_funds` lists them, in each asset's smallest units.
   * Empty when the holder has no shares.
   */
  worth: bigint[]
}

/** Where a strategy puts its asset, from its instance storage. */
export interface StrategyTarget {
  strategy: string
  asset: string
  /** The Blend pool it supplies (`Config.pool`). */
  pool: string
  /** The asset's reserve in that pool (`Config.reserve_id`). */
  reserveIndex: number
  /** Who may harvest for it (`Keeper`), or null when its storage has none. */
  keeper: string | null
  /** The code it runs, in hex. */
  wasmHash: string | null
}

// ---- Reading the contracts' answers ----

type Native = Record<string, unknown>

function shapeError(what: string): Error {
  return new Error(`DeFindex answered in an unexpected shape (${what}).`)
}

function record(value: unknown, what: string): Native {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw shapeError(what)
  return value as Native
}

function list(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) throw shapeError(what)
  return value
}

function big(value: unknown, what: string): bigint {
  if (typeof value !== 'bigint') throw shapeError(what)
  return value
}

function int(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) throw shapeError(what)
  return value
}

function text(value: unknown, what: string): string {
  if (typeof value !== 'string' || value === '') throw shapeError(what)
  return value
}

function flag(value: unknown, what: string): boolean {
  if (typeof value !== 'boolean') throw shapeError(what)
  return value
}

/** A vault's `fetch_total_managed_funds` answer. */
export function parseManagedFunds(value: unknown): ManagedFunds[] {
  return list(value, 'managed funds').map((raw) => {
    const funds = record(raw, 'managed funds')
    return {
      asset: text(funds.asset, 'asset'),
      idle: big(funds.idle_amount, 'idle_amount'),
      invested: big(funds.invested_amount, 'invested_amount'),
      total: big(funds.total_amount, 'total_amount'),
      strategies: list(funds.strategy_allocations, 'strategy_allocations').map((item) => {
        const allocation = record(item, 'strategy allocation')
        return {
          strategy: text(allocation.strategy_address, 'strategy_address'),
          amount: big(allocation.amount, 'amount'),
          paused: flag(allocation.paused, 'paused'),
        }
      }),
    }
  })
}

/** A vault's `get_fees` answer: `(vault fee, DeFindex's share)`. */
export function parseVaultFees(value: unknown): VaultFees {
  const [vaultFeeBps, protocolShareBps] = list(value, 'fees')
  return { vaultFeeBps: int(vaultFeeBps, 'vault fee'), protocolShareBps: int(protocolShareBps, 'protocol fee') }
}

/** A vault's `get_assets` answer. */
export function parseVaultAssets(value: unknown): VaultAsset[] {
  return list(value, 'assets').map((raw) => {
    const set = record(raw, 'asset strategy set')
    return {
      asset: text(set.address, 'asset address'),
      strategies: list(set.strategies, 'strategies').map((item) => {
        const strategy = record(item, 'strategy')
        return {
          strategy: text(strategy.address, 'strategy address'),
          name: typeof strategy.name === 'string' ? strategy.name : '',
          paused: flag(strategy.paused, 'strategy paused'),
        }
      }),
    }
  })
}

/** Whether a vault's code can be replaced, from its instance storage. DeFindex's own default, for a vault without the flag, is true. */
export function parseUpgradable(instance: ContractInstance): boolean {
  const stored = instance.storage.Upgradable
  return stored === undefined ? true : flag(stored, 'Upgradable')
}

/** Where a strategy puts its asset, from its instance storage. */
export function parseStrategyTarget(strategy: string, instance: ContractInstance): StrategyTarget {
  const config = record(instance.storage.Config, 'strategy Config')
  const keeper = instance.storage.Keeper
  return {
    strategy,
    asset: text(config.asset, 'strategy asset'),
    pool: text(config.pool, 'strategy pool'),
    reserveIndex: int(config.reserve_id, 'strategy reserve_id'),
    keeper: typeof keeper === 'string' ? keeper : null,
    wasmHash: instance.wasmHash,
  }
}

// ---- The network ----

const server = (net: DefindexNetwork) => new SorobanRpc.Server(net.rpcUrl, rpcOptions(net.rpcUrl))

/** How long to wait before asking a DeFindex contract once more after it did not answer. */
export const ASK_AGAIN_MS = 600

/**
 * Simulates `fn` on a DeFindex contract. A read that did not answer is asked
 * once more after a moment: one read in a screen's first burst failed on
 * testnet on 18 December 2026 and answered when asked again, and a read is
 * safe to repeat. Throws when it did not answer either time.
 */
async function ask(net: DefindexNetwork, contract: string, fn: string, ...args: ReturnType<typeof nativeToScVal>[]): Promise<unknown> {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, ASK_AGAIN_MS))
    const value = await simulateRead(server(net), contract, fn, args, net.networkPassphrase)
    if (value !== null && value !== undefined) return value
  }
  throw new Error(`DeFindex contract ${contract} did not answer ${fn}.`)
}

async function instanceOf(net: DefindexNetwork, contract: string): Promise<ContractInstance> {
  const instance = await readContractInstance(server(net), contract)
  if (!instance) throw new Error(`DeFindex contract ${contract} could not be read.`)
  return instance
}

/** What a vault manages: per asset, what is idle, what is in its strategies, and how much in each. */
export async function readManagedFunds(vault: string, net: DefindexNetwork): Promise<ManagedFunds[]> {
  return parseManagedFunds(await ask(net, vault, 'fetch_total_managed_funds'))
}

/** A vault's fees. */
export async function readVaultFees(vault: string, net: DefindexNetwork): Promise<VaultFees> {
  return parseVaultFees(await ask(net, vault, 'get_fees'))
}

/** A vault's assets and the strategies it may use for each, with their names. */
export async function readVaultAssets(vault: string, net: DefindexNetwork): Promise<VaultAsset[]> {
  return parseVaultAssets(await ask(net, vault, 'get_assets'))
}

/** Who holds each of a vault's roles, and who can replace its code. */
export async function readVaultRoles(vault: string, net: DefindexNetwork): Promise<VaultRoles> {
  const [manager, emergencyManager, rebalanceManager, feeReceiver, instance] = await Promise.all([
    ask(net, vault, 'get_manager'),
    ask(net, vault, 'get_emergency_manager'),
    ask(net, vault, 'get_rebalance_manager'),
    ask(net, vault, 'get_fee_receiver'),
    instanceOf(net, vault),
  ])
  const upgradable = parseUpgradable(instance)
  const managerAddress = text(manager, 'manager')
  return {
    manager: managerAddress,
    emergencyManager: text(emergencyManager, 'emergency manager'),
    rebalanceManager: text(rebalanceManager, 'rebalance manager'),
    feeReceiver: text(feeReceiver, 'fee receiver'),
    upgradable,
    upgrader: upgradable ? managerAddress : null,
    wasmHash: instance.wasmHash,
  }
}

/** A holder's shares: the vault is the share token, so this is its `balance`. */
export async function readVaultShares(vault: string, holder: string, net: DefindexNetwork): Promise<bigint> {
  return big(await ask(net, vault, 'balance', new Address(holder).toScVal()), 'balance')
}

/**
 * What `shares` are worth in each of the vault's assets, after the fees the
 * vault has locked (`get_asset_amounts_per_shares`).
 */
export async function readSharesWorth(vault: string, shares: bigint, net: DefindexNetwork): Promise<bigint[]> {
  const worth = await ask(net, vault, 'get_asset_amounts_per_shares', nativeToScVal(shares, { type: 'i128' }))
  return list(worth, 'amounts per shares').map((amount) => big(amount, 'amount per shares'))
}

/** A holder's shares and what they are worth; the worth is not asked for when they hold none. */
export async function readVaultHolding(vault: string, holder: string, net: DefindexNetwork): Promise<VaultHolding> {
  const shares = await readVaultShares(vault, holder, net)
  return { shares, worth: shares > 0n ? await readSharesWorth(vault, shares, net) : [] }
}

/** The look-through from a strategy to the Blend pool and reserve it supplies, from its instance storage. */
export async function readStrategyTarget(strategy: string, net: DefindexNetwork): Promise<StrategyTarget> {
  return parseStrategyTarget(strategy, await instanceOf(net, strategy))
}
