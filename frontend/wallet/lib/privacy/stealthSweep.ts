/**
 * Delayed sweep of stealth payments into the user's Veil wallet (#1323).
 *
 * A stealth payment lands at a one-time G-address derived with the ed25519
 * scheme in `stealth.ts` (#1370: scheme 0x0101, reference implementation at a
 * pinned commit, unaudited). This module queues it, waits a random 15 to 45
 * minutes, then moves it into the user's own wallet contract. The delay is the
 * only decorrelation: the amount is not split or varied.
 *
 * Receive-only: no Veil screen pays a meta-address yet (`createStealthPayment`
 * in `stealth.ts` is the sender's half, used by tests and the testnet run only).
 *
 * Safety properties, each one a review finding on an earlier version of this:
 *
 *  - **No secret is stored.** A queued sweep holds only public data: the
 *    one-time address and the ephemeral key R the sender published. The
 *    one-time scalar is re-derived at sweep time from the spending-account key
 *    (see `getStealthMetaKeys`). R itself exists only here and with the sender:
 *    it is not on chain and not in the backup, so if site data is cleared
 *    before the sweep, the payment is recoverable only by getting R from the
 *    sender again.
 *  - **Done means confirmed.** A sweep is `completed` only after
 *    `getTransaction` reports SUCCESS, and `completed` is final: no later
 *    attempt, in this tab or another, can overwrite it. PENDING / DUPLICATE
 *    are polled; a transaction not seen by its expiry is rebuilt, but every
 *    earlier hash is checked again before a failure is recorded; failures stay
 *    visible with a retry.
 *  - **One sweep at a time per payment, across tabs** (Web Locks where the
 *    browser has them, an in-memory guard otherwise).
 *  - **XLM only.** An issued asset would need a trustline on the one-time
 *    account before the sender could pay it, and nothing creates one, so
 *    issued assets are refused when queued rather than accepted and stranded.
 *  - **Testnet-only, behind two flags.** Every entry point refuses unless
 *    `isStealthSweepEnabled()`: the privacy preview AND the stealth scheme
 *    (`NEXT_PUBLIC_STEALTH_FEATURE_FLAG`). Both are always off on mainnet.
 *  - **Destination is the user's own wallet**, checked when queued and again
 *    when swept.
 *  - **Sweeps leave the fee and the account reserve behind** (at least 1 XLM
 *    stays at every one-time address), so sweeping the full balance cannot
 *    fail for lack of either.
 *  - **Randomness comes from `crypto.getRandomValues`.**
 */

import {
  Account,
  Asset,
  Contract,
  Horizon,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  rpc as SorobanRpc,
  type Transaction,
} from '@stellar/stellar-sdk'

import { inclusionFee } from '../fees'
import { getFeePayerMode, peekFeePayerKeypair } from '../feePayer'
import { refusedMessage } from '../horizonError'
import { getNetwork } from '../network'
import { FAILED_MESSAGE, notSent } from '../txFailed'
import { walletLocal } from '../walletStorage'
import { isPrivacyEnabled, isStealthEnabled } from './config'
import { signPrivacyKeyDerivation } from './keys'
import {
  type StealthKeys,
  assertValidEd25519PublicKey,
  deriveStealthKeys,
  deriveStealthPrivateKey,
  ed25519PublicKeyFromScalar,
  hexToBytes,
  keyMaterialFromSeed,
  metaAddressFromKeys,
  signWithRawScalar,
  stellarAddressFromPublicKey,
} from './stealth'
import { whenFree } from '../rpcAsk'

/** Namespaced per network by `walletLocal`. Holds public data only. */
export const STEALTH_PENDING_SWEEPS_STORAGE_KEY = 'veil_stealth_pending_sweeps'

/** The wallet contract address of this device's wallet (see `backup.ts`). */
const OWN_WALLET_ADDRESS_KEY = 'invisible_wallet_address'

/** Default decorrelation window: 15 to 45 minutes, i.e. ~180 to ~540 ledgers. */
export const DEFAULT_MIN_DELAY_SECONDS = 900
export const DEFAULT_MAX_DELAY_SECONDS = 2700

/** Sweep transactions are valid for this long; unseen after it, they are rebuilt. */
export const SWEEP_TX_TIMEOUT_SECONDS = 60

/** Stellar's base reserve (protocol constant since v10): 0.5 XLM per entry. */
export const BASE_RESERVE_STROOPS = BigInt(5_000_000)

const STROOPS_PER_UNIT = BigInt(10_000_000)

export interface StealthAsset {
  code: string
  /** Required for every asset except native XLM. */
  issuer?: string
}

