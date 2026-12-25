// Copied from frontend/wallet/lib/perps.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * Veil's perps markets, read and traded from the wallet.
 *
 * A market (contracts-defi/perps, docs/adr/0011-perps.md) lets a person go
 * long or short on one asset's price in US dollars, with leverage up to what
 * its settings allow, using USDC as collateral. Every open and close is priced
 * by its price guard (lib/priceGuard.ts): the median of the oracles it reads
 * for the asset, and no trade at all when they disagree or are out of date.
 *
 * One contract is one market, and each function here is given the market it
 * is for, as lib/perpsMarkets.ts lists it. A contract whose own answer names
 * another guard or asset than its listing is not that market: nothing of it is
 * read as real and no trade with it is built (readMarket). Reading is a
 * simulation: no transaction, no fee and no key. A trade is a transaction from
 * the spending account (lib/payPerUse.ts), which holds the USDC, signed by
 * lib/sorobanTx.ts. The markets are deployed on testnet only.
 */
import {
  Account,
  Address,
  Contract,
  TransactionBuilder,
  nativeToScVal,
  rpc as SorobanRpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk'

import { inclusionFee } from './fees'
import { EMPTY_TEST_WALLET_MESSAGE, loadPayingAccount } from './horizonError'
import { pairOf, type PerpsMarketInfo } from './perpsMarkets'
import type { GuardAsset } from './priceGuard'
import { TransactionFailedError } from './txFailed'
import { TX_VALID_SECONDS } from './txValidity'

/** USDC has 7 decimals: 1 USDC is 10,000,000 units. */
export const USDC_DECIMALS = 7
const BPS = 10_000n

/** How much test USDC to buy for trading: enough for a few positions. */
export const TEST_USDC_FOR_PERPS = '10'

/**
 * A simulation needs a source account, but nothing is signed or sent, so it
 * need not exist: this is the account whose key is all zeros.
 */
const SIMULATION_SOURCE = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF'

type Net = { rpcUrl: string; networkPassphrase: string }

export interface PerpsConfig {
  maxLeverage: number
  /** Trading fee, charged on the size to open and again to close. */
  feeBps: bigint
  /** Holding fee per day on the size, charged by the second. */
  holdBpsPerDay: bigint
  /** A position is liquidated when what it is worth falls to this share of its size. */
  maintBps: bigint
  liqFeeBps: bigint
  /** The least collateral a position can keep after the opening fee. */
  minCollateral: bigint
  maxPositions: number
}

export interface PerpsMarket {
  guard: string
  /** The traded asset, as the guard knows it: a Stellar contract, or a symbol such as "BTC". */
  asset: string
  /** The collateral: USDC's contract. */
  token: string
  config: PerpsConfig
  /** USDC that pays winning traders and takes fees and losses. */
  pool: bigint
  /** The part of the pool held back for open positions: their total size. */
  reserved: bigint
  /** Traders' collateral in open positions. */
  collateral: bigint
  longSize: bigint
  shortSize: bigint
  /** The guard's price now, in US dollars with 14 decimals, or null when it has none. */
  price: bigint | null
}

export interface PerpsPosition {
  id: bigint
  owner: string
  long: boolean
  /** What stayed in the position after the opening fee. */
  collateral: bigint
  size: bigint
  entryPrice: bigint
  /** Unix seconds. */
  openedAt: number
}

/** A position valued at the guard's price now, as the contract values it. */
export interface PerpsQuote {
  position: PerpsPosition
  price: bigint
  pnl: bigint
  holdFee: bigint
  closeFee: bigint
  /** What closing now would pay, before it is floored at zero. */
  equity: bigint
  liquidationPrice: bigint
  liquidatable: boolean
}

/** An open position, and its value now, or null when the guard has no price. */
export interface PerpsHolding {
  position: PerpsPosition
  quote: PerpsQuote | null
}

// ---- Reading the contract's answers ----

type Native = Record<string, unknown>

function shapeError(what: string): Error {
  return new Error(`The perps market answered in an unexpected shape (${what}).`)
}

function record(value: unknown, what: string): Native {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw shapeError(what)
  return value as Native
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
  if (typeof value !== 'string') throw shapeError(what)
  return value
}

function flag(value: unknown, what: string): boolean {
  if (typeof value !== 'boolean') throw shapeError(what)
  return value
}

function list(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) throw shapeError(what)
  return value
}

