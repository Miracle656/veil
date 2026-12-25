// Copied from frontend/wallet/lib/yield/labels.ts by scripts/copy-shared.mjs. Change it there, then run the script.
import { fetch } from '../onPhone'
/**
 * The labels on each place of the yield screen (/yield), and behind each,
 * "How we know": the reads anyone can repeat, with full ids, and what they
 * returned when Veil made them.
 *
 * Each place has a label for how much of it is lent out, its size and free
 * cash, its safety fund, its oracle against Veil's price guard, who can change
 * it, its code against the hash its makers publish, where the money goes, and
 * its audits. They are read fresh, by simulation, ledger reads and Horizon.
 * What only GitHub has (Blend's release, the hashes Blend and DeFindex
 * publish, the contracts' function lists, the audit reports) Veil read on
 * 18 December 2026, and each label says so.
 *
 * On mainnet a pool also has a label for who lists it, and its oracle is set
 * beside RedStone's feed: Veil's price guard is not what Blend uses there, so
 * no mainnet label names it. What mainnet's labels take from a published page
 * was read on 22 December 2026.
 *
 * Labels state facts. They never advise.
 */
import { Address, Networks, rpc as SorobanRpc, scValToNative, xdr } from '@stellar/stellar-sdk'

import {
  parseManagedFunds,
  parseStrategyTarget,
  parseUpgradable,
  parseVaultAssets,
  parseVaultFees,
  type ManagedFunds,
  type StrategyTarget,
  type VaultAsset,
  type VaultFees,
} from '../defindex'
import { verifiedCodeForContract } from '../blendReserves'
import { getNetwork, type VeilNetworkName } from '../network'
import { TESTNET_PRICE_GUARD } from '../priceGuard'
import { rpcOptions } from '../rpcOptions'
import {
  SIMULATION_SOURCE,
  formatSep40Price,
  parseSep40Decimals,
  parseSep40PriceData,
  priceGapBps,
  rescalePrice,
  sep40AssetKey,
  simulateCall,
  type Sep40Price,
} from '../sep40'
import { bytesToHex, readContractInstance, type ContractInstance } from '../sorobanRead'
import { payableFrom } from './free'
import { BLEND_FIXED_V2, BLEND_FIXED_V21 } from './mainnet'
import { placesOn, type YieldAsset } from './places'
import { BLEND_TEST_USDC, BLEND_TESTNET_MOCK_ORACLE, DEFINDEX_USDC_VAULT_TESTNET, type BlendLendingPool } from './testnet'
import { formatAmount } from './venues'

/** Where labels are read: Soroban RPC for contracts, Horizon for accounts. */
export type LabelNetwork = { rpcUrl: string; networkPassphrase: string; horizonUrl: string }

/** One read behind a label. */
export interface LabelRead {
  /** What to run to repeat it, with full ids: a stellar CLI or gh command, or a URL to open (Horizon, or a published page). */
  command: string
  /** What it returned. */
  returned: string
  /** When it was read, in Unix ms. */
  at: number
}

export type LabelId =
  | 'lent-out'
  | 'size'
  | 'safety-fund'
  /** On mainnet: who lists the pool. */
  | 'listed'
  | 'oracle'
  | 'who-can-change'
  | 'code-hash'
  | 'money-goes'
  | 'audits'

export interface LabelLink {
  title: string
  url: string
}

export interface PlaceLabel {
  id: LabelId
  /** Short, on the place: "84.59% lent out". */
  title: string
  /** What it means, in plain words. */
  text: string
  /** How we know: every read the text rests on. */
  reads: LabelRead[]
  /** The step from what the reads returned to the text, when there is one. */
  working: string | null
  /** Published sources, each checked to exist on 18 December 2026. */
  links: LabelLink[]
  /** True when a read it rests on gave no answer: the text says so and guesses nothing. */
  unread: boolean
}

/** An account's signers and thresholds, as Horizon gives them. */
export interface AccountSigners {
  thresholds: { low: number; med: number; high: number }
  signers: { signer: string; weight: number; type: string }[]
}

// ---- What only GitHub has, as Veil read it on 18 December 2026 ----

/** Blend's pool code as its GitHub release has it. Veil downloaded the file and hashed it with SHA-256. */
export const BLEND_POOL_RELEASE = {
  tag: 'v2.0.0_pool_cli22.0.1',
  file: 'pool_v2.0.0.wasm',
  sha256: 'a41fc53d6753b6c04eb15b021c55052366a4c8e0e21bc72700f461264ec1350e',
  page: 'https://github.com/blend-capital/blend-contracts-v2/releases/tag/v2.0.0_pool_cli22.0.1',
  download: 'https://github.com/blend-capital/blend-contracts-v2/releases/download/v2.0.0_pool_cli22.0.1/pool_v2.0.0.wasm',
  at: Date.UTC(2026, 11, 18, 8, 50, 7),
} as const

/** Blend's own list of its testnet contracts (blend-utils), which names the mock oracle and the pool hash. */
export const BLEND_TESTNET_LIST = {
  file: 'testnet.contracts.json',
  commit: '3e719416a3c8c3ada8cc1e82ac088953c087205d',
  page: 'https://github.com/blend-capital/blend-utils/blob/3e719416a3c8c3ada8cc1e82ac088953c087205d/testnet.contracts.json',
  lendingPoolV2: 'a41fc53d6753b6c04eb15b021c55052366a4c8e0e21bc72700f461264ec1350e',
  at: Date.UTC(2026, 11, 18, 9, 28, 8),
} as const

/** Blend's documentation of its mainnet contracts, which lists the v2.1 factory and backstop, and no pool. */
export const BLEND_MAINNET_PAGE = {
  url: 'https://docs.blend.capital/mainnet-deployments',
  at: Date.UTC(2026, 11, 22, 6, 49, 20),
} as const

/** Blend's own list of its mainnet contracts (blend-utils), which names Fixed V2 and not Fixed v2.1. */
export const BLEND_MAINNET_LIST = {
  file: 'mainnet.contracts.json',
  commit: 'd5bfbaf4fec4df66b35ff52b98b3b2db38a83c9d',
  page: 'https://github.com/blend-capital/blend-utils/blob/d5bfbaf4fec4df66b35ff52b98b3b2db38a83c9d/mainnet.contracts.json',
  at: Date.UTC(2026, 11, 22, 7, 6, 1),
} as const

/** Stellar's list of oracles, which names both feeds below on mainnet. */
export const STELLAR_ORACLES_PAGE = {
  url: 'https://developers.stellar.org/docs/data/oracles/oracle-providers',
  at: Date.UTC(2026, 11, 22, 6, 54, 24),
} as const

/** Reflector's mainnet feed for prices from exchanges outside Stellar and on it. */
export const REFLECTOR_MAINNET = 'CAFJZQWSED6YAWZU3GWRTOCNPPCGBN32L7QV43XX5LZLFTK6JLN34DLN'
/** RedStone's mainnet SEP-40 feed: what a mainnet pool's oracle is set beside. */
export const REDSTONE_MAINNET = 'CBMGLKUQZVSAIL5CPDDAWSUY7MAKXISHMOZEVLMBUWBMFGHRJSR4WYRF'

/** The code hashes DeFindex publishes for its testnet contracts. */
export const DEFINDEX_PUBLISHED = {
  file: 'public/testnet.contracts.json',
  commit: '529f7c5006387e8c59c8d68014ff87761b8a3490',
  page: 'https://github.com/defindex-io/stellar-contracts/blob/529f7c5006387e8c59c8d68014ff87761b8a3490/public/testnet.contracts.json',
  vault: 'f345228dca59c6605789620e9ec62ff4847a0927c33dac7581a955fe746016be',
  blendStrategy: '0b1f49e25e7863f06acbf5d18caf82c9ad4140a46521e209221a08aa8940a6a1',
  at: Date.UTC(2026, 11, 18, 8, 57, 35),
} as const

/** DeFindex's vault source, at the commit Veil read, for what each role may do. */
const DEFINDEX_SOURCE = {
  commit: '8cf9428f20f01732914fdcc72016ff4cb8aa05dc',
  lib: 'https://github.com/defindex-io/stellar-contracts/blob/8cf9428f20f01732914fdcc72016ff4cb8aa05dc/vault/src/lib.rs',
  access: 'https://github.com/defindex-io/stellar-contracts/blob/8cf9428f20f01732914fdcc72016ff4cb8aa05dc/vault/src/access.rs',
  at: Date.UTC(2026, 11, 18, 8, 53, 0),
} as const

/** What `stellar contract info interface` listed for a contract's code. */
interface Listing {
  upgrade: boolean
  returned: string
  at: number
}

/**
 * Function lists, by the code a contract runs, as Veil read them on
 * 18 December 2026. A label leans on one only while the contract still runs
 * that code; any other code has no list here.
 */