export type StealthSweepStatus = 'pending' | 'submitted' | 'completed' | 'failed'

export interface PendingStealthSweep {
  id: string
  /** Full 56-character G-address of the one-time stealth account. */
  oneTimePublicKey: string
  /** The sender's ephemeral public key R, 64 hex characters. Public. */
  ephemeralPublicKey: string
  /** Full 56-character C-address of the user's own Veil wallet. */
  destinationContractAddress: string
  /** Amount received, in decimal units, as seen when queued. */
  amount: string
  asset: StealthAsset
  createdAt: number
  scheduledExecutionTime: number
  delaySeconds: number
  status: StealthSweepStatus
  /** Hash of the latest submitted sweep transaction (of the confirmed one, once completed). */
  txHash?: string
  /**
   * Every transaction submitted for this payment, with the amount it moves. One
   * that went unconfirmed can still turn out to have landed (a lagging RPC, or
   * another tab), so all of them are checked before a failure is recorded.
   */
  submissions?: Array<{ hash: string; amount: string }>
  /** When the latest submitted transaction stops being valid (ms). */
  txExpiresAt?: number
  /** Amount actually moved, in decimal units, once confirmed. */
  sweptAmount?: string
  error?: string
  attempts: number
}

export interface ScheduleSweepOptions {
  oneTimePublicKey: string
  ephemeralPublicKey: string
  destinationContractAddress: string
  amount: string
  asset?: StealthAsset
  minDelaySeconds?: number
  maxDelaySeconds?: number
  now?: number
}

interface ChainOptions {
  rpcUrl?: string
  horizonUrl?: string
  networkPassphrase?: string
  /** Meta keys, injectable for tests; otherwise derived from the unlocked passkey. */
  metaKeys?: StealthKeys
}

export interface IngestStealthPaymentOptions extends ChainOptions {
  ephemeralPublicKey: string
  asset?: StealthAsset
  now?: number
}

export interface ExecuteSweepOptions extends ChainOptions {
  /** Skip the remaining decorrelation delay (explicit user override). */
  force?: boolean
  /** Poll interval while waiting for confirmation. */
  pollIntervalMs?: number
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

export class StealthSweepError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'StealthSweepError'
  }
}

// ── Guards ──────────────────────────────────────────────────────────────────

/**
 * The sweep runs only where both the privacy preview and the stealth scheme are
 * enabled. Both are unconditionally off on mainnet; stealth is also off on
 * testnet unless the build sets NEXT_PUBLIC_STEALTH_FEATURE_FLAG.
 */
export function isStealthSweepEnabled(): boolean {
  return isPrivacyEnabled() && isStealthEnabled()
}

function assertStealthEnabled(): void {
  if (!isStealthSweepEnabled()) {
    throw new StealthSweepError('Stealth payments are a testnet-only preview and are not enabled here.')
  }
}

export function getOwnWalletAddress(): string | null {
  return walletLocal.getItem(OWN_WALLET_ADDRESS_KEY)
}

function assertOwnWallet(destination: string): void {
  if (!StrKey.isValidContract(destination)) {
    throw new StealthSweepError(`Destination must be a contract address: ${destination}`)
  }
  const own = getOwnWalletAddress()
  if (!own || own !== destination) {
    throw new StealthSweepError(`Destination ${destination} is not this device's wallet.`)
  }
}

/**
 * Only native XLM. A sender cannot pay an issued asset (USDC, ...) to a fresh
 * one-time address: the account needs a trustline first, which only the
 * recipient could sign, after the account exists. Nothing does that yet, so
 * an issued asset is refused here instead of being queued and never sweepable.
 */
export function normalizeStealthAsset(asset: StealthAsset = { code: 'XLM' }): StealthAsset {
  const code = asset.code?.trim()
  if (!code) throw new StealthSweepError('Asset code is required.')
  if (asset.issuer || code.toUpperCase() !== 'XLM') {
    throw new StealthSweepError(
      `Only XLM can be received this way for now. ${code} would need a trustline on the one-time address, which nothing creates yet.`,
    )
  }
  return { code: 'XLM' }
}

// ── Amounts ─────────────────────────────────────────────────────────────────

/** Exact decimal string → stroops. No floating point. */
export function parseAmountToStroops(amount: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,7}))?$/.exec(amount.trim())
  if (!m) throw new StealthSweepError(`Invalid amount: ${amount}`)
  return BigInt(m[1]) * STROOPS_PER_UNIT + BigInt((m[2] ?? '').padEnd(7, '0'))
}

