/**
 * Putting Blend's test USDC into the places the yield screen (`/yield`)
 * compares, taking all of it out, and moving it from one place to another.
 * Testnet only.
 *
 * A place is one of Blend's two testnet lending pools or DeFindex's USDC
 * vault (lib/yield/testnet.ts). Every transaction comes from the spending
 * account, as Earn's do: the passkey approves on this device, then the
 * spending account's key signs and pays (lib/sorobanTx.ts).
 *
 * A move is two transactions in turn, after one passkey approval: the first
 * takes everything out of one place into the spending account, the second
 * puts what actually arrived into the other. When the second fails, the
 * money stays in the spending account, and the result says so and carries the
 * deposit still to make (finishMove).
 *
 * A transaction the network did not confirm (lib/txUnconfirmed.ts) may still
 * go through, so it is never reported as one that did not: the result
 * carries its hash, and sentOutcome asks the network about it later.
 *
 * What went into a pool is kept on this device (lib/blendDeposits.ts), as
 * Earn keeps it, so the interest a pool position earned can be shown.
 */
import { Address, Contract, TransactionBuilder, nativeToScVal, rpc as SorobanRpc, xdr, type Account } from '@stellar/stellar-sdk'
import { RequestType } from '@blend-capital/blend-sdk'

import { buildBlendSubmitXdr, loadPool, readPoolStatus, withdrawAllRequest, type BlendRequest } from '../blend'
import { recordDeposit, recordWithdrawnAll } from '../blendDeposits'
import { poolStatusInfo } from '../blendStatus'
import { inclusionFee } from '../fees'
import { getNetwork } from '../network'
import { requirePasskey } from '../passkeyAuth'
import { getFeePayerKeypair } from '../passkeySigner'
import { simulateRead } from '../sorobanRead'
import { signAndSubmitSorobanXdr } from '../sorobanTx'
import { UnconfirmedTransactionError } from '../txUnconfirmed'
import { TX_VALID_SECONDS } from '../txValidity'
import { BLEND_TEST_USDC } from './testnet'
import { formatUnits, minimumOut, returnedBy, tokenBalance } from './testUsdc'

/** A place to put an asset: a Blend lending pool or a DeFindex vault. */
export interface YieldPlace {
  kind: 'pool' | 'vault'
  /** The pool's or the vault's contract id. */
  id: string
  /** The asset put in and taken out, by contract id. */
  asset: string
}

const NOTHING_THERE = 'Nothing of yours is in that place.'
const POOL_UNREADABLE = 'Could not read the pool just now. Try again in a moment.'
const VAULT_UNREADABLE = 'Could not read the vault just now. Try again in a moment.'

/** How long to wait before reading again a balance that has not caught up with a confirmed transaction. */
const BALANCE_RETRY_MS = 1_500

const i128 = (value: bigint): xdr.ScVal => nativeToScVal(value, { type: 'i128' })
const i128Vec = (values: bigint[]): xdr.ScVal => xdr.ScVal.scvVec(values.map(i128))

/** A thrown value's message: an Error's, a JSON-RPC error object's, or the value as text. */
function messageOf(err: unknown): string {
  if (err instanceof Error) return err.message
  const message = (err as { message?: unknown } | null | undefined)?.message
  return typeof message === 'string' ? message : String(err)
}

const nameOf = (asset: string): string => (asset === BLEND_TEST_USDC.contract ? BLEND_TEST_USDC.label : asset)

function assertTestnet(): void {
  if (getNetwork().name !== 'testnet') throw new Error('Yield runs on testnet only for now.')
}

/** The first amount of an answer that lists one amount per asset, or null when it is not one. */
function firstAmount(value: unknown): bigint | null {
  if (!Array.isArray(value)) return null
  const first: unknown = value[0]
  return typeof first === 'bigint' ? first : null
}

// ── Reading a place ────────────────────────────────────────────────────────