const LISTED: Readonly<Record<string, Listing>> = {
  [BLEND_POOL_RELEASE.sha256]: {
    upgrade: false,
    returned: '27 functions; none is an upgrade.',
    at: Date.UTC(2026, 11, 18, 9, 26, 18),
  },
  '3dcd913e4583eb1bf5cf5dc0de197c5a77d944057cc7b4d7faf0379c2cb1b348': {
    upgrade: false,
    returned:
      'get_owner, set_status(pool, pool_status), accept_admin(pool), __constructor(owner), accept_ownership, ' +
      'renounce_ownership, transfer_ownership; none is an upgrade.',
    at: Date.UTC(2026, 11, 18, 8, 52, 26),
  },
  [DEFINDEX_PUBLISHED.blendStrategy]: {
    upgrade: false,
    returned: 'asset, balance, deposit, harvest, withdraw, get_keeper, set_keeper, __constructor; none is an upgrade.',
    at: Date.UTC(2026, 11, 18, 8, 49, 30),
  },
  [DEFINDEX_PUBLISHED.vault]: {
    upgrade: true,
    returned: 'Among its functions: upgrade(new_wasm_hash), rebalance, rescue, lock_fees, set_manager, set_fee_receiver.',
    at: Date.UTC(2026, 11, 18, 8, 48, 57),
  },
}

const BLEND_AUDIT_FOLDER = 'https://github.com/blend-capital/blend-contracts-v2/tree/main/audits'

/** Blend v2's audit reports, each checked to exist on 18 December 2026. */
export const BLEND_AUDITS: readonly LabelLink[] = [
  {
    title: 'Code4rena x Blend V2 audit report',
    url: 'https://github.com/blend-capital/blend-contracts-v2/blob/main/audits/Code4rena%20x%20Blend%20V2%20audit%20report.pdf',
  },
  {
    title: 'Certora: Blend v2 security assessment (draft v3, April 2025)',
    url: 'https://github.com/blend-capital/blend-contracts-v2/blob/main/audits/Script3%20-%20Certora%20-%20Blend%20v2%20-%20Security%20Assessment%20Draft%20v3%20Report%20-%20April%202025.pdf',
  },
  {
    title: 'Certora: Blend v2 formal verification (draft v2, June 2025)',
    url: 'https://github.com/blend-capital/blend-contracts-v2/blob/main/audits/Script3%20-%20Certora%20-%20Blend%20v2%20-%20Formal%20Verification%20Draft%20v2%20Report%20-%20June%202025.pdf',
  },
  { title: 'Blend: audits and bug bounties', url: 'https://docs.blend.capital/audits-and-bug-bounties' },
]

/**
 * DeFindex's audit reports, each checked to exist on 18 December 2026.
 * Halborn's, read that day, assessed two other strategies (Kinetic, and
 * Etherfuse's stablebonds through Aquarius) at commit cdce87d of
 * stellar-strategies, not the vault or the Blend strategy this vault uses.
 */
export const DEFINDEX_AUDITS: readonly LabelLink[] = [
  {
    title: 'OtterSec: DeFindex audit (March 2025)',
    url: 'https://github.com/defindex-io/stellar-contracts/blob/main/docs/audits/2025_03_18_ottersec_defindex_audit.pdf',
  },
  {
    title: "Halborn: two other DeFindex strategies, not this vault's (August 2026)",
    url: 'https://github.com/defindex-io/stellar-contracts/blob/main/docs/audits/2026_09_07_halborn_stellar_strategies_audit.pdf',
  },
  { title: 'DeFindex: all audit reports', url: 'https://github.com/defindex-io/stellar-contracts/tree/main/docs/audits' },
]

const AUDIT_LISTINGS: Record<'blend' | 'defindex', LabelRead> = {
  blend: {
    command: 'gh api repos/blend-capital/blend-contracts-v2/contents/audits --jq ".[].name"',
    returned:
      'Code4rena x Blend V2 audit report.pdf; Script3 - Certora - Blend v2 - Formal Verification Draft v2 Report - June 2025.pdf; ' +
      'Script3 - Certora - Blend v2 - Security Assessment Draft v3 Report - April 2025.pdf',
    at: Date.UTC(2026, 11, 18, 9, 28, 8),
  },
  defindex: {
    command: 'gh api repos/defindex-io/stellar-contracts/contents/docs/audits --jq ".[].name"',
    returned: '2025_03_18_ottersec_defindex_audit.pdf; 2026_09_07_halborn_stellar_strategies_audit.pdf',
    at: Date.UTC(2026, 11, 18, 9, 28, 8),
  },
}

// ---- Words ----

/** A contract or account for people: its first and last four characters. */
const short = (id: string) => `${id.slice(0, 4)}…${id.slice(-4)}`

/** A fraction as a percentage, to two decimals without trailing zeros: 0.8459 → "84.59%", 0.1 → "10%". */
export function percent(fraction: number): string {
  return `${(fraction * 100).toFixed(2).replace(/\.?0+$/, '')}%`
}

const SCALAR_7 = 10_000_000

/** A Blend 7-decimal fixed-point number as a fraction: 9500000 → 0.95. */
const fixed7 = (value: number | bigint) => Number(value) / SCALAR_7

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err))

/** A native contract value as plain JSON: bigints as digits, bytes as hex. */
function plain(value: unknown): unknown {
  if (typeof value === 'bigint') return value.toString()
  const hex = bytesToHex(value)
  if (hex !== null) return hex
  if (Array.isArray(value)) return value.map(plain)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([name, item]) => [name, plain(item)]))
  }
  return value
}

/** What a read returned, as text. */
export function showValue(value: unknown): string {
  if (value === null || value === undefined) return 'nothing (None)'
  return JSON.stringify(plain(value))
}

const showInstance = (instance: ContractInstance) => showValue({ wasm: instance.wasmHash, storage: instance.storage })

// ---- Reads ----

/** A contract call's argument, as the CLI takes it and as the contract does. */
interface CallArg {
  name: string
  shown: string
  value: xdr.ScVal
}

const addressArg = (name: string, address: string): CallArg => ({ name, shown: address, value: new Address(address).toScVal() })

/** XLM, as a SEP-40 feed takes it, by its contract on that network. */
const xlmAsset = (contract: string): CallArg => ({
  name: 'asset',
  shown: `'{"Stellar":"${contract}"}'`,
  value: sep40AssetKey({ stellar: contract }),
})

/** The network, as the stellar CLI takes it. It knows testnet by name; for mainnet it wants an RPC, and this is a public one. */
const CLI_NETWORK: Record<VeilNetworkName, string> = {
  testnet: '--network testnet',
  mainnet: `--rpc-url https://mainnet.sorobanrpc.com --network-passphrase "${Networks.PUBLIC}"`,
}

/** The CLI command that makes the same call Veil simulates: nothing is signed or sent. */
export function invokeCommand(
  contract: string,
  fn: string,
  args: readonly Pick<CallArg, 'name' | 'shown'>[] = [],
  network: VeilNetworkName = 'testnet',
): string {
  return [
    `stellar contract invoke ${CLI_NETWORK[network]} --source ${SIMULATION_SOURCE} --send=no --id ${contract} -- ${fn}`,
    ...args.map((arg) => `--${arg.name} ${arg.shown}`),
  ].join(' ')
}

/** The CLI command that fetches a contract's instance entry: its code hash and instance storage. */
export const instanceCommand = (contract: string, network: VeilNetworkName = 'testnet') =>
  `stellar ledger entry fetch contract-data ${CLI_NETWORK[network]} --contract ${contract} --instance --output json`

const interfaceCommand = (contract: string, network: VeilNetworkName) =>
  `stellar contract info interface ${CLI_NETWORK[network]} --id ${contract}`

/** A value read, with how. `value` is null when the read gave no answer. */
interface Got<T> {
  value: T | null
  read: LabelRead
}

/** An account's signers and thresholds from Horizon's account JSON; null when it is not one. */
export function parseHorizonAccount(body: unknown): AccountSigners | null {
  if (!body || typeof body !== 'object') return null
  const { thresholds, signers } = body as { thresholds?: unknown; signers?: unknown }
  if (!thresholds || typeof thresholds !== 'object' || !Array.isArray(signers)) return null
  const { low_threshold: low, med_threshold: med, high_threshold: high } = thresholds as Record<string, unknown>
  if (typeof low !== 'number' || typeof med !== 'number' || typeof high !== 'number') return null
  const parsed: AccountSigners['signers'] = []
  for (const item of signers) {
    const { key: signer, weight, type } = (item ?? {}) as Record<string, unknown>
    if (typeof signer !== 'string' || typeof weight !== 'number') return null
    parsed.push({ signer, weight, type: typeof type === 'string' ? type : '' })
  }
  return { thresholds: { low, med, high }, signers: parsed }
}

const showSigners = ({ thresholds, signers }: AccountSigners) =>
  `signers: ${signers.map((s) => `${s.signer} weight ${s.weight}`).join(', ') || 'none'}; ` +
  `thresholds: low ${thresholds.low}, medium ${thresholds.med}, high ${thresholds.high}`