export function formatStroops(stroops: bigint): string {
  const whole = stroops / STROOPS_PER_UNIT
  const frac = (stroops % STROOPS_PER_UNIT).toString().padStart(7, '0').replace(/0+$/, '')
  return frac ? `${whole}.${frac}` : whole.toString()
}

// ── Randomness ──────────────────────────────────────────────────────────────

/** Uniform integer in [min, max] from crypto.getRandomValues (rejection sampling). */
function secureRandomInt(min: number, max: number): number {
  const range = max - min + 1
  if (range <= 1) return min
  const limit = Math.floor(0x1_0000_0000 / range) * range
  const buf = new Uint32Array(1)
  for (;;) {
    crypto.getRandomValues(buf)
    if (buf[0] < limit) return min + (buf[0] % range)
  }
}

function secureRandomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return `stealth_sweep_${Buffer.from(bytes).toString('hex')}`
}

export function calculateRandomDelay(
  minSeconds = DEFAULT_MIN_DELAY_SECONDS,
  maxSeconds = DEFAULT_MAX_DELAY_SECONDS,
): number {
  const min = Math.max(0, Math.floor(minSeconds))
  const max = Math.max(min, Math.floor(maxSeconds))
  return secureRandomInt(min, max)
}

// ── Queue storage ───────────────────────────────────────────────────────────

function isSweepRecord(value: unknown): value is PendingStealthSweep {
  const v = value as Partial<PendingStealthSweep> | null
  return (
    !!v &&
    typeof v.id === 'string' &&
    typeof v.oneTimePublicKey === 'string' &&
    typeof v.ephemeralPublicKey === 'string' &&
    typeof v.destinationContractAddress === 'string' &&
    typeof v.status === 'string'
  )
}

export function getPendingStealthSweeps(): PendingStealthSweep[] {
  try {
    const raw = walletLocal.getItem(STEALTH_PENDING_SWEEPS_STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter(isSweepRecord) : []
  } catch {
    return []
  }
}

export function savePendingStealthSweeps(sweeps: PendingStealthSweep[]): void {
  walletLocal.setItem(STEALTH_PENDING_SWEEPS_STORAGE_KEY, JSON.stringify(sweeps))
}

/**
 * Re-read the list and patch one record. `completed` is final: once a sweep is
 * confirmed, no later patch (another tab, a stale attempt) can change it.
 */
function updateSweep(id: string, patch: Partial<PendingStealthSweep>): PendingStealthSweep {
  const sweeps = getPendingStealthSweeps()
  const idx = sweeps.findIndex((s) => s.id === id)
  if (idx < 0) throw new StealthSweepError(`Stealth sweep not found: ${id}`)
  if (sweeps[idx].status === 'completed') return sweeps[idx]
  sweeps[idx] = { ...sweeps[idx], ...patch }
  savePendingStealthSweeps(sweeps)
  return sweeps[idx]
}

/** Remove a record (also how a completed one is dismissed). Refused while a submitted transaction is unresolved. */
export function removePendingStealthSweep(sweepId: string): void {
  const sweeps = getPendingStealthSweeps()
  const target = sweeps.find((s) => s.id === sweepId)
  if (target?.status === 'submitted') {
    throw new StealthSweepError('This sweep is waiting for confirmation and cannot be removed yet.')
  }
  savePendingStealthSweeps(sweeps.filter((s) => s.id !== sweepId))
}

export function scheduleStealthSweep(options: ScheduleSweepOptions): PendingStealthSweep {
  assertStealthEnabled()
  const {
    oneTimePublicKey,
    ephemeralPublicKey,
    destinationContractAddress,
    amount,
    minDelaySeconds = DEFAULT_MIN_DELAY_SECONDS,
    maxDelaySeconds = DEFAULT_MAX_DELAY_SECONDS,
    now = Date.now(),
  } = options

  if (!StrKey.isValidEd25519PublicKey(oneTimePublicKey)) {
    throw new StealthSweepError(`Invalid one-time stealth address: ${oneTimePublicKey}`)
  }
  parseEphemeralPublicKey(ephemeralPublicKey)
  assertOwnWallet(destinationContractAddress)
  const asset = normalizeStealthAsset(options.asset)
  if (parseAmountToStroops(amount) <= BigInt(0)) {
    throw new StealthSweepError('Amount must be positive.')
  }

  const current = getPendingStealthSweeps()
  const duplicate = current.find(
    (s) =>
      s.oneTimePublicKey === oneTimePublicKey &&
      s.asset.code === asset.code &&
      s.asset.issuer === asset.issuer &&
      s.status !== 'completed',
  )
  if (duplicate) return duplicate

  const delaySeconds = calculateRandomDelay(minDelaySeconds, maxDelaySeconds)
  const record: PendingStealthSweep = {
    id: secureRandomId(),
    oneTimePublicKey,
    ephemeralPublicKey: ephemeralPublicKey.trim().toLowerCase(),
    destinationContractAddress,
    amount,
    asset,
    createdAt: now,
    scheduledExecutionTime: now + delaySeconds * 1000,
    delaySeconds,
    status: 'pending',
    attempts: 0,
  }
  savePendingStealthSweeps([...current, record])
  return record
}

// ── Keys ────────────────────────────────────────────────────────────────────

/**
 * The stealth meta keys for the unlocked wallet, or null when the wallet is
 * locked or its spend key is not passkey-bound. Never prompts.
 *
 * They are derived from a signature by the spending-account (fee-payer) key.
 * That key comes from the passkey (PRF), but while the wallet is unlocked its
 * seed sits in this tab's sessionStorage (`feePayer.ts`), so anything that can
 * read that storage can derive these keys and spend unswept payments. That is
 * the same exposure the spending account itself has.
 */
export function getStealthMetaKeys(): StealthKeys | null {
  const mode = getFeePayerMode()
  if (mode !== 'prf-raw' && mode !== 'prf-hkdf') return null
  const keypair = peekFeePayerKeypair()
  if (!keypair) return null
  // The 64-byte Ed25519 signature is the seed; the module's spending and
  // viewing labels keep these keys apart from the pool seeds derived from the
  // same signature in keys.ts.
  return deriveStealthKeys(keyMaterialFromSeed(signPrivacyKeyDerivation(keypair).signature))
}

/** The meta-address senders pay to, or null when keys are unavailable. */
export function getMyStealthMetaAddress(): string | null {
  if (!isStealthSweepEnabled()) return null
  const keys = getStealthMetaKeys()
  return keys ? metaAddressFromKeys(keys) : null
}

function requireMetaKeys(options: ChainOptions): StealthKeys {
  const keys = options.metaKeys ?? getStealthMetaKeys()
  if (!keys) {
    throw new StealthSweepError(
      'Unlock your wallet with a passkey that supports PRF to use stealth payments.',
    )
  }
  return keys
}

/**
 * Parse the sender's ephemeral public key R (64 hex characters) and check it is
 * a valid prime-order Ed25519 point. Throws StealthSweepError, so a bad R is
 * reported, not retried as if it were a network blip.
 */
function parseEphemeralPublicKey(ephemeralPublicKey: string): Uint8Array {
  const hex = ephemeralPublicKey.trim().toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(hex)) {
    throw new StealthSweepError('The ephemeral key must be 64 hex characters.')
  }
  const bytes = hexToBytes(hex)
  try {
    assertValidEd25519PublicKey(bytes)
  } catch (err) {
    throw new StealthSweepError(`Invalid ephemeral key: ${err instanceof Error ? err.message : String(err)}`)
  }
  return bytes
}