/** SEP-40's `Asset::Stellar(contract)` or `Asset::Other(symbol)`, as its contract or symbol. */
function assetOf(value: unknown): string {
  const [kind, id] = list(value, 'asset')
  if ((kind === 'Stellar' || kind === 'Other') && typeof id === 'string') return id
  throw shapeError('asset')
}

function toConfig(value: unknown): PerpsConfig {
  const c = record(value, 'config')
  return {
    maxLeverage: int(c.max_leverage, 'max_leverage'),
    feeBps: BigInt(int(c.fee_bps, 'fee_bps')),
    holdBpsPerDay: BigInt(int(c.hold_bps_per_day, 'hold_bps_per_day')),
    maintBps: BigInt(int(c.maint_bps, 'maint_bps')),
    liqFeeBps: BigInt(int(c.liq_fee_bps, 'liq_fee_bps')),
    minCollateral: big(c.min_collateral, 'min_collateral'),
    maxPositions: int(c.max_positions, 'max_positions'),
  }
}

function toPosition(value: unknown): PerpsPosition {
  const p = record(value, 'position')
  return {
    id: big(p.id, 'id'),
    owner: text(p.owner, 'owner'),
    long: flag(p.long, 'long'),
    collateral: big(p.collateral, 'collateral'),
    size: big(p.size, 'size'),
    entryPrice: big(p.entry_price, 'entry_price'),
    openedAt: Number(big(p.opened_at, 'opened_at')),
  }
}

function toQuote(value: unknown): PerpsQuote {
  const q = record(value, 'quote')
  return {
    position: toPosition(q.position),
    price: big(q.price, 'price'),
    pnl: big(q.pnl, 'pnl'),
    holdFee: big(q.hold_fee, 'hold_fee'),
    closeFee: big(q.close_fee, 'close_fee'),
    equity: big(q.equity, 'equity'),
    liquidationPrice: big(q.liquidation_price, 'liquidation_price'),
    liquidatable: flag(q.liquidatable, 'liquidatable'),
  }
}

/** The contract's `market()` answer. */
export function parseMarket(retval: xdr.ScVal): PerpsMarket {
  const m = record(scValToNative(retval), 'market')
  return {
    guard: text(m.guard, 'guard'),
    asset: assetOf(m.asset),
    token: text(m.token, 'token'),
    config: toConfig(m.config),
    pool: big(m.pool, 'pool'),
    reserved: big(m.reserved, 'reserved'),
    collateral: big(m.collateral, 'collateral'),
    longSize: big(m.long_size, 'long_size'),
    shortSize: big(m.short_size, 'short_size'),
    // `Option<i128>`: None arrives as null.
    price: m.price === null || m.price === undefined ? null : big(m.price, 'price'),
  }
}

/** The contract's `quotes(owner)` answer. */
export function parseQuotes(retval: xdr.ScVal): PerpsQuote[] {
  return list(scValToNative(retval), 'quotes').map(toQuote)
}

/** The contract's `positions(owner)` answer. */
export function parsePositions(retval: xdr.ScVal): PerpsPosition[] {
  return list(scValToNative(retval), 'positions').map(toPosition)
}

// ---- The contract's arithmetic, for showing what a trade would do ----

/** `a / b` rounded towards minus infinity, for `b > 0`, as the contract's div_floor. */
function divFloor(a: bigint, b: bigint): bigint {
  const q = a / b
  return a % b !== 0n && a < 0n ? q - 1n : q
}

/** `a / b` rounded up, for `a >= 0` and `b > 0`. */
function divCeil(a: bigint, b: bigint): bigint {
  return (a + b - 1n) / b
}