/** Reads for one set of labels. Each is made once, however many labels rest on it. */
function reader(net: LabelNetwork) {
  const made = new Map<string, Promise<Got<unknown>>>()
  const once = <T>(command: string, work: () => Promise<Got<T>>): Promise<Got<T>> => {
    let promise = made.get(command) as Promise<Got<T>> | undefined
    if (!promise) {
      promise = work()
      made.set(command, promise as Promise<Got<unknown>>)
    }
    return promise
  }
  const missing = <T>(command: string, why: string): Got<T> => ({ value: null, read: { command, returned: `No answer: ${why}`, at: Date.now() } })
  const rpc = new SorobanRpc.Server(net.rpcUrl, rpcOptions(net.rpcUrl))
  // By the passphrase, which is what a contract id belongs to.
  const network: VeilNetworkName = net.networkPassphrase === Networks.PUBLIC ? 'mainnet' : 'testnet'
  const { asset, xlm } = placesOn(network)

  return {
    network,
    /** The USDC the places hold there. */
    asset: asset as YieldAsset,
    /** XLM, as that network's feeds take it. */
    xlm: xlmAsset(xlm),
    /** A contract call, by simulation. */
    call(contract: string, fn: string, args: readonly CallArg[] = []): Promise<Got<xdr.ScVal>> {
      const command = invokeCommand(contract, fn, args, network)
      return once(command, async () => {
        try {
          const retval = await simulateCall(contract, fn, args.map((arg) => arg.value), net)
          if (!retval) return missing<xdr.ScVal>(command, 'the call failed.')
          return { value: retval, read: { command, returned: showValue(scValToNative(retval)), at: Date.now() } }
        } catch (err) {
          return missing<xdr.ScVal>(command, messageOf(err))
        }
      })
    },
    /** A contract's instance entry. */
    instance(contract: string): Promise<Got<ContractInstance>> {
      const command = instanceCommand(contract, network)
      return once(command, async () => {
        const instance = await readContractInstance(rpc, contract)
        if (!instance) return missing<ContractInstance>(command, 'the entry could not be read.')
        return { value: instance, read: { command, returned: showInstance(instance), at: Date.now() } }
      })
    },
    /** An account's signers and thresholds, from Horizon. */
    account(address: string): Promise<Got<AccountSigners>> {
      const command = `${net.horizonUrl.replace(/\/$/, '')}/accounts/${address}`
      return once(command, async () => {
        try {
          const res = await fetch(command)
          if (!res.ok) return missing<AccountSigners>(command, `Horizon answered ${res.status}.`)
          const account = parseHorizonAccount(await res.json())
          if (!account) return missing<AccountSigners>(command, 'Horizon answered in an unexpected shape.')
          return { value: account, read: { command, returned: showSigners(account), at: Date.now() } }
        } catch (err) {
          return missing<AccountSigners>(command, messageOf(err))
        }
      })
    },
  }
}

type Reader = ReturnType<typeof reader>

/** The read behind a function list, when Veil has one for this code. */
function listingRead(contract: string, wasmHash: string | null, network: VeilNetworkName = 'testnet'): { listing: Listing; read: LabelRead } | null {
  const listing = wasmHash ? LISTED[wasmHash] : undefined
  if (!listing || !wasmHash) return null
  return {
    listing,
    read: { command: interfaceCommand(contract, network), returned: `${listing.returned} (code ${wasmHash})`, at: listing.at },
  }
}

const unreadLabel = (id: LabelId, title: string, reads: LabelRead[], what: string): PlaceLabel => ({
  id,
  title,
  text: `Could not read ${what} just now.`,
  reads,
  working: null,
  links: [],
  unread: true,
})

const native = (got: Got<xdr.ScVal>): unknown => (got.value ? scValToNative(got.value) : null)

// ---- Accounts ----

/**
 * The fewest of an account's signers that can act for it in a contract call,
 * which asks for its medium threshold, and at least one signature. Null when
 * all its signers together cannot.
 */
export function keysNeeded({ thresholds, signers }: AccountSigners): number | null {
  const target = Math.max(thresholds.med, 1)
  const weights = signers.map((s) => s.weight).filter((weight) => weight > 0).sort((a, b) => b - a)
  let total = 0
  for (let i = 0; i < weights.length; i++) {
    total += weights[i]
    if (total >= target) return i + 1
  }
  return null
}

/** Whether one signature can act for an account, in words. */
export function signersText(account: AccountSigners): string {
  const needed = keysNeeded(account)
  const signing = account.signers.filter((s) => s.weight > 0).length
  if (needed === 1) return 'is a single key: one signature is enough to act for it'
  if (needed === null) return 'cannot act at all: its signers together do not reach its threshold'
  return `needs ${needed} of its ${signing} signers to act`
}

// ---- Pools ----

/** Blend v2 keeps b_rate and d_rate with 12 decimals. */
const RATE_SCALAR = 10n ** 12n

interface ReserveTotals {
  /** All supplied, interest included, in the asset's smallest units. */
  supply: bigint
  /** All borrowed, interest included. */
  borrowed: bigint
  /** The most of the supply borrowing may reach: 0.95 is 95%. */
  maxUtil: number
}

/** A pool's `get_reserve` answer as totals, rounded as the pool rounds them. */
export function reserveTotals(value: unknown): ReserveTotals | null {
  const { config, data } = (value ?? {}) as { config?: Record<string, unknown>; data?: Record<string, unknown> }
  if (!config || !data) return null
  const { b_rate: bRate, b_supply: bSupply, d_rate: dRate, d_supply: dSupply } = data
  const maxUtil = config.max_util
  if (typeof bRate !== 'bigint' || typeof bSupply !== 'bigint' || typeof dRate !== 'bigint' || typeof dSupply !== 'bigint') return null
  if (typeof maxUtil !== 'number') return null
  return {
    supply: (bSupply * bRate) / RATE_SCALAR,
    borrowed: (dSupply * dRate + RATE_SCALAR - 1n) / RATE_SCALAR,
    maxUtil: fixed7(maxUtil),
  }
}

interface PoolInstanceFacts {
  admin: string | null
  backstop: string | null
  /** The share of interest the backstop takes: 0.1 is 10%. */
  backstopRate: number | null
  oracle: string | null
  name: string | null
  /** The pool's status number: above 1, nobody can borrow. */
  status: number | null
}

function poolInstanceFacts(instance: ContractInstance): PoolInstanceFacts {
  const { Admin: admin, Backstop: backstop, Config: config, Name: name } = instance.storage
  const { bstop_rate: rate, oracle, status } = (config && typeof config === 'object' ? config : {}) as Record<string, unknown>
  return {
    admin: typeof admin === 'string' ? admin : null,
    backstop: typeof backstop === 'string' ? backstop : null,
    backstopRate: typeof rate === 'number' ? fixed7(rate) : null,
    oracle: typeof oracle === 'string' ? oracle : null,
    name: typeof name === 'string' ? name : null,
    status: typeof status === 'number' ? status : null,
  }
}

/** The pool hash a Blend factory deploys, from its instance storage (`PoolMeta.pool_hash`). */
function factoryPoolHash(instance: ContractInstance): string | null {
  const meta = instance.storage.PoolMeta
  return meta && typeof meta === 'object' ? bytesToHex((meta as Record<string, unknown>).pool_hash) : null
}

interface BackstopFacts {
  /** Backstop tokens held for the pool, 7 decimals. */
  tokens: bigint
  /** What the backstop prices one token at, in USDC, 7 decimals. */
  spotPrice: bigint
  /** The share of it queued to leave: 0.0415 is 4.15%. */
  queued: number
}

function backstopFacts(value: unknown): BackstopFacts | null {
  const { tokens, token_spot_price: spotPrice, q4w_pct: queued } = (value ?? {}) as Record<string, unknown>
  if (typeof tokens !== 'bigint' || typeof spotPrice !== 'bigint') return null
  if (typeof queued !== 'bigint' && typeof queued !== 'number') return null
  return { tokens, spotPrice, queued: fixed7(queued) }
}

/** An asset by the name Veil has verified its contract to be, else by its id. */
const nameOfAsset = (contract: string, network: VeilNetworkName = 'testnet') =>
  verifiedCodeForContract(contract, network, network === 'mainnet' ? Networks.PUBLIC : Networks.TESTNET) ?? short(contract)

/** A Blend pool on testnet, by name: the listed name, else the name in its storage, else its id. */
function poolNameOf(pool: string, instance: ContractInstance | null): string {
  const listed = placesOn('testnet').places.find((place) => place.id === pool)
  if (listed) return listed.name
  const stored = instance?.storage.Name
  return typeof stored === 'string' ? stored : short(pool)
}

/** A SEP-40 price from a `lastprice` and a `decimals` read; null when either gave none. */
function priceFrom(lastprice: Got<xdr.ScVal>, decimals: Got<xdr.ScVal>): Sep40Price | null {
  const data = lastprice.value ? parseSep40PriceData(lastprice.value) : null
  const places = decimals.value ? parseSep40Decimals(decimals.value) : null
  return data && places !== null ? { ...data, decimals: places } : null
}

