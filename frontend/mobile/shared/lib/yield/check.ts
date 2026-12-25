// Copied from frontend/wallet/lib/yield/check.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * The last look at a pool transaction on mainnet, after it is simulated and
 * assembled and just before it is signed (lib/sorobanTx.ts, `check`). It must
 * be exactly the call that was shown: one `submit` on that pool, for that
 * asset and amount, to and from the person's own spending account, asking for
 * that account's authorisation and nobody else's, and covering no transfer
 * but the deposit itself.
 */
import { Address, scValToNative, type Operation, type Transaction, type xdr } from '@stellar/stellar-sdk'

import { formatUnits } from './units'

export interface ExpectedPoolCall {
  action: 'put-in' | 'take-out'
  pool: string
  asset: string
  /** The person's spending account: the source, the owner of the position, and who is paid. */
  account: string
  /** The amount in the pool request, in the asset's smallest units. */
  amount: bigint
}

/** Blend's request types: Supply 0, Withdraw 1 (pool/src/pool/actions.rs). */
const REQUEST_TYPE = { 'put-in': 0, 'take-out': 1 } as const

/**
 * The most a transaction may offer the network, in stroops. On 22 December
 * 2026 both kinds offered about 0.066 XLM. A withdrawal is given more room, so
 * that dearer days do not keep money in a pool.
 */
const MOST_FEE = { 'put-in': 10_000_000n, 'take-out': 50_000_000n } as const

const NOT_AS_SHOWN = 'The transaction was not the one shown, so it was not signed and nothing was sent.'

const contractOf = (call: xdr.InvokeContractArgs) => Address.fromScAddress(call.contractAddress()).toString()
/** A call as plain text, so two can be compared whole. */
const textOf = (call: xdr.InvokeContractArgs) => call.toXDR('base64')

function isPoolRequest(call: xdr.InvokeContractArgs, expected: ExpectedPoolCall): boolean {
  if (contractOf(call) !== expected.pool || call.functionName().toString() !== 'submit') return false
  const [from, spender, to, requests, ...more] = call.args().map((arg): unknown => scValToNative(arg))
  if (more.length > 0 || [from, spender, to].some((person) => person !== expected.account)) return false
  if (!Array.isArray(requests) || requests.length !== 1) return false
  const { address, amount, request_type: type, ...rest } = requests[0] as Record<string, unknown>
  return (
    address === expected.asset &&
    amount === expected.amount &&
    type === REQUEST_TYPE[expected.action] &&
    Object.keys(rest).length === 0
  )
}

function isTheDeposit(sub: xdr.SorobanAuthorizedInvocation, expected: ExpectedPoolCall): boolean {
  if (sub.function().switch().name !== 'sorobanAuthorizedFunctionTypeContractFn' || sub.subInvocations().length > 0) return false
  const call = sub.function().contractFn()
  const [from, to, amount, ...more] = call.args().map((arg): unknown => scValToNative(arg))
  return (
    contractOf(call) === expected.asset &&
    call.functionName().toString() === 'transfer' &&
    from === expected.account &&
    to === expected.pool &&
    amount === expected.amount &&
    more.length === 0
  )
}

function isAsShown(tx: Transaction, expected: ExpectedPoolCall): boolean {
  if (tx.source !== expected.account || tx.operations.length !== 1) return false
  const [op] = tx.operations
  if (op.type !== 'invokeHostFunction' || (op.source !== undefined && op.source !== expected.account)) return false
  const { func, auth = [] } = op as Operation.InvokeHostFunction
  if (func.switch().name !== 'hostFunctionTypeInvokeContract') return false
  const call = func.invokeContract()
  if (!isPoolRequest(call, expected)) return false

  // One authorisation: the source account's own, given by signing this transaction, for this very call.
  if (auth.length !== 1 || auth[0].credentials().switch().name !== 'sorobanCredentialsSourceAccount') return false
  const root = auth[0].rootInvocation()
  if (root.function().switch().name !== 'sorobanAuthorizedFunctionTypeContractFn') return false
  if (textOf(root.function().contractFn()) !== textOf(call)) return false
  const subs = root.subInvocations()
  return expected.action === 'put-in' ? subs.length === 1 && isTheDeposit(subs[0], expected) : subs.length === 0
}

/** Throws, with nothing signed, when `tx` is not the pool call that was shown, or offers a fee far above what one costs. */
export function checkPoolTransaction(tx: Transaction, expected: ExpectedPoolCall): void {
  let asShown = false
  try {
    asShown = isAsShown(tx, expected)
  } catch {
    // Not a shape Veil builds.
  }
  if (!asShown) throw new Error(NOT_AS_SHOWN)
  const fee = BigInt(tx.fee)
  if (fee > MOST_FEE[expected.action]) {
    throw new Error(`The network fee asked for is ${formatUnits(fee)} XLM, far more than this costs. It was not signed and nothing was sent.`)
  }
}
