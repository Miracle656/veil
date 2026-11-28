/**
 * Decorrelated sweep of stealth payments into the user's Veil wallet (#1323).
 *
 * A stealth payment lands at a one-time G-address (see `stealth.ts`). This
 * module queues it, waits a randomised delay so the sweep is not joined to the
 * receipt by timestamp, then moves it into the user's own wallet contract.
 *
 * Safety properties, each one a review finding on the first version of this:
 *
 *  - **No secret is stored.** A queued sweep holds only public data: the
 *    one-time address and the ephemeral key R the sender published. The
 *    one-time scalar is re-derived from the passkey at sweep time, so clearing
 *    site data, or losing the queue, never strands money: re-importing R from
 *    the sender recovers the payment. The queue is explicitly excluded from
 *    backups because there is nothing secret or irreplaceable in it.
 *  - **Done means confirmed.** A sweep is `completed` only after
 *    `getTransaction` reports SUCCESS. PENDING / DUPLICATE are polled; a
 *    transaction not seen by its expiry is rebuilt; failures stay visible with
 *    a retry.
 *  - **Testnet-only, behind the privacy flag.** Every entry point refuses when
 *    `isPrivacyEnabled()` is false, which is always the case on mainnet.
 *  - **Destination is the user's own wallet**, checked when queued and again
 *    when swept.
 *  - **Issued assets must name their issuer**; only a bare `XLM` is native.
 *  - **XLM sweeps leave the fee and the account reserve behind**, so sweeping
 *    the full balance cannot fail for lack of either.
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
import { getNetwork } from '../network'
import { walletLocal } from '../walletStorage'
import { isPrivacyEnabled } from './config'
import { signPrivacyKeyDerivation } from './keys'
import {
  type StealthMetaKeys,
  deriveStealthMetaKeys,
  parseEphemeralPublicKey,
  recoverStealthOneTimeKey,
  signWithStealthScalar,
  stealthMetaAddress,
} from './stealth'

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
  /** Hash of the latest submitted sweep transaction. */
  txHash?: string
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
  metaKeys?: StealthMetaKeys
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