/** A pool position's value now, interest included, and the pool's status number. */
async function readPoolPosition(poolId: string, asset: string, account: string): Promise<{ value: bigint; status: number | null }> {
  try {
    const pool = await loadPool(poolId)
    const reserve = pool.reserves.get(asset)
    if (reserve) return { value: (await pool.loadUser(account)).getSupply(reserve), status: readPoolStatus(pool) }
  } catch {
    throw new Error(POOL_UNREADABLE)
  }
  throw new Error(`This pool does not lend ${nameOf(asset)}.`)
}

/**
 * A pool position's value now, interest included, in the asset's smallest
 * units; 0 when there is none. Throws when the pool cannot be read.
 */
export async function readPoolSupply(poolId: string, asset: string, account: string): Promise<bigint> {
  return (await readPoolPosition(poolId, asset, account)).value
}

async function readVault(vault: string, fn: string, args: xdr.ScVal[]): Promise<unknown> {
  const net = getNetwork()
  const value = await simulateRead(new SorobanRpc.Server(net.rpcUrl), vault, fn, args, net.networkPassphrase)
  if (value === null) throw new Error(VAULT_UNREADABLE)
  return value
}

/** The assets a vault holds, by contract id, in its own order: get_assets(). Throws when it cannot be read. */
export async function readVaultAssets(vault: string): Promise<string[]> {
  const sets = await readVault(vault, 'get_assets', [])
  if (!Array.isArray(sets)) throw new Error(VAULT_UNREADABLE)
  return sets.map((set: unknown) => {
    const address = (set as { address?: unknown } | null)?.address
    if (typeof address !== 'string') throw new Error(VAULT_UNREADABLE)
    return address
  })
}

/**
 * The vault shares `account` holds, and what they are worth now in the
 * vault's one asset: balance(), then get_asset_amounts_per_shares(), which
 * is the sum withdraw() pays for those shares. Throws when it cannot be read.
 */
export async function readVaultHolding(vault: string, account: string): Promise<{ shares: bigint; worth: bigint }> {
  const shares = await readVault(vault, 'balance', [new Address(account).toScVal()])
  if (typeof shares !== 'bigint') throw new Error(VAULT_UNREADABLE)
  if (shares <= 0n) return { shares: 0n, worth: 0n }
  const worth = firstAmount(await readVault(vault, 'get_asset_amounts_per_shares', [i128(shares)]))
  if (worth === null) throw new Error(VAULT_UNREADABLE)
  return { shares, worth }
}

/** What `account` has in a place now, in the asset's smallest units: a pool position's value, or what its vault shares are worth. */
export async function readHeld(place: YieldPlace, account: string): Promise<bigint> {
  if (place.kind === 'pool') return readPoolSupply(place.id, place.asset, account)
  return (await readVaultHolding(place.id, account)).worth
}

/**
 * Veil uses a vault only when it holds exactly the asset being put in or
 * taken out, so every list of amounts it sends has one entry. Read fresh
 * before each deposit and withdrawal.
 */
async function checkVault(place: YieldPlace): Promise<void> {
  const assets = await readVaultAssets(place.id)
  if (assets.length !== 1 || assets[0] !== place.asset) {
    throw new Error(`This vault does not hold ${nameOf(place.asset)} alone, so Veil does not use it.`)
  }
}

/** Throws, with the reason, when `place` would refuse a deposit now. */
async function checkTakesDeposits(place: YieldPlace, account: string): Promise<void> {
  if (place.kind === 'vault') return checkVault(place)
  const info = poolStatusInfo((await readPoolPosition(place.id, place.asset, account)).status)
  if (!info.canSupply) throw new Error(info.notice ?? 'This pool is not taking deposits.')
}

// ── Building transactions ──────────────────────────────────────────────────

/** An unsigned call from `source`, which lib/sorobanTx.ts simulates, signs and sends. */
function callXdr(source: Account, contract: string, fn: string, args: xdr.ScVal[]): string {
  return new TransactionBuilder(source, { fee: inclusionFee(), networkPassphrase: getNetwork().networkPassphrase })
    .addOperation(new Contract(contract).call(fn, ...args))
    .setTimeout(TX_VALID_SECONDS)
    .build()
    .toXDR()
}

