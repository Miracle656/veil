/**
 * Stellar testnet, as it answered on 18 December 2026 (chain-reads.json), for
 * the yield tests: Soroban RPC simulations, contract instance entries and
 * Horizon accounts. Each test can change an answer, or take it away.
 */
import { Address, rpc as SorobanRpc, scValToNative, xdr, type Operation, type Transaction } from '@stellar/stellar-sdk'

import chain from './chain-reads.json'

/** A contract call as the tests name it: its arguments are as scValToNative gives them back, in JSON. */
export interface Call {
  contract: string
  fn: string
  args: string
}

/** JSON with bigints as digits, as the recording keeps them. */
export const asJson = (value: unknown): string =>
  JSON.stringify(value, (_name, item: unknown) => (typeof item === 'bigint' ? item.toString() : item))

/** The call a simulated transaction makes. */
export function callOf(tx: Transaction): Call {
  const invoke = (tx.operations[0] as Operation.InvokeHostFunction).func.invokeContract()
  return {
    contract: Address.fromScAddress(invoke.contractAddress()).toString(),
    fn: invoke.functionName().toString(),
    args: asJson(invoke.args().map((arg) => scValToNative(arg))),
  }
}

/** What testnet answered to a call, or undefined when the recording does not have it. */
export function recordedAnswer({ contract, fn, args }: Call): xdr.ScVal | undefined {
  const found = chain.simulations.find((sim) => sim.contract === contract && sim.fn === fn && asJson(sim.args) === args)
  return found ? xdr.ScVal.fromXDR(found.retval, 'base64') : undefined
}

/** What testnet answered to a call, as scValToNative gives it. Throws when the recording does not have it. */
export function recordedNative(contract: string, fn: string, args: unknown[] = []): unknown {
  const answer = recordedAnswer({ contract, fn, args: asJson(args) })
  if (!answer) throw new Error(`The recording has no answer to ${fn} on ${contract}.`)
  return scValToNative(answer)
}

/**
 * What a test answers instead of the recording: an ScVal to return, 'fail'
 * for a simulation that fails, an Error for an RPC that cannot be reached, or
 * undefined to answer as testnet did.
 */
export type Change = xdr.ScVal | 'fail' | Error | undefined

/** Answers every simulation from the recording, or as `change` says. Gives back the calls asked, in order. */
export function answerSimulations(change: (call: Call) => Change = () => undefined): Call[] {
  const asked: Call[] = []
  jest.spyOn(SorobanRpc.Server.prototype, 'simulateTransaction').mockImplementation(async (tx) => {
    const call = callOf(tx as Transaction)
    asked.push(call)
    const changed = change(call)
    if (changed instanceof Error) throw changed
    if (changed === 'fail') return { error: `HostError: ${call.fn} failed` } as never
    const retval = changed ?? recordedAnswer(call)
    return (retval ? { transactionData: {}, result: { retval } } : { error: `Nothing answers ${call.fn}.` }) as never
  })
  return asked
}

/** A contract's instance entry as testnet answered it. Throws when the recording does not have it. */
export function recordedEntry(contract: string): xdr.LedgerEntryData {
  const found = chain.entries.find((item) => item.contract === contract)
  if (!found) throw new Error(`The recording has no instance entry for ${contract}.`)
  return xdr.LedgerEntryData.fromXDR(found.entry, 'base64')
}

/** An instance storage key by name, as lib/sorobanRead.ts names it: `Admin` and `[Admin]` are both "Admin". */
function keyName(item: xdr.ScMapEntry): string {
  const native: unknown = scValToNative(item.key())
  return Array.isArray(native) ? native.map(String).join(' ') : String(native)
}

/**
 * A recorded instance entry with one instance-storage value put in place of
 * another, or taken out when `val` is null. Throws when the recording has no
 * value by that name.
 */
export function withStorage(contract: string, name: string, val: xdr.ScVal | null): xdr.LedgerEntryData {
  const data = recordedEntry(contract)
  const instance = data.contractData().val().instance()
  const items = instance.storage() ?? []
  if (!items.some((item) => keyName(item) === name)) throw new Error(`The recording of ${contract} keeps no ${name}.`)
  instance.storage(
    items.flatMap((item) => (keyName(item) !== name ? [item] : val ? [new xdr.ScMapEntry({ key: item.key(), val })] : [])),
  )
  return data
}

/** A recorded instance entry, running other code: `wasmHash` is its 32-byte hash. */
export function withCode(contract: string, wasmHash: Buffer): xdr.LedgerEntryData {
  const data = recordedEntry(contract)
  data.contractData().val().instance().executable(xdr.ContractExecutable.contractExecutableWasm(wasmHash))
  return data
}

/**
 * Answers ledger reads of contract instances from the recording, or as
 * `change` says: an entry, null for none, or undefined to answer as testnet
 * did. Gives back the contracts asked about, in order.
 */
export function answerLedgerEntries(change: (contract: string) => xdr.LedgerEntryData | null | undefined = () => undefined): string[] {
  const asked: string[] = []
  jest.spyOn(SorobanRpc.Server.prototype, 'getLedgerEntries').mockImplementation(async (...keys: xdr.LedgerKey[]) => {
    const contract = Address.fromScAddress(keys[0].contractData().contract()).toString()
    asked.push(contract)
    const changed = change(contract)
    const found = changed === undefined ? chain.entries.find((item) => item.contract === contract) : null
    const val = changed ?? (found ? xdr.LedgerEntryData.fromXDR(found.entry, 'base64') : null)
    return { entries: val ? [{ key: keys[0], val }] : [], latestLedger: found?.ledger ?? 0 } as never
  })
  return asked
}

/** Horizon's /accounts/<id> answer for a recorded account, in Horizon's own shape; null when not recorded. */
export function horizonAccount(id: string): object | null {
  const account = chain.accounts.find((item) => item.account === id)
  if (!account) return null
  return {
    id,
    account_id: id,
    thresholds: { low_threshold: account.thresholds.low, med_threshold: account.thresholds.med, high_threshold: account.thresholds.high },
    signers: account.signers.map(({ signer, weight, type }) => ({ key: signer, weight, type })),
  }
}

/** Answers Horizon from the recording, or as `change` says; an account it does not have is a 404. Gives back the URLs asked. */
export function answerHorizon(change: (id: string) => object | null | undefined = () => undefined): string[] {
  const asked: string[] = []
  global.fetch = jest.fn(async (url: string) => {
    asked.push(url)
    const id = url.split('/accounts/')[1] ?? ''
    const changed = change(id)
    const body = changed === undefined ? horizonAccount(id) : changed
    return body ? { ok: true, status: 200, json: async () => body } : { ok: false, status: 404, json: async () => ({ status: 404 }) }
  }) as unknown as typeof fetch
  return asked
}