function bpsUp(amount: bigint, bps: bigint): bigint {
  return divCeil(amount * bps, BPS)
}

/** What opening a position would do, worked out as the contract's `open` and `quote_at` do. */
export interface OpenPreview {
  size: bigint
  openFee: bigint
  /** What stays in the position after the opening fee. */
  collateral: bigint
  closeFee: bigint
  /** The holding fee for a full day. */
  holdFeePerDay: bigint
  /** The price at which it could be liquidated, straight after opening. */
  liquidationPrice: bigint
}

export function previewOpen(
  config: PerpsConfig,
  collateral: bigint,
  leverage: number,
  long: boolean,
  price: bigint,
): OpenPreview {
  const size = collateral * BigInt(leverage)
  const openFee = bpsUp(size, config.feeBps)
  const net = collateral - openFee
  const closeFee = bpsUp(size, config.feeBps)
  const maintenance = bpsUp(size, config.maintBps)
  // Where what the position is worth meets the maintenance margin.
  const gap = maintenance + closeFee - net
  const shift = size > 0n ? divFloor(price * gap, size) : 0n
  const liquidationPrice = long ? price + shift : price - shift
  return {
    size,
    openFee,
    collateral: net,
    closeFee,
    holdFeePerDay: bpsUp(size, config.holdBpsPerDay),
    liquidationPrice: liquidationPrice < 0n ? 0n : liquidationPrice,
  }
}

/** A position's leverage: its size over what was put in, opening fee included. */
export function leverageOf(position: PerpsPosition, config: PerpsConfig): number {
  const paid = position.collateral + bpsUp(position.size, config.feeBps)
  return paid > 0n ? Number((position.size + paid / 2n) / paid) : 0
}

/**
 * Why a position cannot open as chosen, in a sentence, or null when it can.
 * `held` is the spending account's USDC: null without a trustline, undefined
 * when unknown. The contract checks all of this again.
 */
export function openProblem(args: {
  market: PerpsMarket
  collateral: bigint | null
  leverage: number
  held: bigint | null | undefined
  openCount: number
}): string | null {
  const { market, collateral, leverage, held, openCount } = args
  const { config } = market
  if (market.price === null) {
    return 'The price guard has no agreed price for this market right now, so nothing can open. Try again in a few minutes.'
  }
  if (collateral === null || collateral <= 0n) return 'Enter how much USDC to put in.'
  if (!Number.isInteger(leverage) || leverage < 1 || leverage > config.maxLeverage) {
    return `Choose leverage from 1x to ${config.maxLeverage}x.`
  }
  const preview = previewOpen(config, collateral, leverage, true, market.price)
  if (preview.collateral < config.minCollateral) {
    return `After the opening fee, at least ${formatUsdc(config.minCollateral)} USDC must stay in the position. Put in a little more.`
  }
  if (openCount >= config.maxPositions) {
    return `You have ${config.maxPositions} open positions, the most the market allows. Close one first.`
  }
  const room = market.pool + preview.openFee - market.reserved
  if (preview.size > room) {
    const most = room > 0n ? room : 0n
    return `The pool can back a position of up to ${formatUsdc(most)} USDC right now. Put in less, or choose lower leverage.`
  }
  if (held === null) return 'Your spending account has no USDC yet. Get test USDC first.'
  if (held !== undefined && collateral > held) {
    return `Your spending account has ${formatUsdc(held)} USDC. Put in less, or get more test USDC.`
  }
  return null
}

// ---- The network ----

