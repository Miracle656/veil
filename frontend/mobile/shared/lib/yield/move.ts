// Copied from frontend/wallet/lib/yield/move.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * Putting USDC into the places the yield screen (`/yield`) uses, taking it
 * out, and moving it from one place to another.
 *
 * A place is one on the list of the network it is on (lib/yield/places.ts): on
 * testnet Blend's two lending pools and DeFindex's USDC vault, for Blend's test
 * USDC; on mainnet Blend's Fixed v2.1 pool, and Fixed V2 to take out of, for
 * Circle's USDC. Anything else is refused. Every transaction comes from the spending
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
 * A move is kept on this device (lib/yield/unfinished.ts) before its first
 * transaction is sent, with its hash, and brought up to date as each step ends,
 * so closing the page in the middle loses nothing. While one is unfinished no
 * other starts, and nothing else goes into the place it was going.
 *
 * What went into a pool is kept on this device too (lib/blendDeposits.ts), for
 * Earn and this screen, so the interest a position earned can be shown. It is
 * marked as not known while a transaction that changes it is unconfirmed.
 *
 * Earn uses putIn and takeOutAll on mainnet, so both screens check the same.
 *
 * On mainnet more is asked before the passkey: that putting in is open here,
 * and the amount is within the limits (lib/yield/open.ts); that the pool is
 * active; what it has free (lib/yield/free.ts); and that the account has the
 * XLM for the fees and can hold USDC (lib/yield/ready.ts). Each transaction is
 * looked at once more, as it is signed (lib/yield/check.ts). Taking money out
 * is stopped by none of the switch, the limits, the pool's status, or a check
 * that got no answer.
 */
import { Address, Contract, TransactionBuilder, nativeToScVal, rpc as SorobanRpc, xdr, type Account } from '@stellar/stellar-sdk'
import { RequestType } from '@blend-capital/blend-sdk'

import { buildBlendSubmit, buildBlendSubmitXdr, loadPool, readPoolStatus, withdrawAllRequest, type BlendRequest } from '../blend'
import { doubtRecord, recordDeposit, recordWithdrawn, recordWithdrawnAll } from '../blendDeposits'
import { inclusionFee } from '../fees'
import { getNetwork, type VeilNetwork } from '../network'
import { requirePasskey } from '../passkeyAuth'
import { getFeePayerKeypair } from '../passkeySigner'
import { rpcOptions } from '../rpcOptions'
import { simulateRead } from '../sorobanRead'
import { signAndSubmitSorobanXdr } from '../sorobanTx'
import { technicalDetail } from '../txFailed'
import { UnconfirmedTransactionError } from '../txUnconfirmed'
import { TX_VALID_SECONDS } from '../txValidity'
import { checkPoolTransaction, type ExpectedPoolCall } from './check'
import { freeInPool, takeOutPlan } from './free'
import { depositLimits, limitRefusal, yieldIsOpen } from './open'
import { depositRefusal, listedPlace, placesOn, type ListedPlace } from './places'
import { feeOf, letHoldUsdc, requireXlm, requireXlmForTrustline } from './ready'
import { readSpendingFunds, type SpendingFunds } from './spending'
import { halfMoveOf, keepHalfMove, stepHalfMove, type HalfMove } from './unfinished'
import { firstAmount, formatUnits, minimumOut, returnedBy, tokenBalance } from './units'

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

function nameOf(asset: string): string {
  const { contract, label } = placesOn(getNetwork().name).asset
  return asset === contract ? label : asset
}

// ── What may be sent at all ────────────────────────────────────────────────

/** The place as `net` lists it. Throws for any other: an id, an asset or a kind that is not on that network's list. */
function requireListed(place: YieldPlace, net: VeilNetwork): ListedPlace {
  const listed = listedPlace(place, net.name)
  if (!listed) throw new Error(`That is not a place Veil uses on ${net.displayName}.`)
  return listed
}

/** Throws unless new money may go into `place` on `net`, by the list alone. */
function requireForDeposits(place: YieldPlace, net: VeilNetwork): ListedPlace {
  const listed = requireListed(place, net)
  if (listed.takeOutOnly) throw new Error(`Veil no longer puts money into ${listed.name}. You can take money out of it, or move it.`)
  return listed
}

