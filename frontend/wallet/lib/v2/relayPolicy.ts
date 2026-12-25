/**
 * What Veil's fee payer pays for (docs/V2_FEE_RELAY.md).
 *
 * A v2 wallet authorises with signed authorization entries, so the account
 * that submits a transaction and pays its fee can be anybody's. The relay
 * route (app/api/v2/relay) makes it Veil's, so a new user needs no XLM.
 *
 * A fee payer that paid for anything would be a free relay for the whole
 * network, and one that authorised anything would be an account anyone could
 * spend. So before anything is simulated, the route asks this module:
 *
 *   - Is it one contract call? Uploads and contract creation are refused.
 *   - Is every authorization an address's own signature? An entry that borrows
 *     the transaction's source would have the fee payer authorise it.
 *   - Is the call one Veil pays for: creating a wallet with the v2 factory, a
 *     call to the wallet itself, a change to one of its recipient lists, or
 *     sending XLM, USDC or EURC from it?
 *
 * Whether an address really is a Veil v2 wallet needs the ledger. This module
 * names the addresses to check, and the route reads them.
 */

import { Address, Asset, xdr } from '@stellar/stellar-sdk'

import { USDC_TESTNET_ISSUER } from '@/lib/assets'

/** Circle's testnet EURC issuer. */
const EURC_TESTNET_ISSUER = 'GB3Q6QDZYTHWT7E5PVS3W7FUT5GVAFC5KSZFFLPU25GO7VTC3NM2ZTVO'

/** At most this many authorizations in one call Veil pays for. */
export const MAX_AUTH_ENTRIES = 4

export type RelayScope = {
  /** The v2 factory: calling its `deploy` creates a wallet. */
  factory: string
  /** Token contracts a wallet may send from through the relay. */
  tokens: readonly string[]
  /**
   * The recipient allowlist policy (docs/adr/0009-recipient-allowlist.md). A
   * wallet changes an allowance's list by calling it, not itself.
   */
  recipientList?: string
}

/** The list changes Veil pays for. Each is `(recipient, context_rule_id, smart_account)`. */
const LIST_CHANGES = ['add_recipient', 'remove_recipient']

/**
 * What Veil pays a wallet to do to itself: change its settings. Not `execute`,
 * which calls any contract there is, nor `upgrade`, which loads any code.
 */
const SETTINGS = [
  'add_context_rule',
  'update_context_rule_name',
  'update_context_rule_valid_until',
  'remove_context_rule',
  'add_signer',
  'batch_add_signer',
  'remove_signer',
  'add_policy',
  'remove_policy',
]

export type RelayKind = 'create-wallet' | 'wallet-call' | 'send'

export type RelayPlan =
  | { ok: true; kind: RelayKind; contract: string; fn: string; wallets: string[] }
  | { ok: false; reason: string }

/** XLM, USDC and EURC on testnet, as their Stellar Asset Contracts. */
export function testnetTokens(networkPassphrase: string): string[] {
  return [
    Asset.native().contractId(networkPassphrase),
    new Asset('USDC', USDC_TESTNET_ISSUER).contractId(networkPassphrase),
    new Asset('EURC', EURC_TESTNET_ISSUER).contractId(networkPassphrase),
  ]
}

const refuse = (reason: string): RelayPlan => ({ ok: false, reason })

export const NOT_COVERED =
  'Veil pays fees only for Veil v2 wallets: creating one, changing its settings or recipient lists, or sending XLM, USDC or EURC from it.'

function addressOf(value: xdr.ScVal | undefined): string | null {
  if (!value || value.switch().value !== xdr.ScValType.scvAddress().value) return null
  try {
    return Address.fromScAddress(value.address()).toString()
  } catch {
    return null
  }
}

/** Decide, from the call alone, whether Veil may pay for it. */
export function planRelay(
  func: xdr.HostFunction,
  auth: readonly xdr.SorobanAuthorizationEntry[],
  scope: RelayScope,
): RelayPlan {
  if (func.switch().value !== xdr.HostFunctionType.hostFunctionTypeInvokeContract().value) {
    return refuse('Veil pays only for calls to contracts, not for uploading or creating them.')
  }
  if (auth.length > MAX_AUTH_ENTRIES) return refuse(`A call Veil pays for has at most ${MAX_AUTH_ENTRIES} signatures.`)

  const signers: string[] = []
  for (const entry of auth) {
    const credentials = entry.credentials()
    if (credentials.switch().value !== xdr.SorobanCredentialsType.sorobanCredentialsAddress().value) {
      return refuse("Every signature must be the wallet's own. Veil's fee payer pays the fee and signs nothing else.")
    }
    const signer = Address.fromScAddress(credentials.address().address()).toString()
    if (!signer.startsWith('C')) return refuse('Only Veil v2 wallets may sign a call Veil pays for.')
    if (!signers.includes(signer)) signers.push(signer)
  }

  const invoke = func.invokeContract()
  const contract = Address.fromScAddress(invoke.contractAddress()).toString()
  const fn = invoke.functionName().toString()

  if (contract === scope.factory && fn === 'deploy') {
    return { ok: true, kind: 'create-wallet', contract, fn, wallets: signers }
  }
  if (scope.tokens.includes(contract)) {
    if (fn !== 'transfer') return refuse(NOT_COVERED)
    const from = addressOf(invoke.args()[0])
    if (!from || !signers.includes(from)) {
      return refuse('A payment Veil pays the fee for must be signed by the wallet it comes from.')
    }
    return { ok: true, kind: 'send', contract, fn, wallets: signers }
  }
  if (scope.recipientList && contract === scope.recipientList) {
    if (!LIST_CHANGES.includes(fn)) return refuse(NOT_COVERED)
    const account = addressOf(invoke.args()[2])
    if (!account || !signers.includes(account)) {
      return refuse("A change to a wallet's recipient list must be signed by that wallet.")
    }
    return { ok: true, kind: 'wallet-call', contract, fn, wallets: signers }
  }
  if (signers.includes(contract) && SETTINGS.includes(fn)) return { ok: true, kind: 'wallet-call', contract, fn, wallets: signers }
  return refuse(NOT_COVERED)
}

/**
 * Counts per key in a fixed window, in this server instance's memory. A first
 * line against one caller using up the fee payer, not an accounting record:
 * another instance has counts of its own.
 */
export function createWindowLimiter(limit: number, windowMs: number, now: () => number = Date.now) {
  const windows = new Map<string, { start: number; used: number }>()
  return {
    /** Takes `cost` from `key`'s window; false, taking nothing, if that would pass the limit. */
    take(key: string, cost = 1): boolean {
      const at = now()
      let window = windows.get(key)
      if (!window || at - window.start >= windowMs) {
        window = { start: at, used: 0 }
        windows.set(key, window)
      }
      if (window.used + cost > limit) return false
      window.used += cost
      return true
    },
    /** Gives back what an earlier `take` reserved, when the call did not go ahead. */
    give(key: string, cost = 1): void {
      const window = windows.get(key)
      if (window) window.used = Math.max(0, window.used - cost)
    },
  }
}