/**
 * A deposit of `amount` into a DeFindex vault that holds one asset, from
 * `source`: deposit(amounts_desired, amounts_min, from, invest), invest true.
 * Such a vault takes exactly the amount it is given (process_deposit in
 * DeFindex's vault), so the minimum is the whole amount.
 */
export function vaultDepositXdr(source: Account, vault: string, amount: bigint): string {
  return callXdr(source, vault, 'deposit', [
    i128Vec([amount]),
    i128Vec([amount]),
    new Address(source.accountId()).toScVal(),
    xdr.ScVal.scvBool(true),
  ])
}

/**
 * A withdrawal of `shares` from a DeFindex vault that holds one asset, to
 * `source`: withdraw(withdraw_shares, min_amounts_out, from). `worth` is what
 * the vault said a moment before that the shares pay; the minimum is that
 * less 1%.
 */
export function vaultWithdrawXdr(source: Account, vault: string, shares: bigint, worth: bigint): string {
  return callXdr(source, vault, 'withdraw', [
    i128(shares),
    i128Vec([minimumOut(worth)]),
    new Address(source.accountId()).toScVal(),
  ])
}

/** The pool request that supplies `amount` of an asset: request_type 0. */
export function supplyRequest(asset: string, amount: bigint): BlendRequest {
  return { request_type: RequestType.Supply, address: asset, amount }
}

/** One pool submit from `account` holding `request`, simulated and assembled by lib/blend.ts. */
async function poolSubmitXdr(poolId: string, account: string, request: BlendRequest): Promise<string> {
  const built = await buildBlendSubmitXdr({
    poolId,
    sourceAddress: account,
    fromAddress: account,
    toAddress: account,
    spenderAddress: account,
    requests: [request],
  })
  if (!built) throw new Error('Could not build the transaction for this pool.')
  return built
}

async function sourceAccount(account: string): Promise<Account> {
  return new SorobanRpc.Server(getNetwork().rpcUrl).getAccount(account)
}

/** The deposit of `amount` into `place` from `account`, unsigned, built from fresh reads. */
export async function buildDepositXdr(place: YieldPlace, account: string, amount: bigint): Promise<string> {
  if (place.kind === 'pool') return poolSubmitXdr(place.id, account, supplyRequest(place.asset, amount))
  await checkVault(place)
  return vaultDepositXdr(await sourceAccount(account), place.id, amount)
}

/**
 * The withdrawal of everything `account` has in `place`, unsigned, built from
 * fresh reads: a pool position through withdrawAllRequest, all of a vault's
 * shares for at least what they are worth now less 1%.
 */
export async function buildWithdrawAllXdr(place: YieldPlace, account: string): Promise<string> {
  if (place.kind === 'pool') {
    const { value } = await readPoolPosition(place.id, place.asset, account)
    if (value <= 0n) throw new Error(NOTHING_THERE)
    return poolSubmitXdr(place.id, account, withdrawAllRequest(place.asset, value))
  }
  await checkVault(place)
  const { shares, worth } = await readVaultHolding(place.id, account)
  if (shares <= 0n) throw new Error(NOTHING_THERE)
  return vaultWithdrawXdr(await sourceAccount(account), place.id, shares, worth)
}

// ── Sending ────────────────────────────────────────────────────────────────

function send(built: string, signerSecret: string): Promise<string> {
  const net = getNetwork()
  return signAndSubmitSorobanXdr({ xdr: built, signerSecret, rpcUrl: net.rpcUrl, networkPassphrase: net.networkPassphrase })
}

/**
 * Whether a vault deposit passed money on to a strategy, from deposit's
 * return value: (amounts, shares minted, allocations). A DeFindex vault
 * invests a deposit only in strategies that already hold some of the asset,
 * so while its strategy holds nothing the deposit stays idle in the vault.
 * Null when the value is not that shape.
 */
