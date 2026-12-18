/**
 * Blend's test USDC for the yield screen (`/yield`), bought with test XLM
 * through Soroswap's testnet router. Testnet only.
 *
 * It is not the testnet USDC the rest of the wallet uses, which is Circle's
 * (lib/payPerUse.ts gets that one). Blend's testnet pools and DeFindex's
 * testnet vault hold only Blend's own, issued by BLEND_TEST_USDC.issuer, and
 * Soroswap's router has a pair for it with test XLM.
 *
 * One passkey approval, then at most two transactions from the spending
 * account, whose key signs and pays:
 *   1. a classic changeTrust, only when the account cannot hold it yet;
 *   2. the router's swap_exact_tokens_for_tokens: exactly the XLM given, for
 *      at least the router's quote less 1%, and never less than the least the
 *      screen showed, if it lands within 90 seconds (TX_VALID_SECONDS).
 *
 * The router's rate moves a lot on testnet: 100 XLM bought 21.97 on
 * 18 December 2026, 6% less than a day before. So the quote is asked again
 * right before every swap, after the approval, and never kept. When it has
 * fallen below the least the screen showed, nothing is swapped.
 */
import {
  Address,
  Contract,
  Horizon,
  TransactionBuilder,
  nativeToScVal,
  rpc as SorobanRpc,
  scValToNative,
  xdr,
  type Account,
} from '@stellar/stellar-sdk'

import { inclusionFee } from '../fees'
import { horizonErrorMessage, loadPayingAccount } from '../horizonError'
import { getNetwork } from '../network'
import { requirePasskey } from '../passkeyAuth'
import { getFeePayerKeypair } from '../passkeySigner'
import { TRUSTLINE_RESERVE_COST_XLM, spendableNativeXlm, type HorizonAccountLike } from '../reserves'
import { simulateRead } from '../sorobanRead'
import { signAndSubmitSorobanXdr } from '../sorobanTx'
import { buildChangeTrustTx, hasTrustline, type HorizonBalanceLike } from '../trustlines'
import { UnconfirmedTransactionError } from '../txUnconfirmed'
import { TX_VALID_SECONDS } from '../txValidity'
import { BLEND_TEST_USDC, SOROSWAP_ROUTER_TESTNET, TESTNET_XLM_CONTRACT } from './testnet'

/** How far below a fresh quote a swap or a vault withdrawal may pay out, in basis points: 1%. */
export const SLIPPAGE_BPS = 100n

/**
 * Seconds the router still accepts a swap after it is built: as long as the
 * transaction itself is valid (TX_VALID_SECONDS), since a later deadline
 * would never be reached.
 */
export const SWAP_DEADLINE_SECONDS = TX_VALID_SECONDS

/** Test XLM swapped unless the screen asks for another amount: 100 XLM, which bought 21.97 on 18 December 2026. */
export const DEFAULT_XLM_IN = 1_000_000_000n

/**
 * XLM kept free for fees, on top of what the swap spends and the reserve a
 * trustline locks. A swap's fee was about 0.002 XLM on testnet on
 * 18 December 2026, so this is plenty.
 */
const FEE_HEADROOM_XLM = 1

/** The swap's route: test XLM straight to Blend's test USDC, through Soroswap's pair for the two. */
export const TEST_USDC_PATH: readonly string[] = [TESTNET_XLM_CONTRACT, BLEND_TEST_USDC.contract]

/** XLM and Blend's test USDC both have 7 decimals. */
const UNIT = 10n ** BigInt(BLEND_TEST_USDC.decimals)

const i128 = (value: bigint): xdr.ScVal => nativeToScVal(value, { type: 'i128' })
const pathScVal = (): xdr.ScVal => xdr.ScVal.scvVec(TEST_USDC_PATH.map((id) => new Address(id).toScVal()))

/** The least to accept when `quoted` was just quoted: `quoted` less `bps` basis points, rounded down. */
export function minimumOut(quoted: bigint, bps: bigint = SLIPPAGE_BPS): bigint {
  if (quoted <= 0n) return 0n
  return (quoted * (10_000n - bps)) / 10_000n
}

/** The router's deadline for a swap built at `nowMs`: Unix seconds, `seconds` later. */
export function swapDeadline(nowMs: number, seconds: number = SWAP_DEADLINE_SECONDS): bigint {
  return BigInt(Math.floor(nowMs / 1000) + seconds)
}

/** "21.9686332" for 219686332n: 7 decimals, without trailing zeros. */
export function formatUnits(units: bigint): string {
  const negative = units < 0n
  const abs = negative ? -units : units
  const fraction = (abs % UNIT).toString().padStart(BLEND_TEST_USDC.decimals, '0').replace(/0+$/, '')
  return `${negative ? '-' : ''}${abs / UNIT}${fraction ? `.${fraction}` : ''}`
}