const CONTRACT_ERRORS: Record<number, string> = {
  1: 'The price guard has no agreed price for this market right now, so nothing can trade. Try again in a few minutes.',
  2: 'Enter an amount above zero.',
  3: 'That leverage is not allowed here.',
  4: 'After the opening fee, at least 0.1 USDC must stay in the position. Put in a little more.',
  5: 'The pool cannot back a position this large right now. Put in less, or choose lower leverage.',
  6: 'You have the most open positions the market allows. Close one first.',
  7: 'That position is already closed.',
  8: 'That position belongs to another account.',
  9: 'That position cannot be liquidated.',
  // From the USDC contract, inside `open`. The market's own error 10 is only
  // raised when it is deployed with bad settings.
  10: 'Your spending account does not hold enough USDC for this.',
  13: 'Your spending account cannot hold USDC yet. Get test USDC first.',
}

/**
 * A failed simulation or transaction, as a sentence a person can act on. The
 * contract's own error is looked up in `detail`, what the network answered
 * (technicalDetail in lib/txFailed.ts), which is itself never shown.
 */
export function perpsErrorMessage(raw: string, detail: string = raw): string {
  const match = /(?:Error\(Contract, #|sceContract=)(\d+)/.exec(detail)
  const known = match ? CONTRACT_ERRORS[Number(match[1])] : undefined
  if (known) return known
  if (/HostError|Error\(\w+, /.test(raw)) return 'The market could not answer that just now. Nothing moved. Try again in a moment.'
  return raw.split('\n')[0].slice(0, 240) || 'Something went wrong. Please try again.'
}

/** The error number a failed simulation carries, or null. */
function contractErrorOf(raw: string): number | null {
  const match = /Error\(Contract, #(\d+)\)/.exec(raw)
  return match ? Number(match[1]) : null
}

class PerpsCallError extends Error {
  constructor(readonly raw: string) {
    super(perpsErrorMessage(raw))
  }
}

async function simulate(net: Net, market: string, fn: string, ...args: xdr.ScVal[]): Promise<xdr.ScVal> {
  const server = new SorobanRpc.Server(net.rpcUrl)
  const tx = new TransactionBuilder(new Account(SIMULATION_SOURCE, '0'), {
    fee: '100',
    networkPassphrase: net.networkPassphrase,
  })
    .addOperation(new Contract(market).call(fn, ...args))
    .setTimeout(30)
    .build()
  const sim = await server.simulateTransaction(tx)
  if (SorobanRpc.Api.isSimulationError(sim)) throw new PerpsCallError(sim.error)
  if (!SorobanRpc.Api.isSimulationSuccess(sim) || !sim.result) throw new PerpsCallError('The perps market did not answer.')
  return sim.result.retval
}

// ---- Is the contract the market Veil lists? ----

/** What reading or trading a market needs of its entry in lib/perpsMarkets.ts. */
export type Listing = Pick<PerpsMarketInfo, 'code' | 'contract' | 'guard' | 'asset'>

/**
 * A contract whose own answer names another guard or asset than Veil lists for
 * it: it is not that market, so it is neither shown nor traded.
 */
export class NotListedError extends Error {
  constructor(listing: Pick<Listing, 'code'>) {
    super(`The ${pairOf(listing)} contract does not match Veil’s list, so trading it is off.`)
    this.name = 'NotListedError'
  }
}

/**
 * What parseMarket gives as the asset of a market deployed for this one: the
 * contract's id for a Stellar asset, the symbol for any other. The two cannot
 * be mistaken for each other: a symbol is at most 32 characters, an id 56.
 */
function assetIdOf(asset: GuardAsset): string {
  return 'stellar' in asset ? asset.stellar : asset.symbol
}

/** Whether a market's answer names the guard and the asset of its listing. */
export function matchesListing(market: Pick<PerpsMarket, 'guard' | 'asset'>, listing: Pick<Listing, 'guard' | 'asset'>): boolean {
  return market.guard === listing.guard && market.asset === assetIdOf(listing.asset)
}

/**
 * Listings whose contract has answered as the market they name, by network. A
 * market's guard and asset are fixed for good when it is deployed, so what is
 * read of it next, and the trades built for it, need not ask again.
 */
const matched = new Set<string>()
/** The answers being waited for, so that readers who come meanwhile share one question. */
const asking = new Map<string, Promise<PerpsMarket>>()
const matchKey = (net: Net, listing: Listing) =>
  [net.networkPassphrase, listing.contract, listing.guard, assetIdOf(listing.asset)].join(' ')

/**
 * How long one market() question may take. The RPC client waits for ever, and
 * every reader of a market shares the question in flight, so one that stalls
 * must end, for the next refresh to ask again.
 */
const ASK_TIMEOUT_MS = 20_000

function withinTime<T>(ask: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new PerpsCallError('The perps market did not answer in time.')), ms)
  })
  return Promise.race([ask, late]).finally(() => clearTimeout(timer))
}