/**
 * How far a pool oracle's price is from the guard's, in words: "259.87% above
 * the guard's, 3.60 times it". The times are given from twice up. `whose` is
 * the price it is set beside.
 */
export function describeGap(price: Sep40Price, guard: Sep40Price, whose = "the guard's"): { bps: bigint; words: string; short: string } {
  const bps = priceGapBps(price, guard)
  if (bps === 0n) return { bps, words: `the same as ${whose}, to 0.01%`, short: 'matches' }
  const side = bps > 0n ? 'above' : 'below'
  const size = percent(Number(bps < 0n ? -bps : bps) / 10_000)
  const decimals = Math.max(price.decimals, guard.decimals)
  const hundredths = (rescalePrice(price, decimals) * 100n + rescalePrice(guard, decimals) / 2n) / rescalePrice(guard, decimals)
  const times = hundredths >= 200n ? `, ${(Number(hundredths) / 100).toFixed(2)} times it` : ''
  return { bps, words: `${size} ${side} ${whose}${times}`, short: `${size} ${side}` }
}

/** The oracle reads for XLM: the pool oracle's and that of the feed it is set beside, on testnet Veil's price guard. */
async function oracleReads(read: Reader, oracle: string, beside: string = TESTNET_PRICE_GUARD) {
  const [poolPrice, poolDecimals, guardPrice, guardDecimals] = await Promise.all([
    read.call(oracle, 'lastprice', [read.xlm]),
    read.call(oracle, 'decimals'),
    read.call(beside, 'lastprice', [read.xlm]),
    read.call(beside, 'decimals'),
  ])
  const gots = [poolPrice, poolDecimals, guardPrice, guardDecimals]
  return {
    reads: gots.map((got) => got.read),
    failed: gots.some((got) => got.value === null),
    pool: priceFrom(poolPrice, poolDecimals),
    guard: priceFrom(guardPrice, guardDecimals),
  }
}

/** Whose price is missing, or how far apart the two are, as a sentence or two. */
function oracleSentences(subject: string, oracle: string, pool: Sep40Price | null, guard: Sep40Price | null): { text: string; gap: string | null } {
  const mock =
    oracle === BLEND_TESTNET_MOCK_ORACLE ? ` Blend's own list of its testnet contracts names this oracle "oraclemock".` : ''
  if (!pool) return { text: `${subject}'s oracle, ${short(oracle)}, gave no price for XLM.${mock}`, gap: null }
  const poolSays = `${subject} prices XLM at $${formatSep40Price(pool)}, from its oracle ${short(oracle)}.`
  if (!guard) return { text: `${poolSays} Veil's price guard gave no price for XLM, so there is nothing to compare.${mock}`, gap: null }
  const gap = describeGap(pool, guard)
  return {
    text: `${poolSays} Veil's price guard has $${formatSep40Price(guard)}. The pool's price is ${gap.words}.${mock}`,
    gap: gap.short,
  }
}

async function poolLentOut(read: Reader, pool: BlendLendingPool): Promise<PlaceLabel> {
  const reserve = await read.call(pool.id, 'get_reserve', [addressArg('asset', read.asset.contract)])
  const totals = reserveTotals(native(reserve))
  if (!totals) return unreadLabel('lent-out', 'Lent out: not read', [reserve.read], `how much of ${pool.name} is lent out`)
  const lent = totals.supply > 0n ? Number(totals.borrowed) / Number(totals.supply) : 0
  // A mainnet pool can be on ice, and then its limit on borrowing says nothing of what happens now.
  const instance = read.network === 'mainnet' ? await read.instance(pool.id) : null
  const paused = ((instance?.value && poolInstanceFacts(instance.value).status) ?? 0) > 1
  return {
    id: 'lent-out',
    title: `${percent(lent)} lent out`,
    text:
      `${percent(lent)} of the ${read.asset.label} in ${pool.name} is lent out. ` +
      (paused ? 'New borrowing is paused there now.' : `Borrowers can take up to ${percent(totals.maxUtil)} of it.`),
    reads: instance ? [reserve.read, instance.read] : [reserve.read],
    working:
      `Lent: d_supply × d_rate ÷ 10^12 = ${formatAmount(totals.borrowed)}. Supplied: b_supply × b_rate ÷ 10^12 = ${formatAmount(totals.supply)}. ` +
      `${formatAmount(totals.borrowed)} ÷ ${formatAmount(totals.supply)} = ${percent(lent)}. max_util ${Math.round(totals.maxUtil * SCALAR_7)} ÷ 10^7 = ${percent(totals.maxUtil)}.`,
    links: [],
    unread: false,
  }
}

async function poolSize(read: Reader, pool: BlendLendingPool): Promise<PlaceLabel> {
  const reserve = await read.call(pool.id, 'get_reserve', [addressArg('asset', read.asset.contract)])
  const totals = reserveTotals(native(reserve))
  if (!totals) return unreadLabel('size', 'Size: not read', [reserve.read], `the size of ${pool.name}`)
  const mainnet = read.network === 'mainnet'
  const unlent = totals.supply > totals.borrowed ? totals.supply - totals.borrowed : 0n
  const free = mainnet ? payableFrom(totals.supply, totals.borrowed) : unlent
  return {
    id: 'size',
    title: `${formatAmount(totals.supply)} in, ${formatAmount(free)} free`,
    text:
      `${pool.name} holds ${formatAmount(totals.supply)} ${read.asset.label}, interest included. ` +
      (mainnet
        ? `${formatAmount(free)} of it can be withdrawn now, by everyone in the pool together. A larger withdrawal waits until borrowers repay or others lend more.`
        : `${formatAmount(free)} of it is not lent out: that much can be withdrawn now.`),
    reads: [reserve.read],
    working:
      `Free: ${formatAmount(totals.supply)} supplied − ${formatAmount(totals.borrowed)} lent = ${formatAmount(unlent)}` +
      (mainnet ? `, less ${formatAmount(unlent - free)} that must stay, since the pool pays only while under 100% lent out.` : '.'),
    links: [],
    unread: false,
  }
}

async function poolSafetyFund(read: Reader, pool: BlendLendingPool): Promise<PlaceLabel> {
  const instance = await read.instance(pool.id)
  const facts = instance.value ? poolInstanceFacts(instance.value) : null
  if (!facts?.backstop || facts.backstopRate === null) {
    return unreadLabel('safety-fund', 'Safety fund: not read', [instance.read], `${pool.name}'s safety fund`)
  }
  const data = await read.call(facts.backstop, 'pool_data', [addressArg('pool', pool.id)])
  const backstop = backstopFacts(native(data))
  const reads = [instance.read, data.read]
  if (!backstop) return unreadLabel('safety-fund', 'Safety fund: not read', reads, `${pool.name}'s safety fund`)
  const value = (backstop.tokens * backstop.spotPrice) / BigInt(SCALAR_7)
  const worthless = value === 0n
  const queued = backstop.queued > 0 ? `${percent(backstop.queued)} of it is queued to leave.` : 'None of it is queued to leave.'
  return {
    id: 'safety-fund',
    title: worthless ? 'Its safety fund is worth nothing now' : `Safety fund takes ${percent(facts.backstopRate)} of interest`,
    text:
      `Its safety fund is Blend's backstop, ${short(facts.backstop)}: if borrowers do not repay, it pays first. ` +
      `For ${pool.name} it holds ${formatAmount(backstop.tokens)} backstop tokens, which it prices at ` +
      `${formatAmount(backstop.spotPrice, 7, 4)} USDC each: ${formatAmount(value)} USDC in all. ` +
      (worthless ? 'So nothing stands before suppliers if borrowers do not repay. ' : '') +
      `It takes ${percent(facts.backstopRate)} of the interest borrowers pay. ${queued}`,
    reads,
    working:
      `${formatAmount(backstop.tokens)} tokens × ${formatAmount(backstop.spotPrice, 7, 4)} (token_spot_price ÷ 10^7) = ${formatAmount(value)}. ` +
      `bstop_rate ÷ 10^7 = ${percent(facts.backstopRate)}. q4w_pct ÷ 10^7 = ${percent(backstop.queued)}.`,
    links: [],
    unread: false,
  }
}

/** The oracles an oracle contract takes its prices from (`oracles`), by contract; null when it did not say. */
function sourcesOf(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null
  const ids = value.map((item: unknown) => (item as { address?: unknown } | null)?.address)
  return ids.every((id): id is string => typeof id === 'string') ? ids : null
}