/** An amount typed by a person ("100", "2.5") in smallest units; null when it is not an amount above zero. */
export function parseUnits(input: string): bigint | null {
  const match = /^(\d{1,12})(?:\.(\d{0,7}))?$/.exec(input.trim())
  if (!match) return null
  const units = BigInt(match[1]) * UNIT + BigInt((match[2] ?? '').padEnd(BLEND_TEST_USDC.decimals, '0'))
  return units > 0n ? units : null
}

/** The last amount of a router answer (`[amount in, ..., amount out]`), or null when it is not one. */
export function amountOut(answer: unknown): bigint | null {
  if (!Array.isArray(answer) || answer.length < 2) return null
  const last: unknown = answer[answer.length - 1]
  return typeof last === 'bigint' ? last : null
}

/**
 * What `xlmIn` stroops of test XLM buy now, in Blend's test USDC's smallest
 * units: the router's router_get_amounts_out along TEST_USDC_PATH. Null when
 * the router could not say, and off testnet, where the pair does not exist.
 */
export async function quoteTestUsdc(xlmIn: bigint): Promise<bigint | null> {
  const net = getNetwork()
  if (net.name !== 'testnet' || xlmIn <= 0n) return null
  const answer = await simulateRead(
    new SorobanRpc.Server(net.rpcUrl),
    SOROSWAP_ROUTER_TESTNET,
    'router_get_amounts_out',
    [i128(xlmIn), pathScVal()],
    net.networkPassphrase,
  )
  return amountOut(answer)
}

/**
 * The router call that swaps exactly `xlmIn` of `to`'s test XLM for at least
 * `minOut` of Blend's test USDC, paid to `to`, if it lands by `deadline`
 * (Unix seconds): swap_exact_tokens_for_tokens(amount_in, amount_out_min,
 * path, to, deadline).
 */
export function swapCall(params: { xlmIn: bigint; minOut: bigint; to: string; deadline: bigint }): xdr.Operation {
  return new Contract(SOROSWAP_ROUTER_TESTNET).call(
    'swap_exact_tokens_for_tokens',
    i128(params.xlmIn),
    i128(params.minOut),
    pathScVal(),
    new Address(params.to).toScVal(),
    nativeToScVal(params.deadline, { type: 'u64' }),
  )
}

/**
 * The swap as an unsigned transaction from `source`, which pays the XLM and
 * receives the USDC. lib/sorobanTx.ts simulates, signs and sends it.
 */
export function buildSwapXdr(source: Account, params: { xlmIn: bigint; minOut: bigint; deadline: bigint }): string {
  return new TransactionBuilder(source, { fee: inclusionFee(), networkPassphrase: getNetwork().networkPassphrase })
    .addOperation(swapCall({ ...params, to: source.accountId() }))
    .setTimeout(TX_VALID_SECONDS)
    .build()
    .toXDR()
}

/** True when Horizon's balance lines include a trustline to Blend's test USDC. */
export function canHoldTestUsdc(balances: HorizonBalanceLike[]): boolean {
  return hasTrustline(balances, BLEND_TEST_USDC.code, BLEND_TEST_USDC.issuer)
}

/**
 * What `account` holds of a token, in its smallest units, read from the
 * token's contract. Null when it cannot be read, which includes a classic
 * asset the account has no trustline for.
 */
export async function tokenBalance(token: string, account: string): Promise<bigint | null> {
  const net = getNetwork()
  const value = await simulateRead(
    new SorobanRpc.Server(net.rpcUrl),
    token,
    'balance',
    [new Address(account).toScVal()],
    net.networkPassphrase,
  )
  return typeof value === 'bigint' ? value : null
}

/**
 * A sentence for a swap that did not go through. The router refuses with
 * Error(Contract, #507), InsufficientOutputAmount, when the swap would pay
 * less than its minimum: the rate moved after the quote. Anything else keeps
 * the message lib/sorobanTx.ts gave it.
 */
export function swapErrorMessage(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err)
  if (message.includes('Error(Contract, #507)')) {
    return 'The rate moved before the swap went through, and it would have paid less than its minimum. Nothing was swapped. Try again.'
  }
  return message
}

/** What a confirmed transaction returned, as a plain value; null when it cannot be read. */
export async function returnedBy(hash: string): Promise<unknown> {
  try {
    const result = await new SorobanRpc.Server(getNetwork().rpcUrl).getTransaction(hash)
    if (result.status !== SorobanRpc.Api.GetTransactionStatus.SUCCESS || !result.returnValue) return null
    return scValToNative(result.returnValue)
  } catch {
    return null
  }
}