/**
 * A market's figures, as its contract answers `market()`. Refused with
 * NotListedError when the answer names another guard or asset than the
 * listing, which every reader of a market goes through.
 */
export function readMarket(net: Net, listing: Listing): Promise<PerpsMarket> {
  const key = matchKey(net, listing)
  const asked = asking.get(key)
  if (asked) return asked
  const answer = (async () => {
    const market = parseMarket(await withinTime(simulate(net, listing.contract, 'market'), ASK_TIMEOUT_MS))
    if (!matchesListing(market, listing)) {
      matched.delete(key)
      throw new NotListedError(listing)
    }
    matched.add(key)
    return market
  })()
  asking.set(key, answer)
  const settled = () => void asking.delete(key)
  answer.then(settled, settled)
  return answer
}

/** Resolves once the contract is known to be the market listed; refused as readMarket refuses. */
async function confirmListing(net: Net, listing: Listing): Promise<void> {
  if (!matched.has(matchKey(net, listing))) await readMarket(net, listing)
}

/**
 * What `reading` gives, but only from a contract known to be the market
 * listed. Both are asked at once, and a contract that is not the market is
 * refused as such, whatever became of the reading.
 */
export async function ifListed<T>(net: Net, listing: Listing, reading: Promise<T>): Promise<T> {
  // Its failure is passed on below, once the contract has been checked.
  reading.catch(() => {})
  await confirmListing(net, listing)
  return reading
}

/**
 * The owner's open positions in a market, oldest first, each valued at the
 * guard's price now. When the guard has no price the contract will not value
 * them, so they come without a value.
 */
export function readHoldings(net: Net, listing: Listing, owner: string): Promise<PerpsHolding[]> {
  return ifListed(net, listing, readOwnPositions(net, listing.contract, owner))
}

async function readOwnPositions(net: Net, market: string, owner: string): Promise<PerpsHolding[]> {
  const who = new Address(owner).toScVal()
  try {
    return parseQuotes(await simulate(net, market, 'quotes', who)).map((quote) => ({ position: quote.position, quote }))
  } catch (e) {
    if (!(e instanceof PerpsCallError) || contractErrorOf(e.raw) !== 1) throw e
    return parsePositions(await simulate(net, market, 'positions', who)).map((position) => ({ position, quote: null }))
  }
}

/** A transaction for the listed market, built only once its contract is known to be that market. */
async function buildCall(net: Net, listing: Listing, source: string, fn: string, args: xdr.ScVal[]): Promise<string> {
  await confirmListing(net, listing)
  const server = new SorobanRpc.Server(net.rpcUrl)
  const account = await loadPayingAccount(() => server.getAccount(source), EMPTY_TEST_WALLET_MESSAGE)
  return new TransactionBuilder(account, { fee: inclusionFee(), networkPassphrase: net.networkPassphrase })
    .addOperation(new Contract(listing.contract).call(fn, ...args))
    .setTimeout(TX_VALID_SECONDS)
    .build()
    .toXDR()
}

/** An unsigned transaction from `owner` that opens a position, for lib/sorobanTx.ts. */
export function buildOpenXdr(
  net: Net,
  listing: Listing,
  owner: string,
  long: boolean,
  collateral: bigint,
  leverage: number,
): Promise<string> {
  return buildCall(net, listing, owner, 'open', [
    new Address(owner).toScVal(),
    xdr.ScVal.scvBool(long),
    nativeToScVal(collateral, { type: 'i128' }),
    nativeToScVal(leverage, { type: 'u32' }),
  ])
}