function assertStealthEnabled(): void {
  if (!isPrivacyEnabled()) {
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

export function normalizeStealthAsset(asset: StealthAsset = { code: 'XLM' }): StealthAsset {
  const code = asset.code?.trim()
  if (!code) throw new StealthSweepError('Asset code is required.')
  if (!asset.issuer) {
    if (code.toUpperCase() !== 'XLM') {
      throw new StealthSweepError(`Asset ${code} needs its issuer; only XLM is native.`)
    }
    return { code: 'XLM' }
  }
  if (!StrKey.isValidEd25519PublicKey(asset.issuer)) {
    throw new StealthSweepError(`Invalid issuer for ${code}: ${asset.issuer}`)
  }
  // Validates the code's length and charset.
  new Asset(code, asset.issuer)
  return { code, issuer: asset.issuer }
}

function toSdkAsset(asset: StealthAsset): Asset {
  return asset.issuer ? new Asset(asset.code, asset.issuer) : Asset.native()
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

function updateSweep(id: string, patch: Partial<PendingStealthSweep>): PendingStealthSweep {
  const sweeps = getPendingStealthSweeps()
  const idx = sweeps.findIndex((s) => s.id === id)
  if (idx < 0) throw new StealthSweepError(`Stealth sweep not found: ${id}`)
  sweeps[idx] = { ...sweeps[idx], ...patch }
  savePendingStealthSweeps(sweeps)
  return sweeps[idx]
}

/** Remove a record. Refused while a submitted transaction is unresolved. */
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
 */
export function getStealthMetaKeys(): StealthMetaKeys | null {
  const mode = getFeePayerMode()
  if (mode !== 'prf-raw' && mode !== 'prf-hkdf') return null
  const keypair = peekFeePayerKeypair()
  if (!keypair) return null
  return deriveStealthMetaKeys(signPrivacyKeyDerivation(keypair).signature)
}

/** The meta-address senders pay to, or null when keys are unavailable. */
export function getMyStealthMetaAddress(): string | null {
  if (!isPrivacyEnabled()) return null
  const keys = getStealthMetaKeys()
  return keys ? stealthMetaAddress(keys) : null
}

function requireMetaKeys(options: ChainOptions): StealthMetaKeys {
  const keys = options.metaKeys ?? getStealthMetaKeys()
  if (!keys) {
    throw new StealthSweepError(
      'Unlock your wallet with a passkey that supports PRF to use stealth payments.',
    )
  }
  return keys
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
  const sac = new Contract(toSdkAsset(sweep.asset).contractId(networkPassphrase))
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

  const sim = await rpc.simulateTransaction(tx)
  if (SorobanRpc.Api.isSimulationError(sim)) {
    throw new StealthSweepError(`Simulation failed: ${sim.error}`)
  }
  return SorobanRpc.assembleTransaction(tx, sim).build()
}

/**
 * Build a sweep that fits the account: for XLM the amount is what remains after
 * the reserve and the transaction's maximum fee; for an issued asset the whole
 * balance moves and the fee must be covered by the account's spare XLM.
 */
async function buildFittingSweep(
  rpc: SorobanRpc.Server,
  sweep: PendingStealthSweep,
  balances: AccountBalances,
  networkPassphrase: string,
): Promise<{ tx: Transaction; amount: bigint }> {
  const base = { rpc, sweep, sequence: balances.sequence, networkPassphrase }
  if (sweep.asset.issuer) {
    if (balances.asset <= BigInt(0)) throw new StealthSweepError(`Nothing left to sweep at ${sweep.oneTimePublicKey}.`)
    const tx = await buildSweepTransaction({ ...base, amount: balances.asset })
    if (BigInt(tx.fee) > balances.nativeSpendable) {
      throw new StealthSweepError(
        `The one-time account needs ${formatStroops(BigInt(tx.fee))} XLM above its reserve to pay the fee.`,
      )
    }
    return { tx, amount: balances.asset }
  }

  // Native: the fee comes out of the same balance. Iterate until it is stable.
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
 * Sweep one queued payment into the user's wallet. Resolves only once the
 * transaction is confirmed SUCCESS; otherwise the record is left `failed` (with
 * the reason, retryable) or `submitted` (still awaiting confirmation).
 */
export async function executeStealthSweep(
  sweepId: string,
  options: ExecuteSweepOptions = {},
): Promise<{ txHash: string }> {
  assertStealthEnabled()
  if (inFlight.has(sweepId)) throw new StealthSweepError('This sweep is already running.')
  inFlight.add(sweepId)
  try {
    return await runSweep(sweepId, options)
  } finally {
    inFlight.delete(sweepId)
  }
}

async function runSweep(sweepId: string, options: ExecuteSweepOptions): Promise<{ txHash: string }> {
  const now = options.now ?? Date.now
  const pollOpts = {
    pollIntervalMs: options.pollIntervalMs ?? 2_000,
    now,
    sleep: options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))),
  }

  let sweep = getPendingStealthSweeps().find((s) => s.id === sweepId)
  if (!sweep) throw new StealthSweepError(`Stealth sweep not found: ${sweepId}`)
  if (sweep.status === 'completed') return { txHash: sweep.txHash ?? '' }

  const network = getNetwork()
  const networkPassphrase = options.networkPassphrase ?? network.networkPassphrase
  const rpc = new SorobanRpc.Server(options.rpcUrl ?? network.rpcUrl)

  // A transaction from an earlier attempt may still land: resolve it first.
  // Any earlier attempt means the delay was already honoured or waived.
  const resumed = !!sweep.txHash || sweep.attempts > 0
  if (sweep.txHash) {
    const prior = await lookupTransaction(rpc, sweep.txHash)
    if (prior.state === 'success') {
      updateSweep(sweepId, { status: 'completed', error: undefined })
      return { txHash: sweep.txHash }
    }
    if (prior.state === 'not_found' && sweep.txExpiresAt && now() < sweep.txExpiresAt + 15_000) {
      const settled = await waitForConfirmation(rpc, sweep.txHash, sweep.txExpiresAt, pollOpts)
      if (settled.state === 'success') {
        updateSweep(sweepId, { status: 'completed', error: undefined })
        return { txHash: sweep.txHash }
      }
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

  const fail = (message: string): never => {
    updateSweep(sweepId, { status: 'failed', error: message })
    throw new StealthSweepError(message)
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
    const signature = signWithStealthScalar(oneTime.scalar, tx.hash())
    // addSignature verifies the signature against the address, so a wrong key
    // fails here rather than on chain.
    tx.addSignature(oneTime.publicKey, Buffer.from(signature).toString('base64'))
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err))
  }

  const txHash = tx.hash().toString('hex')
  const maxTime = Number(tx.timeBounds?.maxTime ?? 0) * 1000
  const txExpiresAt = maxTime > 0 ? maxTime : now() + SWEEP_TX_TIMEOUT_SECONDS * 1000

  // Record the hash before sending, so a closed tab still resolves it next time.
  updateSweep(sweepId, { status: 'submitted', txHash, txExpiresAt })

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
    // Not accepted into the queue; nothing can land.
    const reason =
      send.status === 'ERROR'
        ? `Transaction rejected: ${send.errorResult?.result().switch().name ?? 'unknown error'}`
        : 'The network is busy. Try again shortly.'
    updateSweep(sweepId, { status: 'failed', error: reason, txHash: undefined, txExpiresAt: undefined })
    throw new StealthSweepError(reason)
  }

  // PENDING or DUPLICATE: neither is confirmation. Wait for the ledger.
  const result = await waitForConfirmation(rpc, txHash, txExpiresAt, pollOpts)
  if (result.state === 'success') {
    updateSweep(sweepId, { status: 'completed', sweptAmount: formatStroops(amount), error: undefined })
    return { txHash }
  }
  if (result.state === 'failed') {
    const reason = `Transaction failed on chain${result.detail ? `: ${result.detail}` : ''}.`
    updateSweep(sweepId, { status: 'failed', error: reason, txHash: undefined, txExpiresAt: undefined })
    throw new StealthSweepError(reason)
  }
  const reason = 'The sweep was not confirmed before it expired. Retry to check and resend.'
  updateSweep(sweepId, { status: 'failed', error: reason })
  throw new StealthSweepError(reason)
}