/** What getting test USDC did. Amounts are in Blend's test USDC's smallest units. */
export interface TestUsdcBought {
  /** The changeTrust that let the spending account hold it, or null when it already could. */
  trustlineHash: string | null
  swapHash: string
  /** The router's quote, asked just before the swap. */
  quoted: bigint
  /** The least the swap was allowed to pay: the quote less 1%, or the least the screen showed when that is more. */
  minimum: bigint
  /** What the swap paid, from its return value; null when that could not be read. */
  received: bigint | null
}

/**
 * Buys Blend's test USDC with `xlmIn` stroops of the spending account's test
 * XLM. Checks there is enough XLM before asking for the passkey; then one
 * approval covers the trustline, when one is needed, and the swap. Throws
 * with a sentence a person can act on. A cancelled passkey throws as
 * lib/passkeyAuth.ts does, before anything is sent. A swap the network did
 * not confirm throws as lib/sorobanTx.ts does (lib/txUnconfirmed.ts).
 *
 * `atLeast` is the least the screen showed the person, in the asset's
 * smallest units: the swap never pays less, and when the fresh quote is
 * already below it, nothing is swapped.
 */
export async function getBlendTestUsdc(xlmIn: bigint = DEFAULT_XLM_IN, atLeast: bigint | null = null): Promise<TestUsdcBought> {
  const net = getNetwork()
  if (net.name !== 'testnet') throw new Error('USDC (Blend test) exists on testnet only.')
  if (xlmIn <= 0n) throw new Error('Enter how much test XLM to swap.')

  const payer = getFeePayerKeypair()
  const horizon = new Horizon.Server(net.horizonUrl)
  const account = await loadPayingAccount(() => horizon.loadAccount(payer.publicKey()))
  const canHold = canHoldTestUsdc(account.balances as unknown as HorizonBalanceLike[])

  const free = Number(spendableNativeXlm(account as unknown as HorizonAccountLike))
  const swapped = Number(xlmIn) / Number(UNIT)
  const needed = swapped + (canHold ? 0 : TRUSTLINE_RESERVE_COST_XLM) + FEE_HEADROOM_XLM
  if (!(free >= needed)) {
    const xlm = (value: number) => String(Number(value.toFixed(7)))
    throw new Error(
      `Your spending account has ${xlm(free)} test XLM free, and this needs ${xlm(needed)}: ` +
        `${xlm(swapped)} to swap, ` +
        (canHold ? '' : `${TRUSTLINE_RESERVE_COST_XLM} locked so it can hold ${BLEND_TEST_USDC.label}, `) +
        `and ${FEE_HEADROOM_XLM} kept for fees. Swap less, or add test XLM first.`,
    )
  }

  await requirePasskey()

  let trustlineHash: string | null = null
  if (!canHold) {
    const trust = buildChangeTrustTx({
      account,
      networkPassphrase: net.networkPassphrase,
      code: BLEND_TEST_USDC.code,
      issuer: BLEND_TEST_USDC.issuer,
    })
    trust.sign(payer)
    try {
      trustlineHash = (await horizon.submitTransaction(trust)).hash
    } catch (err) {
      throw new Error(
        horizonErrorMessage(err) ??
          `Could not let your spending account hold ${BLEND_TEST_USDC.label} just now. Nothing was swapped. Try again in a moment.`,
      )
    }
  }

  // Asked now, after the approval, so the minimum comes from this moment's rate.
  const quoted = await quoteTestUsdc(xlmIn)
  if (quoted === null || quoted <= 0n) {
    throw new Error(`Soroswap did not quote test XLM to ${BLEND_TEST_USDC.label} just now. Nothing was swapped. Try again in a moment.`)
  }
  if (atLeast !== null && quoted < atLeast) {
    throw new Error(
      `Soroswap quotes ${formatUnits(quoted)} ${BLEND_TEST_USDC.label} for it now, less than the ${formatUnits(atLeast)} ` +
        'shown as the least. Nothing was swapped. Look at the new quote and try again.',
    )
  }
  const minimum = atLeast !== null && atLeast > minimumOut(quoted) ? atLeast : minimumOut(quoted)
  // `account` is the same object the trustline was built from, so its
  // sequence number has moved past that transaction.
  let swapHash: string
  try {
    swapHash = await signAndSubmitSorobanXdr({
      xdr: buildSwapXdr(account, { xlmIn, minOut: minimum, deadline: swapDeadline(Date.now()) }),
      signerSecret: payer.secret(),
      rpcUrl: net.rpcUrl,
      networkPassphrase: net.networkPassphrase,
    })
  } catch (err) {
    // It may still go through: the screen says so, and links it.
    if (err instanceof UnconfirmedTransactionError) throw err
    throw new Error(swapErrorMessage(err))
  }
  return { trustlineHash, swapHash, quoted, minimum, received: amountOut(await returnedBy(swapHash)) }
}