/** A one-time key recovered by the recipient. In memory only, never stored. */
interface StealthOneTimeKey {
  /** The one-time raw scalar p, 32 bytes little-endian (not an RFC 8032 seed). */
  scalar: Uint8Array
  /** Full 56-character G-address for P = p·B. */
  publicKey: string
}

function recoverStealthOneTimeKey(keys: StealthKeys, ephemeralPublicKey: string): StealthOneTimeKey {
  const R = parseEphemeralPublicKey(ephemeralPublicKey)
  try {
    const scalar = deriveStealthPrivateKey(keys, R)
    return { scalar, publicKey: stellarAddressFromPublicKey(ed25519PublicKeyFromScalar(scalar)) }
  } catch (err) {
    throw new StealthSweepError(`Could not recover the one-time key: ${err instanceof Error ? err.message : String(err)}`)
  }
}

// ── Chain reads ─────────────────────────────────────────────────────────────

interface AccountBalances {
  /** Spendable stroops of the asset (balance minus selling liabilities). */
  asset: bigint
  /** Native stroops spendable above the minimum balance. */
  nativeSpendable: bigint
  sequence: string
}

type HorizonBalance = {
  asset_type: string
  asset_code?: string
  asset_issuer?: string
  balance: string
  selling_liabilities?: string
}

