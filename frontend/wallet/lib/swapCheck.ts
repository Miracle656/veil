/**
 * The last look at a swap through the router, just before it is signed (lib/sorobanTx.ts,
 * `check`). It has to be exactly the swap that was shown: from this account and back
 * to it, that coin and that amount paid, that coin received by its issuer, and never
 * less than was said. It has one of two shapes: a path payment of Stellar's own
 * exchange, with Soroswap's fee beside it, or a call of one of Soroswap's two
 * contracts. Nothing else is signed.
 */
import { Address, Asset, scValToNative, type Operation, type Transaction, type xdr } from '@stellar/stellar-sdk'

import { formatUnits, parseUnits } from './yield/units'

export interface ExpectedSwap {
  account: string
  paid: Asset
  pays: bigint
  got: Asset
  least: bigint
  networkPassphrase: string
}

/**
 * Soroswap's contracts on mainnet: the router of its own pools, and the one that splits
 * a swap over several exchanges, as api.soroswap.finance/api/mainnet/aggregator names
 * it. Read on chain on 25 December 2026: their two calls below are as their code has
 * them, and the least of the second is of what arrives, after every fee.
 */
const ROUTER = 'CAG5LRYQ5JVEUI5TEID72EYOVX44TTUJT5BQR2J6J77FH65PCCFAJDDH'
const AGGREGATOR = 'CARVQXFP4JF5ELLXUMQ6DALR346YVGBMQOHB4ENA7SSVXAYABXLBDDC4'

/** In stroops: 1 XLM. A swap offered 0.0034 to 0.0061 XLM on 25 December 2026. */
const MOST_FEE = 10_000_000n
/** The router works its least out on its own, and may round the last digit the other way. */
const HAIR = 1n

const NOT_AS_SHOWN = 'The swap that came back was not the one shown, so it was not signed and nothing was sent. Try again in a moment.'

/**
 * The most that Soroswap may keep, in hundredths of a percent of the sum. It keeps 0.1%:
 * its contract takes that itself, and beside a path payment it is a payment of its own.
 * The sum that is shown has it in it, and what comes back is shown without it.
 */
const MOST_KEPT_BPS = 50n

const contractOf = (call: xdr.InvokeContractArgs) => Address.fromScAddress(call.contractAddress()).toString()
const argsOf = (call: xdr.InvokeContractArgs) => call.args().map((arg): unknown => scValToNative(arg))

/** What Soroswap keeps of the sum, in a payment beside the swap. Null when what is beside it is anything else. */
function keptBeside(beside: Operation[], { paid, pays }: ExpectedSwap): bigint | null {
  if (beside.length === 0) return 0n
  const [op] = beside
  if (beside.length > 1 || op.type !== 'payment' || !op.asset.equals(paid)) return null
  const kept = parseUnits(op.amount)
  return kept !== null && kept * 10_000n <= pays * MOST_KEPT_BPS ? kept : null
}

function isPathPayment([op, ...beside]: Operation[], expected: ExpectedSwap): boolean {
  if (op.type !== 'pathPaymentStrictSend') return false
  const { account, paid, pays, got, least } = expected
  const [swapped, lowest, kept] = [parseUnits(op.sendAmount), parseUnits(op.destMin), keptBeside(beside, expected)]
  if (swapped === null || lowest === null || kept === null) return false
  // The two together are the sum that was shown, or the last digit less where both were rounded down.
  const all = swapped + kept
  return op.destination === account && op.sendAsset.equals(paid) && all <= pays && all + HAIR >= pays && op.destAsset.equals(got) && lowest + HAIR >= least
}