/** A mainnet pool's oracle: which it is, whose prices it passes on, and how XLM's stands beside RedStone's. */
async function mainnetOracle(read: Reader, pool: BlendLendingPool): Promise<PlaceLabel> {
  const instance = await read.instance(pool.id)
  const oracle = instance.value ? poolInstanceFacts(instance.value).oracle : null
  if (!oracle) return unreadLabel('oracle', 'Oracle: not read', [instance.read], `${pool.name}'s oracle`)
  const [prices, sources] = await Promise.all([oracleReads(read, oracle, REDSTONE_MAINNET), read.call(oracle, 'oracles')])
  const reads = [instance.read, sources.read, ...prices.reads]
  const from = sourcesOf(native(sources))
  if (!prices.pool || !from || from.length === 0) return unreadLabel('oracle', 'Oracle: not read', reads, `${pool.name}'s oracle`)
  reads.push({
    command: STELLAR_ORACLES_PAGE.url,
    returned: `Mainnet: Reflector ${REFLECTOR_MAINNET}; RedStone SEP-40 ${REDSTONE_MAINNET}.`,
    at: STELLAR_ORACLES_PAGE.at,
  })
  const named = from.map((id) => (id === REFLECTOR_MAINNET ? `Reflector's feed, ${short(id)}` : short(id)))
  const gap = prices.guard ? describeGap(prices.pool, prices.guard, "RedStone's") : null
  return {
    id: 'oracle',
    title: gap ? (gap.bps === 0n ? "Oracle matches RedStone's price" : `Oracle ${gap.short} RedStone's price`) : 'Oracle: no price to compare',
    text:
      `${pool.name} prices XLM at $${formatSep40Price(prices.pool)}, from its oracle ${short(oracle)}. ` +
      `That oracle takes its prices from ${from.length === 1 ? `one source, ${named[0]}` : joinWords(named)}. ` +
      (prices.guard && gap
        ? `RedStone, which the pool does not use, has $${formatSep40Price(prices.guard)}. The pool's price is ${gap.words}. `
        : 'RedStone gave no price for XLM, so there is nothing to compare. ') +
      "The pool prices borrowers' collateral and debts at its oracle's prices, to decide who can be liquidated. " +
      'A wrong price can leave debts unpaid: the safety fund covers them first, and suppliers bear what it cannot.',
    reads,
    working: prices.guard
      ? `(${prices.pool.price} ÷ 10^${prices.pool.decimals}) against (${prices.guard.price} ÷ 10^${prices.guard.decimals}): ` +
        `${priceGapBps(prices.pool, prices.guard)} basis points of RedStone's price.`
      : null,
    links: [{ title: "Stellar's list of oracles", url: STELLAR_ORACLES_PAGE.url }],
    unread: false,
  }
}

/** Who lists a mainnet pool: Blend's published pages, the factory they name, and whether Blend's backstop rewards it. */
async function mainnetListed(read: Reader, pool: BlendLendingPool): Promise<PlaceLabel> {
  const known = [BLEND_FIXED_V21, BLEND_FIXED_V2].find(({ id }) => id === pool.id)
  if (!known) return unreadLabel('listed', 'Who lists it: not read', [], `who lists ${pool.name}`)
  const [deployed, zone] = await Promise.all([
    read.call(known.factory, 'is_pool', [addressArg('pool', pool.id)]),
    read.call(known.backstop, 'reward_zone'),
  ])
  const inBlendList = known.id === BLEND_FIXED_V2.id
  const published: LabelRead = inBlendList
    ? {
        command: `gh api "repos/blend-capital/blend-utils/contents/${BLEND_MAINNET_LIST.file}?ref=${BLEND_MAINNET_LIST.commit}" -H "Accept: application/vnd.github.raw"`,
        returned: `ids.FixedV2: ${known.id}; ids.poolFactoryV2: ${known.factory}; ids.backstopV2: ${known.backstop}`,
        at: BLEND_MAINNET_LIST.at,
      }
    : {
        command: BLEND_MAINNET_PAGE.url,
        returned: `v2.1 Mainnet: Pool Factory ${known.factory}; Backstop ${known.backstop}. No pool is listed.`,
        at: BLEND_MAINNET_PAGE.at,
      }
  const reads = [published, deployed.read, zone.read]
  const isPool = native(deployed)
  if (typeof isPool !== 'boolean') return unreadLabel('listed', 'Who lists it: not read', reads, `whether Blend's factory deployed ${pool.name}`)
  const zonePools = native(zone)
  const rewarded = Array.isArray(zonePools)
    ? zonePools.includes(pool.id)
      ? " It is in its backstop's reward zone, the pools that can earn BLND."
      : " It is not in its backstop's reward zone, the pools that can earn BLND."
    : ' Whether it can earn BLND could not be read.'
  return {
    id: 'listed',
    title: isPool ? (inBlendList ? "On Blend's own list" : "Deployed by Blend's factory") : "Not from Blend's factory",
    text:
      (inBlendList
        ? `Blend's list of its mainnet contracts names this pool, as FixedV2, and its factory, ${short(known.factory)}. `
        : `Blend's documentation names ${short(known.factory)} as its v2.1 pool factory on mainnet. It lists Blend's contracts, not pools, so it does not name ${pool.name}. `) +
      (isPool ? 'That factory says it deployed this pool.' : 'That factory says it did not deploy this pool.') +
      rewarded,
    reads,
    working: null,
    links: [inBlendList ? { title: "Blend's mainnet contracts (blend-utils)", url: BLEND_MAINNET_LIST.page } : { title: 'Blend: mainnet deployments', url: BLEND_MAINNET_PAGE.url }],
    unread: false,
  }
}

async function poolOracle(read: Reader, pool: BlendLendingPool): Promise<PlaceLabel> {
  const instance = await read.instance(pool.id)
  const oracle = instance.value ? poolInstanceFacts(instance.value).oracle : null
  if (!oracle) return unreadLabel('oracle', 'Oracle: not read', [instance.read], `${pool.name}'s oracle`)
  const prices = await oracleReads(read, oracle)
  const reads = [instance.read, ...prices.reads]
  if (prices.failed) return unreadLabel('oracle', 'Oracle: not read', reads, `${pool.name}'s oracle or Veil's price guard`)
  const { text, gap } = oracleSentences(pool.name, oracle, prices.pool, prices.guard)
  return {
    id: 'oracle',
    title: gap ? `Oracle ${gap} Veil's guard` : 'Oracle: no price to compare',
    text:
      `${text} The pool prices borrowers' collateral and debts at its oracle's prices, to decide who can be liquidated. ` +
      'A wrong price can leave debts unpaid: the safety fund covers them first, and suppliers bear what it cannot.',
    reads: oracle === BLEND_TESTNET_MOCK_ORACLE ? [...reads, blendListRead()] : reads,
    working:
      prices.pool && prices.guard
        ? `(${prices.pool.price} ÷ 10^${prices.pool.decimals}) against (${prices.guard.price} ÷ 10^${prices.guard.decimals}): ` +
          `${priceGapBps(prices.pool, prices.guard)} basis points of the guard's price.`
        : null,
    links: oracle === BLEND_TESTNET_MOCK_ORACLE ? [{ title: "Blend's testnet contracts (blend-utils)", url: BLEND_TESTNET_LIST.page }] : [],
    unread: false,
  }
}

const blendListRead = (): LabelRead => ({
  command: `gh api repos/blend-capital/blend-utils/contents/${BLEND_TESTNET_LIST.file} -H "Accept: application/vnd.github.raw"`,
  returned: `ids.oraclemock: ${BLEND_TESTNET_MOCK_ORACLE}; hashes.lendingPoolV2: ${BLEND_TESTNET_LIST.lendingPoolV2}`,
  at: BLEND_TESTNET_LIST.at,
})