async function loadBalances(
  horizonUrl: string,
  address: string,
  asset: StealthAsset,
): Promise<AccountBalances | null> {
  const server = new Horizon.Server(horizonUrl)
  let account: Horizon.AccountResponse
  try {
    account = await server.loadAccount(address)
  } catch (err) {
    if ((err as { response?: { status?: number } })?.response?.status === 404) return null
    throw err
  }
  const balances = account.balances as unknown as HorizonBalance[]
  const spendable = (b: HorizonBalance | undefined) =>
    b ? parseAmountToStroops(b.balance) - parseAmountToStroops(b.selling_liabilities ?? '0') : BigInt(0)

  const native = balances.find((b) => b.asset_type === 'native')
  const entries =
    BigInt(2) +
    BigInt(account.subentry_count) +
    BigInt(account.num_sponsoring ?? 0) -
    BigInt(account.num_sponsored ?? 0)
  const nativeSpendable = spendable(native) - entries * BASE_RESERVE_STROOPS

  const held = asset.issuer
    ? balances.find((b) => b.asset_code === asset.code && b.asset_issuer === asset.issuer)
    : native
  return {
    asset: asset.issuer ? spendable(held) : nativeSpendable,
    nativeSpendable,
    sequence: account.sequence,
  }
}

/**
 * Turn a received stealth payment into a queued sweep: recover the one-time
 * address from the sender's ephemeral key, confirm the payment is there on
 * chain, and queue it with a randomised delay into this device's wallet.
 */
export async function ingestStealthPayment(options: IngestStealthPaymentOptions): Promise<PendingStealthSweep> {
  assertStealthEnabled()
  const keys = requireMetaKeys(options)
  const asset = normalizeStealthAsset(options.asset)
  const destination = getOwnWalletAddress()
  if (!destination) throw new StealthSweepError('No wallet found on this device.')

  const oneTime = recoverStealthOneTimeKey(keys, options.ephemeralPublicKey)
  const horizonUrl = options.horizonUrl ?? getNetwork().horizonUrl
  const balances = await loadBalances(horizonUrl, oneTime.publicKey, asset)
  if (!balances || balances.asset <= BigInt(0)) {
    throw new StealthSweepError(`No ${asset.code} payment found at ${oneTime.publicKey}.`)
  }

  return scheduleStealthSweep({
    oneTimePublicKey: oneTime.publicKey,
    ephemeralPublicKey: options.ephemeralPublicKey,
    destinationContractAddress: destination,
    amount: formatStroops(balances.asset),
    asset,
    now: options.now,
  })
}

// ── Execution ───────────────────────────────────────────────────────────────

const inFlight = new Set<string>()

type Confirmation = 'success' | 'failed' | 'not_found'

async function lookupTransaction(rpc: SorobanRpc.Server, hash: string): Promise<{ state: Confirmation; detail?: string }> {
  const res = await rpc.getTransaction(hash)
  if (res.status === SorobanRpc.Api.GetTransactionStatus.SUCCESS) return { state: 'success' }
  if (res.status === SorobanRpc.Api.GetTransactionStatus.FAILED) {
    const detail = (res as { resultXdr?: { result(): { switch(): { name: string } } } }).resultXdr
      ?.result()
      .switch().name
    return { state: 'failed', detail }
  }
  return { state: 'not_found' }
}

/** Poll until the transaction resolves or its validity window (plus margin) passes. */
async function waitForConfirmation(
  rpc: SorobanRpc.Server,
  hash: string,
  expiresAt: number,
  opts: Required<Pick<ExecuteSweepOptions, 'pollIntervalMs' | 'now' | 'sleep'>>,
): Promise<{ state: Confirmation; detail?: string }> {
  // A ledger closes every ~5s; give the last valid ledger time to be ingested.
  const deadline = expiresAt + 15_000
  for (;;) {
    const result = await lookupTransaction(rpc, hash)
    if (result.state !== 'not_found' || opts.now() >= deadline) return result
    await opts.sleep(opts.pollIntervalMs)
  }
}

async function buildSweepTransaction(params: {
  rpc: SorobanRpc.Server
  sweep: PendingStealthSweep
  sequence: string
  amount: bigint
  networkPassphrase: string
}): Promise<Transaction> {
  const { rpc, sweep, sequence, amount, networkPassphrase } = params
  const sac = new Contract(Asset.native().contractId(networkPassphrase))
  const tx = new TransactionBuilder(new Account(sweep.oneTimePublicKey, sequence), {
    fee: inclusionFee(),
    networkPassphrase,
  })
    .addOperation(
      sac.call(
        'transfer',
        nativeToScVal(sweep.oneTimePublicKey, { type: 'address' }),
        nativeToScVal(sweep.destinationContractAddress, { type: 'address' }),
        nativeToScVal(amount, { type: 'i128' }),
      ),
    )
    .setTimeout(SWEEP_TX_TIMEOUT_SECONDS)
    .build()

  const sim = await whenFree(() => rpc.simulateTransaction(tx))
  if (SorobanRpc.Api.isSimulationError(sim)) {
    throw new StealthSweepError(notSent(sim.error).message)
  }
  // Without testnet's room (@veil/testnet-fees): the amount is fitted to what is left after the fee, so what came back
  // from the room would stay behind in the one-time account.
  return SorobanRpc.assembleTransaction(tx, sim).build()
}