/**
 * Run every sweep whose delay has elapsed, plus any submitted sweep whose
 * confirmation is still outstanding. Failed sweeps wait for an explicit retry.
 * Does nothing when the feature is off or the wallet is locked.
 */
export async function runDueStealthSweeps(
  options: ExecuteSweepOptions = {},
): Promise<Array<{ id: string; txHash?: string; error?: string }>> {
  if (!isPrivacyEnabled()) return []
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
    title: 'Private Receipt (Stealth Transfer)',
    summary:
      'A stealth payment hides your wallet from the sender by paying a one-time Stellar address only your passkey can spend from. Your Veil wallet is a smart contract, so the payment has to be moved (swept) into it before you can spend it.',
    hiddenGuarantees: [
      'The sender cannot see which wallet received these funds; they only used your public stealth meta-address.',
      'Your wallet waits a random 15 to 45 minutes before sweeping, so the sweep cannot be matched to the payment by its timestamp alone.',
    ],
    observableLinkage: [
      'The sweep itself is public: anyone can see a transfer from the one-time address to your wallet address.',
      'Because the one-time address only received this payment, following that transfer links the payment to your wallet, and the swept amount is close to the amount paid.',
      'Choosing "Sweep now" skips the delay, so the receipt and the sweep can be matched by time as well.',
    ],
    recommendation:
      'To break the on-chain link as well, deposit the funds into the Stellar Private Payments (SPP) shielded pool instead.',
  }
}

/** Exposed for tests: drop the in-memory in-flight guard. */
export function __resetStealthSweepState(): void {
  inFlight.clear()
}