async function poolChangers(read: Reader, pool: BlendLendingPool): Promise<PlaceLabel> {
  const instance = await read.instance(pool.id)
  const admin = instance.value ? poolInstanceFacts(instance.value).admin : null
  if (!instance.value || !admin) return unreadLabel('who-can-change', 'Who can change it: not read', [instance.read], `${pool.name}'s admin`)
  const listed = listingRead(pool.id, instance.value.wasmHash, read.network)
  const codeSentence = listed
    ? listed.listing.upgrade
      ? 'Its code has an upgrade function.'
      : 'Nobody can replace its code: the pool has no upgrade function.'
    : 'Veil has no function list for the code it runs.'
  const codeReads = listed ? [listed.read] : []

  if (addressKind(admin) === 'account') {
    const account = await read.account(admin)
    const reads = [instance.read, account.read, ...codeReads]
    if (!account.value) return unreadLabel('who-can-change', 'Who can change it: not read', reads, `the signers of ${pool.name}'s admin`)
    const issuer = admin === read.asset.issuer ? ` The same key issues ${read.asset.label}.` : ''
    const working = `Soroban asks an account for its medium threshold, and at least one signature: ${showSigners(account.value)}.`
    if (keysNeeded(account.value) === null) {
      return {
        id: 'who-can-change',
        title: 'Its admin cannot act',
        text:
          `Only its admin, ${short(admin)}, could change the pool's settings, its reserves and its status, or hand the pool to a new admin. ` +
          `That admin ${signersText(account.value)}. ${codeSentence}`,
        reads,
        working,
        links: [],
        unread: false,
      }
    }
    const single = keysNeeded(account.value) === 1
    return {
      id: 'who-can-change',
      title: single ? 'One key can change it' : `Its admin ${signersText(account.value).replace(/ to act$/, '')}`,
      text:
        `Its admin, ${short(admin)}, can change the pool's settings, its reserves and its status, and hand the pool to a new admin. ` +
        `That admin ${signersText(account.value)}.${issuer} ${codeSentence}`,
      reads,
      working,
      links: [],
      unread: false,
    }
  }

  // A contract is the admin: what it can do to the pool is what its own functions do.
  const [owner, adminInstance] = await Promise.all([read.call(admin, 'get_owner'), read.instance(admin)])
  const adminCode = listingRead(admin, adminInstance.value?.wasmHash ?? null, read.network)
  const ownerAddress = native(owner)
  const reads = [instance.read, adminInstance.read, ...(adminCode ? [adminCode.read] : []), owner.read]
  if (typeof ownerAddress !== 'string') {
    return unreadLabel('who-can-change', 'Who can change it: not read', reads, `the owner of ${pool.name}'s admin contract`)
  }
  const account = await read.account(ownerAddress)
  reads.push(account.read, ...codeReads)
  if (!account.value) return unreadLabel('who-can-change', 'Who can change it: not read', reads, `the signers of ${pool.name}'s admin`)
  const powers = adminCode
    ? `That contract's functions are ${adminCode.listing.returned.replace(/; none is an upgrade\.$/, '')}: ` +
      "through it, the pool's status can be set, and none of the pool's settings or reserves can be changed."
    : 'Veil has no function list for that contract, so what it can do to the pool is not known here.'
  const single = keysNeeded(account.value) === 1
  return {
    id: 'who-can-change',
    title: single ? (adminCode ? 'One key can set its status' : 'One key owns its admin') : 'Its admin is a contract',
    text:
      `Its admin is a contract, ${short(admin)}. ${powers} ` +
      `The contract's owner, ${short(ownerAddress)}, ${signersText(account.value)}. ${codeSentence}`,
    reads,
    working: `Soroban asks an account for its medium threshold, and at least one signature: ${showSigners(account.value)}.`,
    links: [],
    unread: false,
  }
}

/** "account" for a G… address, "contract" for a C… one. */
function addressKind(address: string): 'account' | 'contract' {
  return address.startsWith('G') ? 'account' : 'contract'
}

async function poolCode(read: Reader, pool: BlendLendingPool): Promise<PlaceLabel> {
  const [instance, factory] = await Promise.all([read.instance(pool.id), read.instance(pool.factory)])
  const release: LabelRead = {
    command:
      `gh api repos/blend-capital/blend-contracts-v2/releases/tags/${BLEND_POOL_RELEASE.tag} --jq ".assets[].name", then ` +
      `curl -sL ${BLEND_POOL_RELEASE.download} | shasum -a 256`,
    returned: `${BLEND_POOL_RELEASE.file}; ${BLEND_POOL_RELEASE.sha256}`,
    at: BLEND_POOL_RELEASE.at,
  }
  // blend-utils lists the v2 pool hash for testnet only.
  const testnet = read.network === 'testnet'
  const reads = [instance.read, factory.read, release, ...(testnet ? [blendListRead()] : [])]
  const running = instance.value?.wasmHash ?? null
  if (!running) return unreadLabel('code-hash', 'Code: not read', reads, `the code ${pool.name} runs`)
  const deployed = factory.value ? factoryPoolHash(factory.value) : null
  const matchesRelease = running === BLEND_POOL_RELEASE.sha256
  const sources = [
    `the SHA-256 of ${BLEND_POOL_RELEASE.file} in Blend's GitHub release ${BLEND_POOL_RELEASE.tag}, which Veil hashed on 18 December 2026`,
    testnet ? 'the lendingPoolV2 hash Blend lists in blend-utils' : null,
    deployed === null ? null : `the pool hash its factory, ${short(pool.factory)}, deploys`,
  ]
  const matches = [matchesRelease, testnet ? running === BLEND_TESTNET_LIST.lendingPoolV2 : null, deployed === null ? null : running === deployed]
  const agreed = sources.filter((_source, i) => matches[i] === true)
  const differed = sources.filter((_source, i) => matches[i] === false)
  const factoryUnread = deployed === null ? ` Its factory, ${short(pool.factory)}, could not be read.` : ''
  return {
    id: 'code-hash',
    title: matchesRelease ? "Code matches Blend's release" : "Code differs from Blend's release",
    text:
      `${pool.name} runs code ${short(running)}.` +
      (agreed.length > 0 ? ` That is ${joinWords(agreed)}.` : '') +
      (differed.length > 0 ? ` It is not ${joinWords(differed)}.` : '') +
      factoryUnread,
    reads,
    working: `Running: ${running}. Release: ${BLEND_POOL_RELEASE.sha256}. Factory: ${deployed ?? 'not read'}.`,
    links: [
      { title: `Blend release ${BLEND_POOL_RELEASE.tag}`, url: BLEND_POOL_RELEASE.page },
      ...(testnet ? [{ title: "Blend's testnet contracts (blend-utils)", url: BLEND_TESTNET_LIST.page }] : []),
    ],
    unread: false,
  }
}