/**
 * Build a sweep that fits the account: the amount is what remains after the
 * reserve and the transaction's maximum fee, which come out of the same XLM.
 */
async function buildFittingSweep(
  rpc: SorobanRpc.Server,
  sweep: PendingStealthSweep,
  balances: AccountBalances,
  networkPassphrase: string,
): Promise<{ tx: Transaction; amount: bigint }> {
  const base = { rpc, sweep, sequence: balances.sequence, networkPassphrase }
  if (sweep.asset.issuer) {
    // Never queued since issued assets are refused; a hand-edited record lands here.
    throw new StealthSweepError(`Only XLM can be swept; ${sweep.asset.code} is not supported.`)
  }

  // The fee comes out of the same balance. Iterate until it is stable.
  let fee = BigInt(0)
  for (let i = 0; i < 3; i++) {
    const amount = balances.nativeSpendable - fee
    if (amount <= BigInt(0)) {
      throw new StealthSweepError('This payment is too small to cover the account reserve and the network fee.')
    }
    const tx = await buildSweepTransaction({ ...base, amount })
    const txFee = BigInt(tx.fee)
    if (amount + txFee <= balances.nativeSpendable) return { tx, amount }
    fee = txFee
  }
  throw new StealthSweepError('Could not fit the network fee into the sweep. Try again shortly.')
}

/**
 * Run `fn` holding the sweep's lock: an in-memory guard for this tab, and a Web
 * Lock (shared by every tab of this origin) where the browser has them. Without
 * the cross-tab lock, two tabs could build competing sweeps of the same payment;
 * the loser would then find the balance gone and report a failure for a payment
 * that was in fact swept.
 */
async function withSweepLock<T>(sweepId: string, fn: () => Promise<T>): Promise<T> {
  if (inFlight.has(sweepId)) throw new StealthSweepError('This sweep is already running.')
  inFlight.add(sweepId)
  try {
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined
    if (!locks?.request) return await fn()
    let ran = false
    const result = await locks.request(`veil-stealth-sweep:${sweepId}`, { ifAvailable: true }, async (lock) => {
      if (!lock) return undefined
      ran = true
      return fn()
    })
    if (!ran) throw new StealthSweepError('This sweep is already running in another tab.')
    return result as T
  } finally {
    inFlight.delete(sweepId)
  }
}

/** The first earlier submission of this sweep that landed, if any. */
async function findLandedSubmission(
  rpc: SorobanRpc.Server,
  sweepId: string,
): Promise<{ hash: string; amount: string } | null> {
  const record = getPendingStealthSweeps().find((s) => s.id === sweepId)
  for (const submission of record?.submissions ?? []) {
    try {
      if ((await lookupTransaction(rpc, submission.hash)).state === 'success') return submission
    } catch {
      // An unreachable RPC proves nothing either way; the next attempt checks again.
    }
  }
  return null
}

/**
 * Sweep one queued payment into the user's wallet. Resolves only once the
 * transaction is confirmed SUCCESS; otherwise the record is left `failed` (with
 * the reason, retryable) or `submitted` (still awaiting confirmation).
 */
export async function executeStealthSweep(
  sweepId: string,
  options: ExecuteSweepOptions = {},
): Promise<{ txHash: string }> {
  assertStealthEnabled()
  return withSweepLock(sweepId, () => runSweep(sweepId, options))
}