export function vaultDepositInvested(returned: unknown): boolean | null {
  if (!Array.isArray(returned) || returned.length !== 3) return null
  const allocations: unknown = returned[2]
  if (allocations === null) return false
  if (!Array.isArray(allocations)) return null
  return allocations.some((allocation: unknown) => {
    const strategies = (allocation as { strategy_allocations?: unknown } | null)?.strategy_allocations
    return (
      Array.isArray(strategies) &&
      strategies.some((strategy: unknown) => {
        const amount = (strategy as { amount?: unknown } | null)?.amount
        return typeof amount === 'bigint' && amount > 0n
      })
    )
  })
}

/**
 * What a withdrawal put in the spending account: the vault's own answer when
 * there is one (withdraw returns the amounts it paid), else the balance after
 * less the balance before. A pool's answer is the account's positions, not an
 * amount. Null when neither can be read.
 */
async function amountArrived(place: YieldPlace, hash: string, account: string, before: bigint | null): Promise<bigint | null> {
  if (place.kind === 'vault') {
    const paid = firstAmount(await returnedBy(hash))
    if (paid !== null && paid > 0n) return paid
  }
  if (before === null) return null
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, BALANCE_RETRY_MS))
    const after = await tokenBalance(place.asset, account)
    if (after === null) return null
    if (after > before) return after - before
  }
  return null
}

/**
 * Puts `amount` into `place` from `account`, and for a pool records it in
 * lib/blendDeposits.ts against what the position held just before. The
 * callers ask for the passkey first.
 */
async function depositAndRecord(
  place: YieldPlace,
  account: string,
  amount: bigint,
  signerSecret: string,
): Promise<{ hash: string; invested: boolean | null }> {
  if (place.kind === 'vault') {
    const hash = await send(await buildDepositXdr(place, account, amount), signerSecret)
    return { hash, invested: vaultDepositInvested(await returnedBy(hash)) }
  }
  const { value: before, status } = await readPoolPosition(place.id, place.asset, account)
  const info = poolStatusInfo(status)
  if (!info.canSupply) throw new Error(info.notice ?? 'This pool is not taking deposits.')
  const hash = await send(await buildDepositXdr(place, account, amount), signerSecret)
  recordDeposit(account, place.id, place.asset, amount, before)
  return { hash, invested: null }
}

// ── What the screen calls ──────────────────────────────────────────────────

/** What putting money into a place did. */
export interface PutInResult {
  hash: string
  /** What went in, in the asset's smallest units. */
  amount: bigint
  /**
   * For a vault, whether it passed the money on to its strategy
   * (vaultDepositInvested): false means it sits idle in the vault. Null for a
   * pool, or when the deposit's return value could not be read.
   */
  invested: boolean | null
}

/** What taking everything out of a place did. */
export interface TakeOutResult {
  hash: string
  /** What arrived in the spending account, in the asset's smallest units; null when it could not be read. */
  amount: bigint | null
}

/** The deposit a move did not make. What it took out is in the spending account. */
export interface UnfinishedMove {
  to: YieldPlace
  /** What arrived in the spending account, in the asset's smallest units; null when it could not be read. */
  amount: bigint | null
}

/** A transaction sent without the network confirming it (lib/txUnconfirmed.ts): it may still go through. */
export interface SentTx {
  hash: string
  /** The last moment it can go through, in Unix seconds; null when not known. */
  validUntil: number | null
}

const sentOf = (err: UnconfirmedTransactionError): SentTx => ({ hash: err.hash, validUntil: err.validUntil })

/** How a move ended. Only `withdraw-failed` is known to leave the money where it was. */
export type MoveResult =
  /** Both went through: `amount` left the first place and went into the second. */
  | { status: 'moved'; amount: bigint; withdrawHash: string; depositHash: string; invested: boolean | null }
  /** The first did not go through, so nothing moved. */
  | { status: 'withdraw-failed'; error: string }
  /**
   * The first was sent, but the network did not confirm it, and just after,
   * the first place still held the money or could not be read: the first may
   * have gone through, or may still. Nothing else was sent.
   */
  | { status: 'withdraw-unconfirmed'; error: string; sent: SentTx }
  /**
   * The first went through and the second did not: the money is in the
   * spending account, and `unfinished` is the deposit still to make. When
   * `sent` is set, the second was sent without the network confirming it, so
   * it may have gone in after all: check it (sentOutcome) before anything
   * more is put in.
   */
  | { status: 'deposit-failed'; withdrawHash: string; error: string; unfinished: UnfinishedMove; sent: SentTx | null }