/** Throws while putting in and moving are closed on `net` in this browser. */
function requireOpen(net: VeilNetwork): void {
  if (!yieldIsOpen(net.name)) throw new Error('Putting money in is closed on mainnet for now. You can still take money out.')
}

/**
 * Throws when the wallet is no longer on the network an action began on: what
 * was read and checked there says nothing about another.
 */
function requireStillOn(net: VeilNetwork): void {
  if (getNetwork().name !== net.name) throw new Error('The wallet’s network changed, so nothing more was sent.')
}

/** What a person can do about a pool's own refusals (`PoolError` in Blend's pool/src/errors.rs). */
const POOL_WORDS: Record<string, string> = {
  '1206': 'This pool is not taking deposits now.',
  '1207': 'The pool has less free to pay out now than that: the rest is lent out. Take out less, or try again later.',
  '1220': 'This pool is full and takes no more deposits now.',
  '1223': 'This pool has closed USDC to deposits.',
}

/**
 * A pool's refusal in words, or the error as it came. Only a refusal in the
 * simulation means that nothing was sent: one that reached the network and
 * failed there moved nothing, and cost its fee.
 */
function explainPool(err: unknown): Error {
  const message = technicalDetail(err)
  const words = POOL_WORDS[/(?:Error\(Contract, #|sceContract=)(\d+)/.exec(message)?.[1] ?? '']
  if (words === undefined) return err instanceof Error ? err : new Error(message)
  return new Error(`${words} ${message.startsWith('Simulation failed') ? 'Nothing was sent.' : 'The transaction failed on the network, so no USDC moved.'}`)
}

// ── Reading a place ────────────────────────────────────────────────────────

interface PoolPosition {
  /** What it is worth now, interest included. */
  value: bigint
  /** The pool's status number, or null when it gave none. */
  status: number | null
  /** What the pool can pay out now: what it has not lent out, and never more than it holds. */
  free: () => Promise<bigint>
}

/** A position in a pool, read now. */
async function readPoolPosition(poolId: string, asset: string, account: string): Promise<PoolPosition> {
  try {
    const pool = await loadPool(poolId)
    const reserve = pool.reserves.get(asset)
    if (reserve) {
      return {
        value: (await pool.loadUser(account)).getSupply(reserve),
        status: readPoolStatus(pool),
        free: () => freeInPool(poolId, asset, reserve),
      }
    }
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
  const value = await simulateRead(new SorobanRpc.Server(net.rpcUrl, rpcOptions(net.rpcUrl)), vault, fn, args, net.networkPassphrase)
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
  const refused = depositRefusal((await readPoolPosition(place.id, place.asset, account)).status, getNetwork().name)
  if (refused) throw new Error(refused)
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
  const submit = {
    poolId,
    sourceAddress: account,
    fromAddress: account,
    toAddress: account,
    spenderAddress: account,
    requests: [request],
  }
  if (getNetwork().name === 'mainnet') {
    return buildBlendSubmit(submit).catch((err: unknown) => {
      throw explainPool(err)
    })
  }
  const built = await buildBlendSubmitXdr(submit)
  if (!built) throw new Error('Could not build the transaction for this pool.')
  return built
}

async function sourceAccount(account: string): Promise<Account> {
  return new SorobanRpc.Server(getNetwork().rpcUrl, rpcOptions(getNetwork().rpcUrl)).getAccount(account)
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

/**
 * Signs and sends on `net`, the network the action began on. On mainnet the
 * transaction is first held against `expected`, as it will be signed, and
 * nothing is signed without one. `onSending` is given its hash just before it
 * is sent, and stops it by throwing.
 */
function send(
  net: VeilNetwork,
  built: string,
  signerSecret: string,
  expected: ExpectedPoolCall | null,
  onSending?: (sent: SentTx) => void,
): Promise<string> {
  requireStillOn(net)
  return signAndSubmitSorobanXdr({
    xdr: built,
    signerSecret,
    rpcUrl: net.rpcUrl,
    networkPassphrase: net.networkPassphrase,
    onSending,
    ...(net.name === 'mainnet' && {
      check: (tx) => {
        requireStillOn(net)
        if (!expected) throw new Error('This transaction was not checked, so it was not signed.')
        checkPoolTransaction(tx, expected)
      },
    }),
  }).catch((err: unknown) => {
    // What it says of a transaction that may have gone through is kept as it is.
    throw net.name === 'mainnet' && !(err instanceof UnconfirmedTransactionError) ? explainPool(err) : err
  })
}

/**
 * send(), for a transaction that changes a position in `place`. A pool's record
 * (lib/blendDeposits.ts) is not known from just before it is sent until the
 * network answers: `record` then writes what it did, or it is put back as it
 * was when nothing happened. One the network never confirmed leaves it unknown.
 */
async function sendAndRecord(
  net: VeilNetwork,
  place: YieldPlace,
  account: string,
  built: string,
  signerSecret: string,
  expected: ExpectedPoolCall | null,
  record: () => void,
  onSending?: (sent: SentTx) => void,
): Promise<string> {
  let putBack: (() => void) | undefined
  const doubt = () => {
    if (place.kind === 'pool') putBack ??= doubtRecord(account, place.id, place.asset)
  }
  try {
    const hash = await send(net, built, signerSecret, expected, (sent) => {
      onSending?.(sent)
      doubt()
    })
    putBack?.()
    if (place.kind === 'pool') record()
    return hash
  } catch (err) {
    if (!(err instanceof UnconfirmedTransactionError)) putBack?.()
    throw err
  }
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
 * lib/blendDeposits.ts against what the position held just before. The list
 * and the pool's status are asked again here, just before it is signed. The
 * callers ask for the passkey first.
 */
async function depositAndRecord(
  net: VeilNetwork,
  place: YieldPlace,
  account: string,
  amount: bigint,
  signerSecret: string,
  onSending: (sent: SentTx) => void,
): Promise<{ hash: string; invested: boolean | null }> {
  requireStillOn(net)
  requireForDeposits(place, net)
  if (place.kind === 'vault') {
    const hash = await send(net, await buildDepositXdr(place, account, amount), signerSecret, null, onSending)
    return { hash, invested: vaultDepositInvested(await returnedBy(hash)) }
  }
  const { value: before, status } = await readPoolPosition(place.id, place.asset, account)
  const refused = depositRefusal(status, net.name)
  if (refused) throw new Error(refused)
  const hash = await sendAndRecord(
    net,
    place,
    account,
    await buildDepositXdr(place, account, amount),
    signerSecret,
    { action: 'put-in', pool: place.id, asset: place.asset, account, amount },
    () => recordDeposit(account, place.id, place.asset, amount, before),
    onSending,
  )
  return { hash, invested: null }
}

/** One withdrawal from a pool on mainnet. */
interface Withdrawal {
  hash: string
  /** What it asked the pool for: the position's value, or less. */
  asked: bigint
  /** What of the position stays in the pool. */
  left: bigint
  /** The spending account's balance just before; null when it could not be read. */
  before: bigint | null
}

/** What a withdrawal from a pool could take now: `wanted` of a position, or all of it when null. */
async function planWithdrawal(place: YieldPlace, account: string, wanted: bigint | null) {
  const position = await readPoolPosition(place.id, place.asset, account)
  if (position.value <= 0n) throw new Error(NOTHING_THERE)
  const asked = wanted === null || wanted >= position.value ? position.value : wanted
  const free = await position.free()
  const { amount } = takeOutPlan(asked, free)
  // Asked for all of it, the pool is asked for more than there is, so no interest is left behind.
  const request: BlendRequest =
    amount === position.value
      ? withdrawAllRequest(place.asset, position.value)
      : { request_type: RequestType.Withdraw, address: place.asset, amount }
  return { value: position.value, asked, free, amount, request }
}

type WithdrawalPlan = Awaited<ReturnType<typeof planWithdrawal>>

/** Throws, with what the pool has, when a plan cannot take anything, or cannot take all of what a move needs. */
function requireFree(plan: WithdrawalPlan, name: string, wholeMove: boolean): void {
  if (wholeMove && plan.amount < plan.asked) {
    throw new Error(
      `${name} has ${formatUnits(plan.free)} free to pay out now, less than the ${formatUnits(plan.asked)} to move. ` +
        'The rest is lent out. Move less, or try again later. Nothing was sent.',
    )
  }
  if (plan.amount <= 0n) {
    throw new Error(`Everything in ${name} is lent out just now, so nothing can come out until borrowers repay or others lend more. Nothing was sent.`)
  }
}

/** Takes `wanted`, or everything there is, out of a mainnet pool, read again just before it is signed, and records it. */
async function withdrawAndRecord(
  net: VeilNetwork,
  place: YieldPlace,
  account: string,
  signerSecret: string,
  wanted: bigint | null,
  /** For a move, which needs all of what it asked for: keeps it, just before this is sent. */
  keep?: (sent: SentTx, asked: bigint) => void,
): Promise<Withdrawal> {
  requireStillOn(net)
  const move = keep !== undefined
  const plan = await planWithdrawal(place, account, wanted)
  requireFree(plan, requireListed(place, net).name, move)
  const before = await tokenBalance(place.asset, account)
  // Without it there would be no knowing how much came out to put in.
  if (before === null && move) throw new Error(`Could not read your spending account's ${nameOf(place.asset)} just now. Nothing was sent.`)
  const built = await poolSubmitXdr(place.id, account, plan.request)
  const left = plan.value - plan.amount
  const hash = await sendAndRecord(
    net,
    place,
    account,
    built,
    signerSecret,
    { action: 'take-out', pool: place.id, asset: place.asset, account, amount: plan.request.amount },
    () => {
      if (left === 0n) recordWithdrawnAll(account, place.id, place.asset)
      else recordWithdrawn(account, place.id, place.asset, plan.amount)
    },
    keep && ((sent) => keep(sent, plan.amount)),
  )
  return { hash, asked: plan.amount, left, before }
}

/**
 * What a mainnet withdrawal put in the spending account. The balance also
 * counts anything else that arrived with it, so a change clearly larger than
 * what was asked for, by more than a thousandth, is taken as what was asked.
 */
async function arrivedFrom(place: YieldPlace, out: Withdrawal, account: string): Promise<bigint | null> {
  const change = await amountArrived(place, out.hash, account, out.before)
  return change !== null && change > out.asked + out.asked / 1_000n + 1n ? out.asked : change
}

// ── One move at a time, kept on this device ────────────────────────────────

/** Throws while a move is unfinished, for `account` on `net`. */
function requireNoMove(net: VeilNetwork, account: string): void {
  if (halfMoveOf(account, net.name)) {
    throw new Error('Your last move is not finished. Settle it first, at the top of Yield. Nothing was sent.')
  }
}

/** Throws while an unfinished move was going into `place`: what it put in, or did not, comes first. */
function requireNoMoveInto(net: VeilNetwork, account: string, place: YieldPlace): void {
  const move = halfMoveOf(account, net.name)
  if (move?.to.id === place.id) {
    throw new Error(`A move into ${move.toName} is not finished. Settle it first, at the top of Yield. Nothing was sent.`)
  }
}

/** The kept move, which the first transaction of a new one begins, just before it is sent. Throws when it cannot be kept. */
function beginMove(
  net: VeilNetwork,
  account: string,
  from: YieldPlace,
  to: YieldPlace,
  amount: bigint | null,
  sent: SentTx,
): HalfMove {
  // Again here: another window may have begun one since.
  requireNoMove(net, account)
  const move: HalfMove = {
    fromName: requireListed(from, net).name,
    to: { kind: to.kind, id: to.id, asset: to.asset },
    toName: requireListed(to, net).name,
    amount,
    withdrawHash: sent.hash,
    first: { validUntil: sent.validUntil },
    error: '',
    sent: null,
  }
  if (!keepHalfMove(account, move, net.name)) {
    throw new Error('This browser does not let Veil keep a note of the move, so it was not started. Nothing was sent.')
  }
  return move
}

/**
 * Makes a kept move's deposit, of `amount`, after the passkey: keeps its hash
 * just before it is sent, and what became of it after. Throws as
 * depositAndRecord does.
 */
async function depositForMove(
  net: VeilNetwork,
  move: HalfMove,
  account: string,
  amount: bigint,
  signerSecret: string,
): Promise<{ hash: string; invested: boolean | null }> {
  let now = move
  try {
    const done = await depositAndRecord(net, move.to, account, amount, signerSecret, (sent) => {
      const next: HalfMove = { ...now, amount, error: '', sent }
      if (!stepHalfMove(account, now, next, net.name)) {
        throw new Error('This move was carried on, or left, in another window, so nothing more was sent here.')
      }
      now = next
    })
    stepHalfMove(account, now, null, net.name)
    return done
  } catch (err) {
    const unconfirmed = err instanceof UnconfirmedTransactionError
    stepHalfMove(account, now, { ...now, amount: unconfirmed ? amount : move.amount, error: messageOf(err), sent: unconfirmed ? sentOf(err) : null }, net.name)
    throw err
  }
}

// ── What a mainnet action needs, asked before the passkey ──────────────────

/** What the spending account holds, or undefined when Horizon does not answer. */
const fundsIfRead = (account: string): Promise<SpendingFunds | null | undefined> =>
  readSpendingFunds(account).catch(() => undefined)

const NO_ACCOUNT_YET = 'Your spending account is not on the network yet. Send it some XLM first.'
const FUNDS_UNREADABLE = "Could not read your spending account just now, so its XLM for fees is not known. Nothing was sent. Try again in a moment."

/** The same, for putting in and moving, which wait until it is known. */
async function fundsToSpend(account: string): Promise<SpendingFunds> {
  const funds = await fundsIfRead(account)
  if (funds === undefined) throw new Error(FUNDS_UNREADABLE)
  if (funds === null) throw new Error(NO_ACCOUNT_YET)
  return funds
}

/** Whether the pool answered and refused. Anything else is a read that failed, and the withdrawal itself is left to find out. */
const poolRefused = (err: unknown) => /Simulation failed|Nothing was sent/.test(technicalDetail(err))

/**
 * Before the passkey, for taking money out of a mainnet pool: that there is
 * something to take, and that the account is not known to lack what it needs.
 * What gets no answer stops nothing. Says whether it first has to be let hold USDC.
 */
async function readyToTakeOut(net: VeilNetwork, place: YieldPlace, account: string): Promise<{ needsTrustline: boolean }> {
  const plan = await planWithdrawal(place, account, null)
  requireFree(plan, requireListed(place, net).name, false)
  const funds = await fundsIfRead(account)
  if (funds && !funds.canHold) {
    requireXlmForTrustline(funds)
    return { needsTrustline: true }
  }
  const built = await poolSubmitXdr(place.id, account, plan.request).catch((err: unknown) => {
    if (poolRefused(err)) throw err
    return null
  })
  if (built !== null && funds) requireXlm(funds, feeOf(built, net), ' for the network fee.')
  return { needsTrustline: false }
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
  /** On mainnet, what is still in the place, because the pool had less free than all of it. Left out when nothing is. */
  left?: bigint
  /** The transaction before it that let the spending account hold USDC, which locks 0.5 XLM. Left out when it already could. */
  trustlineHash?: string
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
 * Puts `amount` of the spending account's asset into `place`. Checks the place
 * is one for deposits on this network, that the account holds that much and
 * that the place takes deposits before asking for the passkey; then one
 * approval, one transaction. Throws with a sentence a person can act on; a
 * cancelled passkey throws as lib/passkeyAuth.ts does.
 */
export async function putIn(place: YieldPlace, amount: bigint): Promise<PutInResult> {
  return put(place, amount, limitRefusal(amount, getNetwork().name), null)
}

/** `refused` is why the amount is outside the limits, if it is; `finishing` the kept move this deposit finishes. */
async function put(place: YieldPlace, amount: bigint, refused: string | null, finishing: HalfMove | null): Promise<PutInResult> {
  const net = getNetwork()
  requireForDeposits(place, net)
  requireOpen(net)
  if (amount <= 0n) throw new Error('Enter how much to put in.')
  if (refused) throw new Error(refused)
  const payer = getFeePayerKeypair()
  const account = payer.publicKey()
  if (!finishing) requireNoMoveInto(net, account, place)
  const funds = net.name === 'mainnet' ? await fundsToSpend(account) : null
  if (funds && !funds.canHold) {
    throw new Error(
      `Your spending account cannot hold ${nameOf(place.asset)} yet, so there is none to put in. ` +
        'Move some into it from your wallet first: that lets it hold it, which locks 0.5 XLM.',
    )
  }
  const held = await tokenBalance(place.asset, account)
  if (held === null) {
    throw new Error(`Could not read your spending account's ${nameOf(place.asset)}. It may hold none yet. Nothing was sent.`)
  }
  if (held < amount) {
    throw new Error(`Your spending account holds ${formatUnits(held)} ${nameOf(place.asset)}, less than ${formatUnits(amount)}.`)
  }
  await checkTakesDeposits(place, account)
  if (funds) {
    const fee = feeOf(await buildDepositXdr(place, account, amount), net)
    requireXlm(funds, 2n * fee, ': the network fee now, and one to take the money out again.')
  }

  await requirePasskey()
  const done = finishing
    ? await depositForMove(net, finishing, account, amount, payer.secret())
    : await depositAndRecord(net, place, account, amount, payer.secret(), () => requireNoMoveInto(net, account, place))
  return { hash: done.hash, amount, invested: done.invested }
}

/**
 * Takes everything the spending account has in `place` back to it. Refuses
 * before asking for the passkey when there is nothing there, or the vault
 * holds anything besides the asset; then one approval, one transaction.
 *
 * On mainnet, when the pool has less free than that, it takes what there is
 * and gives back what stays (`left`). An account that cannot hold USDC is let
 * hold it first, under the same approval.
 */
export async function takeOutAll(place: YieldPlace): Promise<TakeOutResult> {
  const net = getNetwork()
  requireListed(place, net)
  const payer = getFeePayerKeypair()
  const account = payer.publicKey()
  if (net.name === 'mainnet') {
    const { needsTrustline } = await readyToTakeOut(net, place, account)
    await requirePasskey()
    requireStillOn(net)
    const trustlineHash = needsTrustline ? await letHoldUsdc(payer, net) : null
    const out = await withdrawAndRecord(net, place, account, payer.secret(), null).catch((err: unknown) => {
      if (trustlineHash === null || err instanceof UnconfirmedTransactionError) throw err
      throw new Error(
        'Your spending account can hold USDC now, which locks 0.5 XLM. The withdrawal itself did not go through, so your USDC is ' +
          `still in the pool: ${messageOf(err).replace(/ ?Nothing was sent\.$/, '')}`,
      )
    })
    return {
      hash: out.hash,
      amount: await arrivedFrom(place, out, account),
      ...(out.left > 0n && { left: out.left }),
      ...(trustlineHash !== null && { trustlineHash }),
    }
  }

  if ((await readHeld(place, account)) <= 0n) throw new Error(NOTHING_THERE)
  if (place.kind === 'vault') await checkVault(place)

  await requirePasskey()
  const before = await tokenBalance(place.asset, account)
  const hash = await sendAndRecord(net, place, account, await buildWithdrawAllXdr(place, account), payer.secret(), null, () =>
    recordWithdrawnAll(account, place.id, place.asset),
  )
  return { hash, amount: await amountArrived(place, hash, account, before) }
}

/**
 * Moves everything the spending account has in `from` to `to`, two places for
 * the same asset. One passkey approval, then two transactions in turn:
 * everything out of `from`, then what actually arrived into `to`.
 *
 * On mainnet `amount` moves a part and leaves the rest where it is, since a
 * deposit has a most while Yield is new.
 *
 * Throws, with nothing sent, when the last move is unfinished, when there is nothing in `from`, when a vault
 * holds anything besides the asset, when `to` would refuse a deposit, or when
 * the passkey is cancelled (as lib/passkeyAuth.ts throws). Once the passkey
 * approves, it returns how the move ended instead.
 */
export async function moveAll(from: YieldPlace, to: YieldPlace, amount: bigint | null = null): Promise<MoveResult> {
  const net = getNetwork()
  if (from.asset !== to.asset) throw new Error('A move is between two places for the same asset.')
  if (from.kind === to.kind && from.id === to.id) throw new Error('Choose a different place to move it to.')
  requireListed(from, net)
  requireForDeposits(to, net)
  requireOpen(net)
  const payer = getFeePayerKeypair()
  const account = payer.publicKey()
  requireNoMove(net, account)
  if (net.name === 'mainnet') return moveOnMainnet(net, from, to, account, payer.secret(), amount)

  const held = await readHeld(from, account)
  if (held <= 0n) throw new Error(NOTHING_THERE)
  if (from.kind === 'vault') await checkVault(from)
  await checkTakesDeposits(to, account)

  await requirePasskey()

  let before: bigint | null = null
  let withdrawHash: string
  let kept = null as HalfMove | null
  try {
    before = await tokenBalance(from.asset, account)
    // A pool does not say what it paid, so without this there would be no
    // knowing how much to put in.
    if (before === null && from.kind === 'pool') {
      throw new Error(`Could not read your spending account's ${nameOf(from.asset)} just now. Nothing was sent.`)
    }
    withdrawHash = await sendAndRecord(
      net,
      from,
      account,
      await buildWithdrawAllXdr(from, account),
      payer.secret(),
      null,
      () => recordWithdrawnAll(account, from.id, from.asset),
      (sent) => {
        // A vault says what it paid; its answer is read later.
        kept = beginMove(net, account, from, to, from.kind === 'pool' ? held : null, sent)
      },
    )
  } catch (err) {
    if (err instanceof UnconfirmedTransactionError) return afterUnconfirmedWithdrawal(net, from, to, account, before, err, kept)
    if (kept) stepHalfMove(account, kept, null, net.name)
    return { status: 'withdraw-failed', error: messageOf(err) }
  }
  return putWhatArrived(net, kept!, account, payer.secret(), await amountArrived(from, withdrawHash, account, before))
}

/** A move's second transaction, once the first went through: puts in what arrived, or says why it did not. */
async function putWhatArrived(
  net: VeilNetwork,
  kept: HalfMove,
  account: string,
  signerSecret: string,
  amount: bigint | null,
): Promise<MoveResult> {
  const { to, withdrawHash } = kept
  const error = amount === null ? 'It came out, but how much arrived could not be read, so none of it was put in.' : ''
  const now: HalfMove = { ...kept, first: null, amount, error }
  stepHalfMove(account, kept, now, net.name)
  if (amount === null) return { status: 'deposit-failed', withdrawHash, error, unfinished: { to, amount }, sent: null }
  try {
    const done = await depositForMove(net, now, account, amount, signerSecret)
    return { status: 'moved', amount, withdrawHash, depositHash: done.hash, invested: done.invested }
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

/** moveAll on mainnet, between two pools, once the places are known to be the right ones. */
async function moveOnMainnet(
  net: VeilNetwork,
  from: YieldPlace,
  to: YieldPlace,
  account: string,
  signerSecret: string,
  wanted: bigint | null,
): Promise<MoveResult> {
  const plan = await planWithdrawal(from, account, wanted)
  const refused = limitRefusal(plan.asked, net.name)
  if (refused) throw new Error(`${refused} A move puts in what it takes out, so choose an amount between the two.`)
  requireFree(plan, requireListed(from, net).name, true)
  await checkTakesDeposits(to, account)
  const funds = await fundsToSpend(account)
  if (!funds.canHold) {
    throw new Error(`Your spending account cannot hold ${nameOf(from.asset)} yet. Take the money out first: that lets it hold it.`)
  }
  const fee = feeOf(await poolSubmitXdr(from.id, account, plan.request), net)
  requireXlm(funds, 3n * fee, ': a network fee for each of the two transactions, and one to take the money out again.')

  await requirePasskey()

  let out: Withdrawal
  let kept = null as HalfMove | null
  try {
    out = await withdrawAndRecord(net, from, account, signerSecret, wanted, (sent, asked) => {
      kept = beginMove(net, account, from, to, asked, sent)
    })
  } catch (err) {
    if (err instanceof UnconfirmedTransactionError) return afterUnconfirmedOnMainnet(net, from, to, account, plan, funds.usdc, err, kept)
    if (kept) stepHalfMove(account, kept, null, net.name)
    return { status: 'withdraw-failed', error: messageOf(err) }
  }
  return putWhatArrived(net, kept!, account, signerSecret, atMost(await arrivedFrom(from, out, account), net))
}

/** An amount that came out, held to the most one deposit may be: interest can carry a full move a little past it. */
function atMost(amount: bigint | null, net: VeilNetwork): bigint | null {
  const limits = depositLimits(net.name)
  return amount !== null && limits && amount > limits.most ? limits.most : amount
}

/**
 * afterUnconfirmedWithdrawal on mainnet, where a move may take only a part: it
 * went through once the position is smaller by most of what was asked.
 */
async function afterUnconfirmedOnMainnet(
  net: VeilNetwork,
  from: YieldPlace,
  to: YieldPlace,
  account: string,
  plan: WithdrawalPlan,
  before: bigint,
  err: UnconfirmedTransactionError,
  kept: HalfMove | null,
): Promise<MoveResult> {
  const now = await readHeld(from, account).catch(() => null)
  if (now === null || plan.value - now < plan.amount / 2n) return { status: 'withdraw-unconfirmed', error: err.message, sent: sentOf(err) }
  const left = plan.value - plan.amount
  if (left === 0n) recordWithdrawnAll(account, from.id, from.asset)
  else recordWithdrawn(account, from.id, from.asset, plan.amount)
  const out: Withdrawal = { hash: err.hash, asked: plan.amount, left, before }
  return stoppedAfterFirst(net, to, account, err, atMost(await arrivedFrom(from, out, account), net), kept)
}

/** A move whose first transaction went through without the network confirming it in time: keeps it, with its deposit still to make. */
function stoppedAfterFirst(
  net: VeilNetwork,
  to: YieldPlace,
  account: string,
  err: UnconfirmedTransactionError,
  amount: bigint | null,
  kept: HalfMove | null,
): MoveResult {
  const error = 'The network did not confirm the first transaction in time, so the second was not sent.'
  if (kept) stepHalfMove(account, kept, { ...kept, first: null, amount, error }, net.name)
  return { status: 'deposit-failed', withdrawHash: err.hash, error, unfinished: { to, amount }, sent: null }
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
  net: VeilNetwork,
  from: YieldPlace,
  to: YieldPlace,
  account: string,
  before: bigint | null,
  err: UnconfirmedTransactionError,
  kept: HalfMove | null,
): Promise<MoveResult> {
  const left = await readHeld(from, account).catch(() => null)
  if (left === null || left > 0n) return { status: 'withdraw-unconfirmed', error: err.message, sent: sentOf(err) }
  if (from.kind === 'pool') recordWithdrawnAll(account, from.id, from.asset)
  return stoppedAfterFirst(net, to, account, err, await amountArrived(from, err.hash, account, before), kept)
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
    result = await new SorobanRpc.Server(getNetwork().rpcUrl, rpcOptions(getNetwork().rpcUrl)).getTransaction(sent.hash)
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
 * could not be read. One passkey approval, one transaction. Only the move that
 * is kept, waiting for just that deposit, can be finished, so one finished in
 * another window is not put in twice. What a move took out may be a stroop
 * under the least a deposit may be, and still goes in; an amount the person
 * chose is held to both limits.
 */
export async function finishMove(unfinished: UnfinishedMove, amount: bigint | null = unfinished.amount): Promise<PutInResult> {
  if (amount === null) throw new Error('Enter how much to put in.')
  const net = getNetwork()
  const kept = halfMoveOf(getFeePayerKeypair().publicKey(), net.name)
  if (!kept || kept.first || kept.sent || kept.to.id !== unfinished.to.id || kept.amount !== unfinished.amount) {
    throw new Error('That move is no longer waiting to be finished. Nothing was sent. Read the page again to see where your money is.')
  }
  const limits = depositLimits(net.name)
  const cameOut = amount === unfinished.amount && limits !== null && amount < limits.least
  return put(unfinished.to, amount, cameOut ? null : limitRefusal(amount, net.name), kept)
}

// ── What a transaction costs, said before the button ───────────────────────

/**
 * The most the network would ask for one transaction now, in stroops, from its
 * simulation: `amount` put into `place`, or that much of what `account` has
 * there, or all of it, taken out. Signs and sends nothing. Throws when it
 * cannot be simulated.
 */
export async function readFee(action: 'put' | 'out', place: YieldPlace, account: string, amount: bigint | null): Promise<bigint> {
  const net = getNetwork()
  requireListed(place, net)
  if (action === 'put') return feeOf(await buildDepositXdr(place, account, amount ?? 0n), net)
  const plan = await planWithdrawal(place, account, amount)
  return feeOf(await poolSubmitXdr(place.id, account, plan.request), net)
}
