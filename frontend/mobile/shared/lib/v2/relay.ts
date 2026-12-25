// Copied from frontend/wallet/lib/v2/relay.ts by scripts/copy-shared.mjs. Change it there, then run the script.
import { fetch } from '../onPhone'
/**
 * Have Veil pay the fee for a v2 wallet's call (docs/V2_FEE_RELAY.md).
 *
 * The wallet signs its own authorization here, exactly as with
 * `submitThrough`; what goes to the server is the call and those signed
 * authorizations, never a key. The server checks the call is one Veil pays
 * for, makes its fee payer the transaction's source, and submits it.
 */

import { Operation, rpc, xdr } from '@stellar/stellar-sdk'

import { prepareCall, type AuthSigner, type Call, type Receipt } from './submit'

export const RELAY_PATH = '/api/v2/relay'

export type RelayInfo = {
  /** The fee payer's account: the source of every transaction it submits. */
  relayer: string
  network: 'testnet'
  /** The most Veil pays for one call that uses a wallet. */
  maxFeeXlm: number
  /** The most Veil pays to create a wallet. */
  maxCreateFeeXlm: number
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>

/** The fee payer's details, or null when this server does not pay fees. */
export async function fetchRelayInfo(fetchImpl: Fetch = fetch): Promise<RelayInfo | null> {
  try {
    const res = await fetchImpl(RELAY_PATH, { method: 'GET', cache: 'no-store' })
    if (!res.ok) return null
    const body = (await res.json()) as Partial<RelayInfo>
    if (typeof body.relayer !== 'string' || body.network !== 'testnet') return null
    if (typeof body.maxFeeXlm !== 'number' || typeof body.maxCreateFeeXlm !== 'number') return null
    return { relayer: body.relayer, network: 'testnet', maxFeeXlm: body.maxFeeXlm, maxCreateFeeXlm: body.maxCreateFeeXlm }
  } catch {
    return null
  }
}

/** What the server answers for a submitted call. */
type RelayAnswer = { hash?: string; feeXlm?: number; txBytes?: number; returnValue?: string | null; error?: string }

export async function submitViaRelay(
  server: rpc.Server,
  networkPassphrase: string,
  relay: RelayInfo,
  call: Call,
  signAuth?: AuthSigner,
  fetchImpl: Fetch = fetch,
): Promise<Receipt> {
  const { tx, sim, auth } = await prepareCall(server, networkPassphrase, relay.relayer, call, signAuth)
  const op = tx.operations[0] as Operation.InvokeHostFunction
  const res = await fetchImpl(RELAY_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ func: op.func.toXDR('base64'), auth: auth.map((entry) => entry.toXDR('base64')) }),
  })
  const body = (await res.json().catch(() => ({}))) as RelayAnswer
  if (!res.ok || typeof body.hash !== 'string' || typeof body.feeXlm !== 'number') {
    throw new Error(body.error ?? `Veil's fee payer did not submit this call (HTTP ${res.status}).`)
  }
  return {
    hash: body.hash,
    feeXlm: body.feeXlm,
    instructions: sim.transactionData.build().resources().instructions(),
    txBytes: body.txBytes ?? 0,
    returnValue: body.returnValue ? xdr.ScVal.fromXDR(body.returnValue, 'base64') : undefined,
    paidBy: relay.relayer,
  }
}