/** "a", "a and b", "a, b and c". */
function joinWords(parts: readonly (string | null)[]): string {
  const words = parts.filter((part): part is string => part !== null)
  return words.length <= 1 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`
}

async function poolMoney(read: Reader, pool: BlendLendingPool): Promise<PlaceLabel> {
  const list = await read.call(pool.id, 'get_reserve_list')
  const reserves = native(list)
  if (!Array.isArray(reserves) || !reserves.every((item): item is string => typeof item === 'string')) {
    return unreadLabel('money-goes', 'Where it goes: not read', [list.read], `what ${pool.name} lends`)
  }
  return {
    id: 'money-goes',
    title: 'Lent to its borrowers',
    text:
      `It is lent to people who borrow it from ${pool.name}, against collateral they keep in the pool. ` +
      `The pool lends ${reserves.length} assets: ${joinWords(reserves.map((contract) => nameOfAsset(contract, read.network)))}.`,
    reads: [list.read],
    working: null,
    links: [],
    unread: false,
  }
}

function poolAudits(pool: BlendLendingPool): PlaceLabel {
  return {
    id: 'audits',
    title: 'Audited: Code4rena, Certora',
    text:
      'Blend v2 was audited by Code4rena, and Certora published a security assessment and a formal verification of it, ' +
      `both marked draft. Veil has not matched these reports to the code ${pool.name} runs.`,
    reads: [AUDIT_LISTINGS.blend],
    working: null,
    links: [...BLEND_AUDITS, { title: 'Blend v2 audit folder', url: BLEND_AUDIT_FOLDER }],
    unread: false,
  }
}

/** Every label for one of Blend's lending pools on `net`, read now. */
export async function readPoolLabels(pool: BlendLendingPool, net: LabelNetwork = getNetwork()): Promise<PlaceLabel[]> {
  const read = reader(net)
  const mainnet = read.network === 'mainnet'
  return Promise.all([
    poolLentOut(read, pool),
    poolSize(read, pool),
    poolSafetyFund(read, pool),
    ...(mainnet ? [mainnetListed(read, pool), mainnetOracle(read, pool)] : [poolOracle(read, pool)]),
    poolChangers(read, pool),
    poolCode(read, pool),
    poolMoney(read, pool),
    Promise.resolve(poolAudits(pool)),
  ])
}

// ---- The vault ----

interface VaultLook {
  funds: Got<xdr.ScVal>
  /** What it manages of Blend's test USDC; null when not read. */
  usdc: ManagedFunds | null
  /** Each strategy's target, by strategy, as far as read. */
  targets: Map<string, { got: Got<ContractInstance>; target: StrategyTarget | null }>
}

/** The vault's funds of Blend's test USDC, and where each of its strategies lends. */
async function lookThrough(read: Reader, vault: string): Promise<VaultLook> {
  const funds = await read.call(vault, 'fetch_total_managed_funds')
  let usdc: ManagedFunds | null = null
  try {
    usdc = parseManagedFunds(native(funds)).find((item) => item.asset === BLEND_TEST_USDC.contract) ?? null
  } catch {
    usdc = null
  }
  const targets = new Map<string, { got: Got<ContractInstance>; target: StrategyTarget | null }>()
  await Promise.all(
    (usdc?.strategies ?? []).map(async ({ strategy }) => {
      const got = await read.instance(strategy)
      let target: StrategyTarget | null = null
      try {
        target = got.value ? parseStrategyTarget(strategy, got.value) : null
      } catch {
        target = null
      }
      targets.set(strategy, { got, target })
    }),
  )
  return { funds, usdc, targets }
}

/** The pool the vault's money goes to: the one its strategies holding money lend to, else the first strategy's. */
function lookThroughPool(look: VaultLook): StrategyTarget | null {
  const allocations = look.usdc?.strategies ?? []
  const holding = allocations.find((allocation) => allocation.amount > 0n) ?? allocations[0]
  return holding ? (look.targets.get(holding.strategy)?.target ?? null) : null
}

const strategyReads = (look: VaultLook) => [...look.targets.values()].map(({ got }) => got.read)

async function vaultLentOut(read: Reader, vault: string): Promise<PlaceLabel> {
  const look = await lookThrough(read, vault)
  const funds = look.usdc
  if (!funds) return unreadLabel('lent-out', 'Lent out: not read', [look.funds.read], 'what the vault manages')
  const share = funds.total > 0n ? Number(funds.invested) / Number(funds.total) : 0
  const working = `invested_amount ${funds.invested} ÷ total_amount ${funds.total} = ${percent(share)}.`
  if (funds.invested <= 0n) {
    return {
      id: 'lent-out',
      title: 'None lent out',
      text: `None of it is lent out: all ${formatAmount(funds.total)} ${BLEND_TEST_USDC.label} sits idle in the vault.`,
      reads: [look.funds.read],
      working,
      links: [],
      unread: false,
    }
  }
  const target = lookThroughPool(look)
  const reads = [look.funds.read, ...strategyReads(look)]
  let where = ''
  if (target) {
    const [reserve, poolInstance] = await Promise.all([
      read.call(target.pool, 'get_reserve', [addressArg('asset', target.asset)]),
      read.instance(target.pool),
    ])
    reads.push(reserve.read)
    const totals = reserveTotals(native(reserve))
    const poolName = poolNameOf(target.pool, poolInstance.value)
    where = totals
      ? ` Its strategy lends it in ${poolName}, where ${percent(totals.supply > 0n ? Number(totals.borrowed) / Number(totals.supply) : 0)} of the ${BLEND_TEST_USDC.label} is lent out.`
      : ` Its strategy lends it in ${poolName}.`
  }
  return {
    id: 'lent-out',
    title: `${percent(share)} in its strategy`,
    text: `${percent(share)} of it is in its strategy.${where} The rest, ${formatAmount(funds.idle)}, sits idle in the vault.`,
    reads,
    working,
    links: [],
    unread: false,
  }
}

async function vaultSize(read: Reader, vault: string): Promise<PlaceLabel> {
  const look = await lookThrough(read, vault)
  const funds = look.usdc
  if (!funds) return unreadLabel('size', 'Size: not read', [look.funds.read], 'what the vault manages')
  const idle = funds.idle >= funds.total ? 'All of it' : formatAmount(funds.idle)
  return {
    id: 'size',
    title: funds.idle >= funds.total ? `${formatAmount(funds.total)} in, all idle` : `${formatAmount(funds.total)} in, ${formatAmount(funds.idle)} idle`,
    text: `The vault holds ${formatAmount(funds.total)} ${BLEND_TEST_USDC.label}. ${idle} is idle: in the vault itself, not in a strategy.`,
    reads: [look.funds.read],
    working: `idle_amount ${funds.idle} + invested_amount ${funds.invested} = total_amount ${funds.total}.`,
    links: [],
    unread: false,
  }
}

/** "None of the vault's money is there now." or "1,000.00 of the vault's money is there now." */
const investedNow = (funds: ManagedFunds, where: string) =>
  funds.invested > 0n ? `${formatAmount(funds.invested)} of the vault's money is ${where} now.` : `None of the vault's money is ${where} now.`

async function vaultSafetyFund(read: Reader, vault: string): Promise<PlaceLabel> {
  const look = await lookThrough(read, vault)
  const target = lookThroughPool(look)
  const reads = [look.funds.read, ...strategyReads(look)]
  if (!look.usdc || !target) return unreadLabel('safety-fund', 'Safety fund: not read', reads, "where the vault's strategy lends")
  const instance = await read.instance(target.pool)
  reads.push(instance.read)
  const facts = instance.value ? poolInstanceFacts(instance.value) : null
  if (!facts?.backstop || facts.backstopRate === null) {
    return unreadLabel('safety-fund', 'Safety fund: not read', reads, 'the safety fund of the pool its strategy lends to')
  }
  const poolName = poolNameOf(target.pool, instance.value)
  return {
    id: 'safety-fund',
    title: `Safety fund: ${poolName}'s backstop`,
    text:
      `What sits idle in the vault is not lent. What it puts in its strategy is lent in ${poolName}, ` +
      `whose safety fund is Blend's backstop ${short(facts.backstop)}: it pays first if borrowers there do not repay, ` +
      `and takes ${percent(facts.backstopRate)} of the interest they pay. ${investedNow(look.usdc, 'there')}`,
    reads,
    working: null,
    links: [],
    unread: false,
  }
}

async function vaultOracle(read: Reader, vault: string): Promise<PlaceLabel> {
  const look = await lookThrough(read, vault)
  const target = lookThroughPool(look)
  const reads = [look.funds.read, ...strategyReads(look)]
  if (!look.usdc || !target) return unreadLabel('oracle', 'Oracle: not read', reads, "where the vault's strategy lends")
  const instance = await read.instance(target.pool)
  reads.push(instance.read)
  const oracle = instance.value ? poolInstanceFacts(instance.value).oracle : null
  if (!oracle) return unreadLabel('oracle', 'Oracle: not read', reads, 'the oracle of the pool its strategy lends to')
  const prices = await oracleReads(read, oracle)
  reads.push(...prices.reads)
  if (prices.failed) return unreadLabel('oracle', 'Oracle: not read', reads, "that pool's oracle or Veil's price guard")
  const poolName = poolNameOf(target.pool, instance.value)
  const { text, gap } = oracleSentences(poolName, oracle, prices.pool, prices.guard)
  return {
    id: 'oracle',
    title: gap ? `Its pool's oracle ${gap} Veil's guard` : 'Oracle: no price to compare',
    text: `The vault's strategy lends in ${poolName}. ${text} ${investedNow(look.usdc, 'in that pool')}`,
    reads: oracle === BLEND_TESTNET_MOCK_ORACLE ? [...reads, blendListRead()] : reads,
    working: null,
    links: oracle === BLEND_TESTNET_MOCK_ORACLE ? [{ title: "Blend's testnet contracts (blend-utils)", url: BLEND_TESTNET_LIST.page }] : [],
    unread: false,
  }
}

const ROLE_GETTERS = [
  ['manager', 'get_manager'],
  ['emergency manager', 'get_emergency_manager'],
  ['rebalance manager', 'get_rebalance_manager'],
  ['fee receiver', 'get_fee_receiver'],
] as const

/** What each role may do, from DeFindex's vault source (vault/src/lib.rs and access.rs). */
const ROLE_POWERS: Record<(typeof ROLE_GETTERS)[number][0], string> = {
  manager: "move the vault's money between idle and its strategies, and change the vault's fee and roles",
  'emergency manager': "pull a strategy's money back into the vault and pause a strategy",
  'rebalance manager': "move the vault's money between idle and its strategies",
  'fee receiver': "collect the vault's fees and name a new fee receiver",
}

async function vaultChangers(read: Reader, vault: string): Promise<PlaceLabel> {
  const [roleGots, instance, look] = await Promise.all([
    Promise.all(ROLE_GETTERS.map(([, fn]) => read.call(vault, fn))),
    read.instance(vault),
    lookThrough(read, vault),
  ])
  const holders = roleGots.map(native)
  const reads = [...roleGots.map((got) => got.read), instance.read]
  if (!instance.value || !holders.every((holder): holder is string => typeof holder === 'string')) {
    return unreadLabel('who-can-change', 'Who can change it: not read', reads, "the vault's roles")
  }
  let upgradable: boolean
  try {
    upgradable = parseUpgradable(instance.value)
  } catch {
    return unreadLabel('who-can-change', 'Who can change it: not read', reads, "whether the vault's code can be replaced")
  }
  const vaultListed = listingRead(vault, instance.value.wasmHash)
  if (vaultListed) reads.push(vaultListed.read)
  const source: LabelRead = {
    command: `gh api "repos/defindex-io/stellar-contracts/contents/vault/src/lib.rs?ref=${DEFINDEX_SOURCE.commit}" -H "Accept: application/vnd.github.raw"`,
    returned:
      'upgrade returns NotUpgradable unless Upgradable is set, then requires the Manager role; rebalance requires Manager or RebalanceManager; ' +
      'rescue and pause_strategy require Manager or EmergencyManager; lock_fees can set a new vault fee and requires Manager.',
    at: DEFINDEX_SOURCE.at,
  }
  reads.push(source)

  // One account for every role reads as one sentence; else each role is named.
  const distinct = [...new Set(holders)]
  const accounts = await Promise.all(distinct.map((holder) => (addressKind(holder) === 'account' ? read.account(holder) : null)))
  reads.push(...accounts.flatMap((got) => (got ? [got.read] : [])))
  const keysOf = (holder: string): string => {
    const got = accounts[distinct.indexOf(holder)]
    if (!got) return `${short(holder)} is a contract.`
    return got.value ? `${short(holder)} ${signersText(got.value)}.` : `The signers of ${short(holder)} could not be read.`
  }

  const roles = ROLE_GETTERS.map(([role], i) => ({ role, holder: holders[i] }))
  const rolesText =
    distinct.length === 1
      ? `One account holds every role: ${short(distinct[0])} is its manager, emergency manager, rebalance manager and fee receiver. ` +
        `As manager it can ${ROLE_POWERS.manager}.`
      : roles.map(({ role, holder }) => `Its ${role}, ${short(holder)}, can ${ROLE_POWERS[role]}.`).join(' ')
  const upgradeText = upgradable
    ? 'The vault is upgradable: its manager can replace its code with other code.'
    : 'Its code cannot be replaced: the vault is not upgradable.'

  const strategyCode = [...look.targets.entries()].map(([strategy, { got }]) => {
    const listed = listingRead(strategy, got.value?.wasmHash ?? null)
    reads.push(got.read, ...(listed ? [listed.read] : []))
    return listed && !listed.listing.upgrade ? `Its strategy, ${short(strategy)}, has no upgrade function.` : ''
  })

  const singleManager = accounts[distinct.indexOf(holders[0])]?.value
  const managerIsOneKey = singleManager ? keysNeeded(singleManager) === 1 : false
  return {
    id: 'who-can-change',
    title: managerIsOneKey ? (upgradable ? 'One key can change it, code included' : 'One key manages it') : 'Its manager can change it',
    text: [rolesText, upgradeText, ...distinct.map(keysOf), ...strategyCode].filter(Boolean).join(' '),
    reads,
    working: `Upgradable in the vault's instance storage: ${String(instance.value.storage.Upgradable ?? 'not set, which DeFindex reads as true')}.`,
    links: [
      { title: 'DeFindex vault source: upgrade and roles', url: DEFINDEX_SOURCE.lib },
      { title: 'DeFindex vault source: who may set each role', url: DEFINDEX_SOURCE.access },
    ],
    unread: false,
  }
}