async function runSweep(sweepId: string, options: ExecuteSweepOptions): Promise<{ txHash: string }> {
  const now = options.now ?? Date.now
  const pollOpts = {
    pollIntervalMs: options.pollIntervalMs ?? 2_000,
    now,
    sleep: options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))),
  }

  // Read inside the lock: another tab may have finished it meanwhile.
  let sweep = getPendingStealthSweeps().find((s) => s.id === sweepId)
  if (!sweep) throw new StealthSweepError(`Stealth sweep not found: ${sweepId}`)
  if (sweep.status === 'completed') return { txHash: sweep.txHash ?? '' }

  const network = getNetwork()
  const networkPassphrase = options.networkPassphrase ?? network.networkPassphrase
  const rpc = new SorobanRpc.Server(options.rpcUrl ?? network.rpcUrl)

  const complete = (submission: { hash: string; amount: string }) => {
    updateSweep(sweepId, {
      status: 'completed',
      txHash: submission.hash,
      txExpiresAt: undefined,
      sweptAmount: submission.amount,
      error: undefined,
    })
    return { txHash: submission.hash }
  }

  /**
   * Record a failure, unless an earlier submission turns out to have landed:
   * then the payment was swept and the sweep is completed instead. A sweep that
   * finds the balance gone, or its sequence number used, is usually this case.
   */
  const settle = async (message: string, patch: Partial<PendingStealthSweep> = {}): Promise<{ txHash: string }> => {
    const landed = await findLandedSubmission(rpc, sweepId)
    if (landed) return complete(landed)
    updateSweep(sweepId, { status: 'failed', error: message, ...patch })
    throw new StealthSweepError(message)
  }

  // A transaction from an earlier attempt may still land: resolve it first.
  // Any earlier attempt means the delay was already honoured or waived.
  const resumed = !!sweep.txHash || sweep.attempts > 0
  if (sweep.txHash) {
    const pending = sweep.submissions?.find((s) => s.hash === sweep!.txHash) ?? { hash: sweep.txHash, amount: sweep.amount }
    const prior = await lookupTransaction(rpc, sweep.txHash)
    if (prior.state === 'success') return complete(pending)
    if (prior.state === 'not_found' && sweep.txExpiresAt && now() < sweep.txExpiresAt + 15_000) {
      const settled = await waitForConfirmation(rpc, sweep.txHash, sweep.txExpiresAt, pollOpts)
      if (settled.state === 'success') return complete(pending)
    }
    // FAILED, or expired unseen: it can never apply now, so a fresh build is safe.
    sweep = updateSweep(sweepId, { txHash: undefined, txExpiresAt: undefined })
  }

  if (!options.force && !resumed && now() < sweep.scheduledExecutionTime) {
    const remaining = Math.ceil((sweep.scheduledExecutionTime - now()) / 1000)
    throw new StealthSweepError(
      `Sweep is delayed for decorrelation. Scheduled in ${remaining} seconds. Pass force: true to sweep immediately.`,
    )
  }

  sweep = updateSweep(sweepId, { attempts: sweep.attempts + 1, error: undefined })

  let tx: Transaction
  let amount: bigint
  try {
    assertOwnWallet(sweep.destinationContractAddress)
    const keys = requireMetaKeys(options)
    const oneTime = recoverStealthOneTimeKey(keys, sweep.ephemeralPublicKey)
    if (oneTime.publicKey !== sweep.oneTimePublicKey) {
      throw new StealthSweepError(
        `This wallet's keys do not control ${sweep.oneTimePublicKey}; it was not paid to this wallet.`,
      )
    }

    const balances = await loadBalances(
      options.horizonUrl ?? network.horizonUrl,
      sweep.oneTimePublicKey,
      sweep.asset,
    )
    if (!balances) throw new StealthSweepError(`The one-time account ${sweep.oneTimePublicKey} does not exist.`)

    ;({ tx, amount } = await buildFittingSweep(rpc, sweep, balances, networkPassphrase))
    const signature = signWithRawScalar(tx.hash(), oneTime.scalar)
    // addSignature verifies the signature against the address, so a wrong key
    // fails here rather than on chain.
    tx.addSignature(oneTime.publicKey, Buffer.from(signature).toString('base64'))
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (!(err instanceof StealthSweepError)) {
      // A network or RPC read failed before anything was sent (a DNS blip, a
      // timeout). Nothing is wrong with the sweep, so it stays in its current
      // state for the executor's next tick instead of parking as `failed`
      // behind a manual retry. The attempt is not counted.
      updateSweep(sweepId, { attempts: sweep.attempts - 1, error: message })
      throw new StealthSweepError(`Could not reach the network: ${message}`)
    }
    return settle(message)
  }

  const txHash = tx.hash().toString('hex')
  const maxTime = Number(tx.timeBounds?.maxTime ?? 0) * 1000
  const txExpiresAt = maxTime > 0 ? maxTime : now() + SWEEP_TX_TIMEOUT_SECONDS * 1000
  const submission = { hash: txHash, amount: formatStroops(amount) }

  // Record the hash before sending, so a closed tab still resolves it next time.
  updateSweep(sweepId, {
    status: 'submitted',
    txHash,
    txExpiresAt,
    submissions: [...(sweep.submissions ?? []), submission],
  })

  let send: SorobanRpc.Api.SendTransactionResponse
  try {
    send = await rpc.sendTransaction(tx)
  } catch (err) {
    // Unknown whether it reached the network: keep the hash and let the next
    // attempt resolve it.
    const message = `Submission did not get a response: ${err instanceof Error ? err.message : String(err)}`
    updateSweep(sweepId, { status: 'failed', error: message })
    throw new StealthSweepError(message)
  }

  if (send.status === 'ERROR' || send.status === 'TRY_AGAIN_LATER') {
    // Not accepted into the queue, so this one can never land: forget it. An
    // ERROR such as a used sequence number can mean an earlier one did.
    const reason =
      send.status === 'ERROR'
        ? refusedMessage(send)
        : 'The network is busy. Try again shortly.'
    updateSweep(sweepId, { submissions: sweep.submissions ?? [] })
    return settle(reason, { txHash: undefined, txExpiresAt: undefined })
  }

  // PENDING or DUPLICATE: neither is confirmation. Wait for the ledger.
  const result = await waitForConfirmation(rpc, txHash, txExpiresAt, pollOpts)
  if (result.state === 'success') return complete(submission)
  if (result.state === 'failed') {
    console.error('[stealth-sweep] failed on chain:', result.detail)
    return settle(FAILED_MESSAGE, { txHash: undefined, txExpiresAt: undefined })
  }
  // Keep the hash: the next attempt looks it up again before building anew.
  updateSweep(sweepId, {
    status: 'failed',
    error: 'The sweep was not confirmed before it expired. Retry to check and resend.',
  })
  throw new StealthSweepError('The sweep was not confirmed before it expired. Retry to check and resend.')
}