/** An unsigned transaction from `owner` that closes one of its positions. */
export function buildCloseXdr(net: Net, listing: Listing, owner: string, id: bigint): Promise<string> {
  return buildCall(net, listing, owner, 'close', [new Address(owner).toScVal(), nativeToScVal(id, { type: 'u64' })])
}

/** How many times an open that somebody else overtook is sent again before the screen says so. */
const OPEN_AGAIN = 2

const OVERTAKEN_MESSAGE =
  'It did not go through: somebody else opened a position at the same moment. Nothing moved, and only the network fee was taken. Try again.'

/**
 * Runs `open`, which builds an open from fresh reads and sends it, and runs it
 * again when somebody else opened a position first. A position's number is
 * part of what a transaction says it will write, so of two opens simulated for
 * the same number, the one that comes second is stopped by the network
 * ("trying to access contract data key outside of the footprint"). It is known
 * to have failed and moved nothing, so sending it anew cannot open two. An open
 * that is not known to have failed is never sent again.
 */
export async function openUnlessOvertaken<T>(open: () => Promise<T>): Promise<T> {
  for (let left = OPEN_AGAIN; ; left--) {
    try {
      return await open()
    } catch (e) {
      if (!(e instanceof TransactionFailedError) || !e.trapped) throw e
      if (left === 0) throw new TransactionFailedError(OVERTAKEN_MESSAGE, e.detail)
    }
  }
}

/**
 * What a confirmed trade returned: the new position's id for `open`, what
 * was paid for `close`. Null when it cannot be read.
 */
export async function readReturned(net: Net, hash: string): Promise<bigint | null> {
  try {
    const result = await new SorobanRpc.Server(net.rpcUrl).getTransaction(hash)
    if (result.status !== SorobanRpc.Api.GetTransactionStatus.SUCCESS || !result.returnValue) return null
    const value = scValToNative(result.returnValue)
    return typeof value === 'bigint' ? value : null
  } catch {
    return null
  }
}

// ---- For people ----

/** "5", "2.5" or "0.1234567" USDC as units; null when it is not an amount. */
export function parseUsdc(input: string): bigint | null {
  const match = /^(\d{1,12})(?:\.(\d{0,7}))?$/.exec(input.trim())
  if (!match) return null
  return BigInt(match[1]) * 10n ** BigInt(USDC_DECIMALS) + BigInt((match[2] ?? '').padEnd(USDC_DECIMALS, '0'))
}

/** USDC units for people, to at most `digits` decimals and at least two: 49499986n → "4.95". */
export function formatUsdc(units: bigint, digits = 4): string {
  const negative = units < 0n
  const abs = negative ? -units : units
  const scale = 10n ** BigInt(USDC_DECIMALS - digits)
  const rounded = (abs + scale / 2n) / scale
  const whole = rounded / 10n ** BigInt(digits)
  const frac = (rounded % 10n ** BigInt(digits)).toString().padStart(digits, '0').replace(/0+$/, '').padEnd(2, '0')
  return `${negative && rounded > 0n ? '-' : ''}${whole}.${frac}`
}

/**
 * Rounded down to the cent. For what a person holds or will be paid, shown to
 * two decimals: the nearest cent could be more than there is.
 */
export function wholeCents(units: bigint): bigint {
  return units - (units % 10n ** BigInt(USDC_DECIMALS - 2))
}

/** A gain or loss in USDC with its sign: "+0.42", "-1.08". */
export function formatPnl(units: bigint): string {
  const shown = formatUsdc(units)
  return units > 0n && shown !== '0.00' ? `+${shown}` : shown
}

/** How far `to` is from `from`, in percent to one decimal: 18.8. */
export function percentFrom(from: bigint, to: bigint): number {
  if (from === 0n) return 0
  return Number(((to - from) * 10_000n) / from) / 100
}