/**
 * Puts `amount` of the spending account's asset into `place`. Checks the
 * account holds that much and the place takes deposits before asking for the
 * passkey; then one approval, one transaction. Throws with a sentence a
 * person can act on; a cancelled passkey throws as lib/passkeyAuth.ts does.
 */
export async function putIn(place: YieldPlace, amount: bigint): Promise<PutInResult> {
  assertTestnet()
  if (amount <= 0n) throw new Error('Enter how much to put in.')
  const payer = getFeePayerKeypair()
  const account = payer.publicKey()
  const held = await tokenBalance(place.asset, account)
  if (held === null) {
    throw new Error(`Could not read your spending account's ${nameOf(place.asset)}. It may hold none yet. Nothing was sent.`)
  }
  if (held < amount) {
    throw new Error(`Your spending account holds ${formatUnits(held)} ${nameOf(place.asset)}, less than ${formatUnits(amount)}.`)
  }
  await checkTakesDeposits(place, account)

  await requirePasskey()
  const put = await depositAndRecord(place, account, amount, payer.secret())
  return { hash: put.hash, amount, invested: put.invested }
}

/**
 * Takes everything the spending account has in `place` back to it. Refuses
 * before asking for the passkey when there is nothing there, or the vault
 * holds anything besides the asset; then one approval, one transaction.
 */
export async function takeOutAll(place: YieldPlace): Promise<TakeOutResult> {
  assertTestnet()
  const payer = getFeePayerKeypair()
  const account = payer.publicKey()
  if ((await readHeld(place, account)) <= 0n) throw new Error(NOTHING_THERE)
  if (place.kind === 'vault') await checkVault(place)

  await requirePasskey()
  const before = await tokenBalance(place.asset, account)
  const hash = await send(await buildWithdrawAllXdr(place, account), payer.secret())
  if (place.kind === 'pool') recordWithdrawnAll(account, place.id, place.asset)
  return { hash, amount: await amountArrived(place, hash, account, before) }
}

/**
 * Moves everything the spending account has in `from` to `to`, two places for
 * the same asset. One passkey approval, then two transactions in turn:
 * everything out of `from`, then what actually arrived into `to`.
 *
 * Throws, with nothing sent, when there is nothing in `from`, when a vault
 * holds anything besides the asset, when `to` would refuse a deposit, or when
 * the passkey is cancelled (as lib/passkeyAuth.ts throws). Once the passkey
 * approves, it returns how the move ended instead.
 */
export async function moveAll(from: YieldPlace, to: YieldPlace): Promise<MoveResult> {
  assertTestnet()
  if (from.asset !== to.asset) throw new Error('A move is between two places for the same asset.')
  if (from.kind === to.kind && from.id === to.id) throw new Error('Choose a different place to move it to.')
  const payer = getFeePayerKeypair()
  const account = payer.publicKey()
  if ((await readHeld(from, account)) <= 0n) throw new Error(NOTHING_THERE)
  if (from.kind === 'vault') await checkVault(from)
  await checkTakesDeposits(to, account)

  await requirePasskey()

  let before: bigint | null = null
  let withdrawHash: string
  try {
    before = await tokenBalance(from.asset, account)
    // A pool does not say what it paid, so without this there would be no
    // knowing how much to put in.
    if (before === null && from.kind === 'pool') {
      throw new Error(`Could not read your spending account's ${nameOf(from.asset)} just now. Nothing was sent.`)
    }
    withdrawHash = await send(await buildWithdrawAllXdr(from, account), payer.secret())
  } catch (err) {
    if (err instanceof UnconfirmedTransactionError) return afterUnconfirmedWithdrawal(from, to, account, before, err)
    return { status: 'withdraw-failed', error: messageOf(err) }
  }
  if (from.kind === 'pool') recordWithdrawnAll(account, from.id, from.asset)

  const amount = await amountArrived(from, withdrawHash, account, before)
  if (amount === null) {
    return {
      status: 'deposit-failed',
      withdrawHash,
      error: 'It came out, but how much arrived could not be read, so none of it was put in.',
      unfinished: { to, amount: null },
      sent: null,
    }
  }
  try {
    const put = await depositAndRecord(to, account, amount, payer.secret())
    return { status: 'moved', amount, withdrawHash, depositHash: put.hash, invested: put.invested }
  } catch (err) {
    return {
      status: 'deposit-failed',
      withdrawHash,
      error: messageOf(err),
      unfinished: { to, amount },
      sent: err instanceof UnconfirmedTransactionError ? sentOf(err) : null,
    }
  }
}