/**
 * Run every sweep whose delay has elapsed, plus any submitted sweep whose
 * confirmation is still outstanding. Failed sweeps wait for an explicit retry.
 * Does nothing when the feature is off or the wallet is locked.
 */
export async function runDueStealthSweeps(
  options: ExecuteSweepOptions = {},
): Promise<Array<{ id: string; txHash?: string; error?: string }>> {
  if (!isStealthSweepEnabled()) return []
  if (!options.metaKeys && !getStealthMetaKeys()) return []
  const now = (options.now ?? Date.now)()
  const due = getPendingStealthSweeps().filter(
    (s) =>
      !inFlight.has(s.id) &&
      ((s.status === 'pending' && s.scheduledExecutionTime <= now) || s.status === 'submitted'),
  )
  const results: Array<{ id: string; txHash?: string; error?: string }> = []
  for (const s of due) {
    try {
      results.push({ id: s.id, ...(await executeStealthSweep(s.id, { ...options, force: false })) })
    } catch (err) {
      results.push({ id: s.id, error: err instanceof Error ? err.message : String(err) })
    }
  }
  return results
}

// ── Disclosure ──────────────────────────────────────────────────────────────

export interface StealthLinkageDisclosure {
  title: string
  summary: string
  hiddenGuarantees: string[]
  observableLinkage: string[]
  recommendation: string
}

export function getStealthLinkageDisclosure(): StealthLinkageDisclosure {
  return {
    title: 'Stealth receipt',
    summary:
      'Receive only: Veil cannot send to a stealth meta-address yet. A sender who has your meta-address pays a fresh one-time Stellar address instead of your wallet. Your Veil wallet is a smart contract, so the payment has to be moved (swept) into it before you can spend it.',
    hiddenGuarantees: [
      'Until the sweep, nobody, the sender included, can tell from the chain which wallet the one-time address belongs to.',
      'Your meta-address does not contain your wallet address, so sharing it does not reveal your wallet or its balance until a payment is swept.',
    ],
    observableLinkage: [
      'The sweep is a public transfer from the one-time address to your wallet. Once it lands, anyone who looks at the one-time address, the sender included, can see your wallet.',
      'Every stealth payment you sweep ends at the same wallet, so the payments become linked to each other, and each sender can then see your wallet’s balance and your other receipts. Payments that are due together are swept one after another.',
      'The amount is not split or varied: your wallet receives the payment minus the 1 XLM reserve left at the one-time address and the network fee.',
      'The only decorrelation is timing. The sweep waits a random 15 to 45 minutes after you add the payment, and it only runs while Veil is open and unlocked, so its real time also follows when you are online.',
      'Choosing "Sweep now" skips the delay, so the receipt and the sweep can be matched by time as well.',
      'The keys for one-time addresses come from your spending-account key. That key is derived from your passkey, but while the wallet is unlocked it is held in this tab’s session storage, and anything that can read it could also spend payments that have not been swept yet.',
    ],
    recommendation:
      'To break the on-chain link as well, deposit the funds into the Stellar Private Payments (SPP) shielded pool instead.',
  }
}

/** Exposed for tests: drop the in-memory in-flight guard. */
export function __resetStealthSweepState(): void {
  inFlight.clear()
}