function isSwapCall(call: xdr.InvokeContractArgs, { account, paid, pays, got, least, networkPassphrase }: ExpectedSwap): boolean {
  const name = call.functionName().toString()
  const [from, into] = [paid.contractId(networkPassphrase), got.contractId(networkPassphrase)]
  const enough = (lowest: unknown) => typeof lowest === 'bigint' && lowest + HAIR >= least
  const args = argsOf(call)
  if (contractOf(call) === ROUTER && name === 'swap_exact_tokens_for_tokens') {
    const [amount, lowest, path, to] = args
    return args.length === 5 && amount === pays && enough(lowest) && Array.isArray(path) && path[0] === from && path[path.length - 1] === into && to === account
  }
  if (contractOf(call) === AGGREGATOR && name === 'swap_exact_in') {
    // It pays out to the one who swaps.
    const [user, tokenIn, amount, tokenOut, lowest] = args
    return args.length === 7 && user === account && tokenIn === from && amount === pays && tokenOut === into && enough(lowest)
  }
  return false
}

/** What the account allows below the call: only swaps, and moves of the coin that is paid. Gives how much of it, or null for anything else. */
function movesBelow(node: xdr.SorobanAuthorizedInvocation, { account, paid, networkPassphrase }: ExpectedSwap): bigint | null {
  let all = 0n
  for (const sub of node.subInvocations()) {
    if (sub.function().switch().name !== 'sorobanAuthorizedFunctionTypeContractFn') return null
    const call = sub.function().contractFn()
    const name = call.functionName().toString()
    if (name === 'transfer') {
      const [from, , amount] = argsOf(call)
      if (contractOf(call) !== paid.contractId(networkPassphrase) || from !== account || typeof amount !== 'bigint' || amount <= 0n || sub.subInvocations().length > 0) return null
      all += amount
    } else {
      const more = name.startsWith('swap') ? movesBelow(sub, { account, paid, networkPassphrase } as ExpectedSwap) : null
      if (more === null) return null
      all += more
    }
  }
  return all
}

function isAsShown(tx: Transaction, expected: ExpectedSwap): boolean {
  if (tx.source !== expected.account || tx.operations.length === 0) return false
  if (tx.operations.some(({ source }) => source !== undefined && source !== expected.account)) return false
  const [op] = tx.operations
  if (op.type !== 'invokeHostFunction') return isPathPayment(tx.operations, expected)
  if (tx.operations.length !== 1) return false
  const { func, auth = [] } = op as Operation.InvokeHostFunction
  if (func.switch().name !== 'hostFunctionTypeInvokeContract') return false
  const call = func.invokeContract()
  if (!isSwapCall(call, expected)) return false
  // One authorisation: the account's own, given by signing this transaction, for this very call.
  if (auth.length !== 1 || auth[0].credentials().switch().name !== 'sorobanCredentialsSourceAccount') return false
  const root = auth[0].rootInvocation()
  if (root.function().switch().name !== 'sorobanAuthorizedFunctionTypeContractFn') return false
  if (root.function().contractFn().toXDR('base64') !== call.toXDR('base64')) return false
  const moves = movesBelow(root, expected)
  return moves !== null && moves <= expected.pays
}

/** Throws, with nothing signed, when `tx` is not the swap that was shown, or offers a fee far above what one costs. */
export function checkSwap(tx: Transaction, expected: ExpectedSwap): void {
  let asShown = false
  try {
    asShown = isAsShown(tx, expected)
  } catch {
    // Not a shape that is known.
  }
  if (!asShown) throw new Error(NOT_AS_SHOWN)
  const fee = BigInt(tx.fee)
  if (fee > MOST_FEE) throw new Error(`The network fee asked for is ${formatUnits(fee)} XLM, far more than a swap costs. It was not signed and nothing was sent.`)
}

/** The least that is accepted for a swap that gives `gets`. The router's own figure when it has one, because that is what it builds: it rounds in its own way. */
export function leastOf(gets: bigint, slippageBps: number, theirs?: unknown): bigint {
  const mine = (gets * BigInt(10_000 - slippageBps)) / 10_000n
  const said = /^\d+$/.test(String(theirs)) ? BigInt(String(theirs)) : mine
  return said >= mine - 2n && said <= gets ? said : mine
}
