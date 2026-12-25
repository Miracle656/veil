// Copied from frontend/wallet/lib/sorobanRead.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * Reading a value out of a Soroban contract without spending anything.
 *
 * Simulation runs the contract and returns what it would have returned, so a
 * getter costs one RPC round trip and no transaction. Both the names registry
 * and the Masquerade collection are read this way, and they were about to grow
 * a copy each — two copies of a function whose entire job is deciding what
 * counts as "could not read" is two different answers to that question.
 */

import {
  Account,
  Contract,
  Keypair,
  TransactionBuilder,
  nativeToScVal,
  rpc as SorobanRpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk'

import { inclusionFee } from './fees'

/**
 * A simulation-only source account. Never signs, never needs to exist.
 *
 * Simulation does not check the source, so a random key is fine and avoids
 * making every read depend on some particular account being funded.
 */
export function probeAccount(): Account {
  return new Account(Keypair.random().publicKey(), '0')
}

/**
 * Simulate `method(...args)` on `contractId` and return the native value.
 *
 * **Null means "could not read", never "the answer is nothing."** A transport
 * failure, a missing contract and a contract that panicked all land here, and
 * callers must not collapse that into a confident answer: showing *no USDC*
 * because an RPC call failed sends someone to top up an account that is
 * already funded, and showing *available* for a name that is taken costs
 * somebody money.
 */
export async function simulateRead(
  rpc: SorobanRpc.Server,
  contractId: string,
  method: string,
  args: ReturnType<typeof nativeToScVal>[],
  networkPassphrase: string,
): Promise<unknown | null> {
  try {
    const tx = new TransactionBuilder(probeAccount(), {
      fee: inclusionFee(),
      networkPassphrase,
    })
      .addOperation(new Contract(contractId).call(method, ...args))
      .setTimeout(30)
      .build()

    const sim = await rpc.simulateTransaction(tx)
    if (SorobanRpc.Api.isSimulationError(sim)) return null
    const result = (sim as SorobanRpc.Api.SimulateTransactionSuccessResponse).result
    if (!result?.retval) return null
    return scValToNative(result.retval)
  } catch {
    return null
  }
}

/**
 * A contract as its instance ledger entry has it: the code it runs and what it
 * keeps in instance storage. Some facts are only there, such as whether a
 * DeFindex vault can have its code replaced, or which backstop a Blend pool has.
 */
export interface ContractInstance {
  /** The SHA-256 of the code the contract runs, in hex; null for a contract built into the network, such as a Stellar Asset Contract. */
  wasmHash: string | null
  /**
   * Instance storage, as native values (scValToNative), by key: a symbol key
   * by its name ("Admin"), a list key by its parts joined with a space
   * ("Manager" for `[Manager]`, "AssetStrategySet 0").
   */
  storage: Record<string, unknown>
}

/** An instance storage key as a name: `Admin` → "Admin", `[Manager]` → "Manager", `[AssetStrategySet, 0]` → "AssetStrategySet 0". */
export function storageKeyName(key: xdr.ScVal): string {
  const native: unknown = scValToNative(key)
  return Array.isArray(native) ? native.map(String).join(' ') : String(native)
}

/** Bytes as lowercase hex, such as a `BytesN<32>` hash scValToNative gave; null for anything that is not bytes. */
export function bytesToHex(value: unknown): string | null {
  // isView, not instanceof: a Buffer made in another realm is still bytes.
  if (!ArrayBuffer.isView(value)) return null
  const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** A contract-instance ledger entry, as code and storage. Throws when the entry is not a contract instance. */
export function parseContractInstance(entry: xdr.LedgerEntryData): ContractInstance {
  const instance = entry.contractData().val().instance()
  const executable = instance.executable()
  const wasmHash = executable.switch().name === 'contractExecutableWasm' ? bytesToHex(executable.wasmHash()) : null
  const storage: Record<string, unknown> = {}
  for (const item of instance.storage() ?? []) storage[storageKeyName(item.key())] = scValToNative(item.val())
  return { wasmHash, storage }
}

/**
 * Read a contract's instance entry from the ledger: no transaction, no fee.
 *
 * Null means "could not read", as with simulateRead: the RPC failed, or no
 * contract has this id on the network.
 */
export async function readContractInstance(rpc: SorobanRpc.Server, contractId: string): Promise<ContractInstance | null> {
  try {
    const { entries } = await rpc.getLedgerEntries(new Contract(contractId).getFootprint())
    const entry = entries[0]?.val
    return entry ? parseContractInstance(entry) : null
  } catch {
    return null
  }
}
