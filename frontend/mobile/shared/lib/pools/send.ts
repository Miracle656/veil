// Copied from frontend/wallet/lib/pools/send.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * Puts money into one of Stellar's own liquidity pools from the spending
 * account, and takes it out (`/pools`). One passkey approval, one transaction.
 *
 * Everything lib/pools/checks.ts asks is asked again here, on figures read
 * now, before the passkey. The pool must still be at the price the person was
 * shown, so what they approve is what they saw.
 */
import { Horizon, type TransactionBuilder } from '@stellar/stellar-sdk'

import { inclusionFee } from '../fees'
import { EMPTY_WALLET_MESSAGE, isHorizonNotFound } from '../horizonError'
import { getNetwork, type VeilNetwork } from '../network'
import { requirePasskey } from '../passkeyAuth'
import { getFeePayerKeypair } from '../passkeySigner'
import { applyTxDeadline } from '../txValidity'
import { UnconfirmedTransactionError } from '../txUnconfirmed'
import type { HorizonAccount } from '../yield/spending'
import { loadAccountInTime, poolAccountOf, readPoolAccount, type PoolAccount } from './account'
import { priceMoved, takeOutOutcome, type Pair } from './amounts'
import { buildPutIn, buildTakeOut } from './build'
import { closedToDeposits, putInProblem, STILL_LOCKED, takeOutProblem, xlmForTakeOut } from './checks'
import { pairName, poolsIn, readPools, type Pool, type Prices } from './list'
import { refusal } from './refused'
import { forgetSentPoolTx, keepSentPoolTx, sentPoolTx, type SentPoolTx } from './unconfirmed'

const WAITING = 'Your last transaction is not confirmed yet. Wait for its answer before you send another.'
const UNREAD = 'Your spending account could not be read just now, so nothing was sent. Try again in a moment.'
const MOVED = 'The pool’s price moved while you were looking, so nothing was sent. Look at the new amounts and try again.'

/** The account and the pool as they are now. */
async function lookAgain(shown: Pool, address: string, net: VeilNetwork): Promise<{ account: PoolAccount; pool: Pool; prices: Prices }> {
  const [account, read] = await Promise.all([
    readPoolAccount(address, net).catch(() => {
      throw new Error(UNREAD)
    }),
    readPools([shown.id], net).catch(() => null),
  ])
  const pool = read && poolsIn(read.answers, net.name)[0]
  if (!pool) throw new Error('The pool could not be read just now, so nothing was sent. Try again in a moment.')
  if (priceMoved(shown, pool)) throw new Error(MOVED)
  return { account, pool, prices: read.prices }
}

function stop(problem: string | null): void {
  if (problem) throw new Error(problem)
}

/** Signs what `build` makes and sends it. Throws an UnconfirmedTransactionError when the network may have taken it. */
async function signAndSend(net: VeilNetwork, about: Pick<SentPoolTx, 'what' | 'pool'>, build: (source: Horizon.AccountResponse) => TransactionBuilder): Promise<string> {
  const payer = getFeePayerKeypair()
  const address = payer.publicKey()
  const horizon = new Horizon.Server(net.horizonUrl)
  // Read after the approval: another transaction may have gone since.
  const source = await loadAccountInTime(horizon, address).catch((err: unknown) => {
    throw new Error(isHorizonNotFound(err) ? EMPTY_WALLET_MESSAGE : UNREAD)
  })
  const ready = build(source)
  await applyTxDeadline(ready, horizon)
  // Asked last, with nothing to wait for between this and keeping ours: another window may have sent one.
  if (sentPoolTx(address, net.name)) throw new Error(WAITING)
  const tx = ready.build()
  tx.sign(payer)
  const hash = tx.hash().toString('hex')
  const validUntil = Number(tx.timeBounds?.maxTime)
  // Kept first, so a page closed while it is on its way still knows of it.
  keepSentPoolTx(address, { ...about, hash, validUntil }, net.name)
  try {
    await horizon.submitTransaction(tx)
  } catch (err) {
    const refused = refusal(err)
    if (refused === null) throw new UnconfirmedTransactionError('The network did not answer for this transaction.', hash, validUntil)
    forgetSentPoolTx(address, hash, net.name)
    throw new Error(refused)
  }
  forgetSentPoolTx(address, hash, net.name)
  return hash
}

/** Puts at most `most` into the pool as it was `shown`, and gives the transaction's hash. */
export async function putIntoPool(shown: Pool, most: Pair): Promise<string> {
  const net = getNetwork()
  const address = getFeePayerKeypair().publicKey()
  if (sentPoolTx(address, net.name)) throw new Error(WAITING)
  const { account, pool, prices } = await lookAgain(shown, address, net)
  stop(closedToDeposits(pool, prices, net.name))
  stop(putInProblem(pool, most, account, BigInt(inclusionFee())))
  await requirePasskey()
  return signAndSend(net, { what: 'put-in', pool: pairName(shown) }, (source) =>
    buildPutIn(
      { source, networkPassphrase: net.networkPassphrase, bid: inclusionFee() },
      shown,
      most,
      poolAccountOf(source as unknown as HorizonAccount),
    ),
  )
}

/**
 * Takes `shares` out of the pool as it was `shown`, or all there are, and gives the transaction's hash. `stillLocked` is a
 * sentence for the end, when everything was taken out and the network keeps its lock for the pool all the same. Otherwise null.
 */
export async function takeOutOfPool(shown: Pool, shares: bigint | 'all'): Promise<{ hash: string; stillLocked: string | null }> {
  const net = getNetwork()
  const address = getFeePayerKeypair().publicKey()
  if (sentPoolTx(address, net.name)) throw new Error(WAITING)
  const { account, pool } = await lookAgain(shown, address, net)
  const taking = shares === 'all' ? (account.shares[pool.id] ?? 0n) : shares
  const bid = BigInt(inclusionFee())
  stop(takeOutProblem(taking, takeOutOutcome(pool, taking), account, pool.id, bid))
  await requirePasskey()
  let closes = false
  const hash = await signAndSend(net, { what: 'take-out', pool: pairName(shown) }, (source) => {
    closes = xlmForTakeOut(taking, poolAccountOf(source as unknown as HorizonAccount), pool.id, bid).closes
    return buildTakeOut({ source, networkPassphrase: net.networkPassphrase, bid: inclusionFee() }, shown, taking, closes)
  })
  return { hash, stillLocked: closes || taking !== account.shares[pool.id] ? null : STILL_LOCKED }
}