async function vaultCode(read: Reader, vault: string): Promise<PlaceLabel> {
  const [instance, look] = await Promise.all([read.instance(vault), lookThrough(read, vault)])
  const published: LabelRead = {
    command:
      `gh api "repos/defindex-io/stellar-contracts/contents/${DEFINDEX_PUBLISHED.file}?ref=${DEFINDEX_PUBLISHED.commit}" ` +
      '-H "Accept: application/vnd.github.raw" --jq .hashes',
    returned: `defindex_vault: ${DEFINDEX_PUBLISHED.vault}; blend_strategy: ${DEFINDEX_PUBLISHED.blendStrategy}`,
    at: DEFINDEX_PUBLISHED.at,
  }
  const reads = [instance.read, ...strategyReads(look), published]
  const running = instance.value?.wasmHash ?? null
  if (!running) return unreadLabel('code-hash', 'Code: not read', reads, 'the code the vault runs')
  const sentences = [
    running === DEFINDEX_PUBLISHED.vault
      ? `The vault runs code ${short(running)}, the hash DeFindex publishes for its vault.`
      : `The vault runs code ${short(running)}, not the ${short(DEFINDEX_PUBLISHED.vault)} DeFindex publishes for its vault.`,
  ]
  let allMatch = running === DEFINDEX_PUBLISHED.vault
  for (const [strategy, { got }] of look.targets) {
    const code = got.value?.wasmHash ?? null
    if (code === null) {
      allMatch = false
      sentences.push(`The code of its strategy, ${short(strategy)}, could not be read.`)
    } else if (code === DEFINDEX_PUBLISHED.blendStrategy) {
      sentences.push(`Its strategy, ${short(strategy)}, runs ${short(code)}, the hash published for DeFindex's Blend strategy.`)
    } else {
      allMatch = false
      sentences.push(`Its strategy, ${short(strategy)}, runs ${short(code)}, not the published Blend strategy hash.`)
    }
  }
  return {
    id: 'code-hash',
    title: allMatch ? "Code matches DeFindex's published hashes" : "Code differs from DeFindex's published hashes",
    text: `${sentences.join(' ')} DeFindex publishes them in ${DEFINDEX_PUBLISHED.file}.`,
    reads,
    working: null,
    links: [{ title: `DeFindex ${DEFINDEX_PUBLISHED.file}`, url: DEFINDEX_PUBLISHED.page }],
    unread: false,
  }
}

async function vaultMoney(read: Reader, vault: string): Promise<PlaceLabel> {
  const [look, assets, fees] = await Promise.all([lookThrough(read, vault), read.call(vault, 'get_assets'), read.call(vault, 'get_fees')])
  const reads = [look.funds.read, assets.read, fees.read, ...strategyReads(look)]
  const funds = look.usdc
  if (!funds) return unreadLabel('money-goes', 'Where it goes: not read', reads, 'what the vault manages')
  let named: VaultAsset[] = []
  let fee: VaultFees | null = null
  try {
    named = parseVaultAssets(native(assets))
  } catch {
    named = []
  }
  try {
    fee = parseVaultFees(native(fees))
  } catch {
    fee = null
  }
  const nameOf = (strategy: string) =>
    named.flatMap((asset) => asset.strategies).find((item) => item.strategy === strategy)?.name || short(strategy)
  const strategyText = funds.strategies.map(({ strategy, amount }) => {
    const target = look.targets.get(strategy)?.target ?? null
    const lends = target
      ? `which supplies ${nameOfAsset(target.asset)} to ${poolNameOf(target.pool, null)} (${short(target.pool)}), reserve ${target.reserveIndex}`
      : 'whose pool could not be read'
    const holds = amount > 0n ? `holds ${formatAmount(amount)} of the vault's money` : "holds none of the vault's money now"
    return `${nameOf(strategy)} (${short(strategy)}), ${lends}, ${holds}.`
  })
  const idleText =
    funds.idle >= funds.total
      ? `All ${formatAmount(funds.total)} sits idle in the vault.`
      : `${formatAmount(funds.idle)} of ${formatAmount(funds.total)} sits idle in the vault.`
  const strategiesText =
    strategyText.length === 0
      ? 'It has no strategy for it.'
      : `${strategyText.length === 1 ? 'Its one strategy is' : 'Its strategies are'} ${strategyText.join(' ')}`
  const feeText = fee
    ? ` Its fee is ${percent(fee.vaultFeeBps / 10_000)} of what it earns, and DeFindex takes ${percent(fee.protocolShareBps / 10_000)} of that fee.`
    : ''
  return {
    id: 'money-goes',
    title: funds.invested > 0n ? `${percent(Number(funds.invested) / Number(funds.total))} in its strategy` : 'All idle in the vault',
    text: `${idleText} ${strategiesText}${feeText}`,
    reads,
    working: null,
    links: [],
    unread: false,
  }
}

function vaultAudits(): PlaceLabel {
  return {
    id: 'audits',
    title: 'Audited: OtterSec; its pool: Code4rena, Certora',
    text:
      "OtterSec audited DeFindex's vault, factory and Blend strategy in February and March 2025. " +
      "The same folder has Halborn's assessment from August 2026 of two other DeFindex strategies, for Kinetic and for " +
      "Etherfuse's stablebonds. This vault does not use them, so that assessment is not counted here. " +
      'Blend v2, where the strategy lends, was audited by Code4rena, and Certora published a security assessment and a formal verification of it, both marked draft. ' +
      'Veil has not matched these reports to the code deployed here.',
    reads: [AUDIT_LISTINGS.defindex, AUDIT_LISTINGS.blend],
    working: null,
    links: [...DEFINDEX_AUDITS, { title: 'Blend v2 audit folder', url: BLEND_AUDIT_FOLDER }],
    unread: false,
  }
}

/** Every label for DeFindex's USDC vault, read now. */
export async function readVaultLabels(net: LabelNetwork = getNetwork()): Promise<PlaceLabel[]> {
  const read = reader(net)
  const vault = DEFINDEX_USDC_VAULT_TESTNET.id
  return Promise.all([
    vaultLentOut(read, vault),
    vaultSize(read, vault),
    vaultSafetyFund(read, vault),
    vaultOracle(read, vault),
    vaultChangers(read, vault),
    vaultCode(read, vault),
    vaultMoney(read, vault),
    Promise.resolve(vaultAudits()),
  ])
}

/**
 * Every label for a venue of the yield screen, when it is a place on `net`'s
 * own list: a Blend pool there, or DeFindex's vault on testnet. Null for
 * anything else.
 */
export async function readVenueLabels(
  venue: { kind: 'pool' | 'vault'; id: string },
  net: LabelNetwork = getNetwork(),
): Promise<PlaceLabel[] | null> {
  const network: VeilNetworkName = net.networkPassphrase === Networks.PUBLIC ? 'mainnet' : 'testnet'
  const listed = placesOn(network).places.find(({ kind, id }) => kind === venue.kind && id === venue.id)
  if (!listed) return null
  if (listed.kind === 'vault') return readVaultLabels(net)
  return readPoolLabels({ id: listed.id, name: listed.name, factory: listed.factory ?? '' }, net)
}
