/**
 * Payments to deposit addresses as Stellar's RPC tells of them, and an RPC that
 * answers with all of them at once. How it answers page by page, and how it
 * refuses, is tested in muxedDeposits.test.ts.
 */
import { Address, nativeToScVal, xdr } from '@stellar/stellar-sdk'

import { depositAssets, type DepositAsset } from '../../depositAddresses'
import type { VeilNetworkName } from '../../network'

const base64 = (value: xdr.ScVal) => value.toXDR('base64')
const entry = (key: string, val: xdr.ScVal) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val })

export interface Payment {
  /** The wallet, C…. */
  to: string
  from: string
  /** The number of the address that was paid. */
  id: string
  asset: DepositAsset
  amount: bigint
  ledger: number
  hash?: string
  network?: VeilNetworkName
}

/** 5 seconds a ledger, so that a later one is later. */
export const closedAt = (ledger: number) => new Date(1_797_000_000_000 + ledger * 5_000).toISOString()

let index = 0
export function paymentEvent({ to, from, id, asset, amount, ledger, hash = String(ledger).padStart(64, '0'), network = 'testnet' }: Payment) {
  const { contract, event } = depositAssets(network).find(({ code }) => code === asset)!
  return {
    type: 'contract',
    ledger,
    ledgerClosedAt: closedAt(ledger),
    contractId: contract,
    id: `${String((BigInt(ledger) << 32n) + 4096n).padStart(19, '0')}-${String(index++).padStart(10, '0')}`,
    txHash: hash,
    topic: [xdr.ScVal.scvSymbol('transfer'), new Address(from).toScVal(), new Address(to).toScVal(), xdr.ScVal.scvString(event)].map(base64),
    value: base64(
      xdr.ScVal.scvMap([
        entry('amount', nativeToScVal(amount, { type: 'i128' })),
        entry('to_muxed_id', nativeToScVal(BigInt(id), { type: 'u64' })),
      ]),
    ),
  }
}

export type PaymentEvent = ReturnType<typeof paymentEvent>

/** The RPC's answer to one request: all of `events`, and that `latest` is the last ledger. */
export function rpcAnswer(body: string, events: readonly PaymentEvent[], latest: number) {
  const { method } = JSON.parse(body) as { method: string }
  const result =
    method === 'getLatestLedger'
      ? { sequence: latest }
      : { events, cursor: `${(BigInt(latest + 1) << 32n) - 1n}`.padStart(19, '0') + '-4294967295', latestLedger: latest }
  return { ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id: 1, result }) }
}