/**
 * Where a move stands when its first transaction was sent without the network
 * confirming it. What `from` holds now says whether it went through: while it
 * still holds the money, or cannot be read, the first may have gone through
 * or may still, and nothing else is sent. Once the money has left it, the first went
 * through, and the deposit is left to make: nothing is put in after a
 * transaction the network did not confirm until the person asks.
 */
async function afterUnconfirmedWithdrawal(
  from: YieldPlace,
  to: YieldPlace,
  account: string,
  before: bigint | null,
  err: UnconfirmedTransactionError,
): Promise<MoveResult> {
  const left = await readHeld(from, account).catch(() => null)
  if (left === null || left > 0n) return { status: 'withdraw-unconfirmed', error: err.message, sent: sentOf(err) }
  if (from.kind === 'pool') recordWithdrawnAll(account, from.id, from.asset)
  return {
    status: 'deposit-failed',
    withdrawHash: err.hash,
    error: 'The network did not confirm the first transaction in time, so the second was not sent.',
    unfinished: { to, amount: await amountArrived(from, err.hash, account, before) },
    sent: null,
  }
}

/** What the network says now of a transaction sent without its confirmation. */
export type SentOutcome = 'went-through' | 'did-not' | 'not-yet' | 'unknown'

/**
 * How far back the network must remember for "not found" to mean "never": the
 * transaction's whole window, and an hour more for clocks that disagree.
 */
const LOOKBACK_SECONDS = TX_VALID_SECONDS + 3_600

/**
 * Whether a transaction sent without confirmation went through, as the
 * network says now, by its own clock: it did; it did not (it failed, or its
 * time bounds ran out before any ledger took it); it can still go through; or
 * the network cannot say (it did not answer, or it no longer remembers the
 * ledgers that could have taken it).
 */
export async function sentOutcome(sent: SentTx): Promise<SentOutcome> {
  let result: SorobanRpc.Api.GetTransactionResponse
  try {
    result = await new SorobanRpc.Server(getNetwork().rpcUrl).getTransaction(sent.hash)
  } catch {
    return 'unknown'
  }
  if (result.status === SorobanRpc.Api.GetTransactionStatus.SUCCESS) return 'went-through'
  if (result.status === SorobanRpc.Api.GetTransactionStatus.FAILED) return 'did-not'
  if (sent.validUntil === null) return 'unknown'
  // Not found. Until a ledger closes after its time bounds, one can still take it.
  if (Number(result.latestLedgerCloseTime) <= sent.validUntil) return 'not-yet'
  return Number(result.oldestLedgerCloseTime) <= sent.validUntil - LOOKBACK_SECONDS ? 'did-not' : 'unknown'
}

/**
 * Makes the deposit a move left undone: what arrived, or `amount` when that
 * could not be read. One passkey approval, one transaction.
 */
export async function finishMove(unfinished: UnfinishedMove, amount: bigint | null = unfinished.amount): Promise<PutInResult> {
  if (amount === null) throw new Error('Enter how much to put in.')
  return putIn(unfinished.to, amount)
}
