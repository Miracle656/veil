'use client'

/**
 * What was cashed out, bought and topped up in naira, and how each stands. Those whose
 * end is not known are asked about when the list opens, and once a minute after that.
 */
import { useEffect, useState } from 'react'

import { TxLink } from '@/components/ui/Job'
import { getBillOrders, isBillOrderAsked, recheckPendingBillOrders, type PersistedBillOrder } from '@/lib/billOrders'
import { plainOrderStatus } from '@/lib/nairaOrderState'
import { askAboutNairaOrders, isAsked, nairaOrders, shortly, wentIn, type NairaOrder } from '@/lib/nairaOrders'

const ASK_EVERY_MS = 60_000

const BILLS: Record<PersistedBillOrder['category'], string> = { airtime: 'Airtime', data: 'Data', electricity: 'Electricity', cabletv: 'Cable TV', betting: 'Betting' }

export interface NairaRow {
  orderId: string
  title: string
  /** The bank, or the network and the number. */
  detail?: string
  amountNGN: number
  amountCrypto?: number
  asset: string
  /** What the coin is called: what was sent and what came are only said of an order that is complete. */
  coinLabel: string
  status: ReturnType<typeof plainOrderStatus>
  time: number
  txHash?: string
  token?: string
}

const ofOrder = (one: NairaOrder): NairaRow => {
  const status = shortly(one)
  return {
    orderId: one.orderId,
    title: one.kind === 'cashout' ? 'Cash out' : 'Buy with naira',
    detail: one.bankName,
    amountNGN: one.amountNGN,
    amountCrypto: one.amountCrypto,
    asset: one.asset,
    coinLabel: status.tone !== 'done' ? 'Order amount' : one.kind === 'buy' ? 'Sent to you' : 'You sent',
    status,
    time: one.time,
    txHash: one.txHash,
  }
}

const ofBill = (one: PersistedBillOrder): NairaRow => {
  const status = plainOrderStatus(one.status, 'bill')
  return {
    orderId: one.orderId,
    title: BILLS[one.category] ?? 'Bill',
    detail: [one.provider, one.identifier].filter(Boolean).join(' '),
    amountNGN: one.amount,
    amountCrypto: one.amountCrypto,
    asset: one.asset,
    coinLabel: status.tone === 'done' ? 'You sent' : 'Order amount',
    status,
    time: one.time,
    txHash: one.txHash,
    token: one.token,
  }
}

/** The orders in naira of this browser, newest first. Null until they are read. */
export function useNairaOrders(account: string | null, on: boolean): { orders: NairaOrder[]; bills: PersistedBillOrder[] } | null {
  const [kept, setKept] = useState<{ orders: NairaOrder[]; bills: PersistedBillOrder[] } | null>(null)
  useEffect(() => {
    if (!on) return
    let here = true
    const read = () => { if (here) setKept({ orders: nairaOrders(account), bills: getBillOrders() }) }
    const ask = async () => {
      if (nairaOrders(account).some((one) => isAsked(one)) || getBillOrders().some((one) => isBillOrderAsked(one))) {
        await Promise.all([account ? askAboutNairaOrders(account) : null, recheckPendingBillOrders()])
        read()
      }
    }
    read()
    void ask()
    const timer = setInterval(() => void ask(), ASK_EVERY_MS)
    return () => {
      here = false
      clearInterval(timer)
    }
  }, [account, on])
  return kept
}

export const nairaRows = (orders: NairaOrder[], bills: PersistedBillOrder[]): NairaRow[] =>
  [...orders.map(ofOrder), ...bills.map(ofBill)].sort((a, b) => b.time - a.time)

const TONE = { done: 'var(--up)', failed: 'var(--fg)', pending: 'var(--accent)' }

export function NairaOrders({ rows }: { rows: NairaRow[] }) {
  return (
    <ul style={{ margin: 0, padding: 0, listStyle: 'none' }}>
      {rows.map((row) => (
        <li key={row.orderId} style={{ borderBottom: '1px solid var(--line)' }}>
          <details>
            <summary style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '14px 0', cursor: 'pointer', listStyle: 'none' }}>
              <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                <span style={{ fontSize: 14, fontWeight: 500 }}>{row.title}</span>
                <span className="vw-meta" style={{ overflowWrap: 'anywhere' }}>{row.detail ? `${row.detail} · ` : ''}{new Date(row.time).toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' })}</span>
              </span>
              <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 2, flexShrink: 0 }}>
                <span style={{ fontSize: 14, fontVariantNumeric: 'tabular-nums' }}>₦{row.amountNGN.toLocaleString('en-NG', { maximumFractionDigits: 2 })}</span>
                <span style={{ fontSize: 12.5, color: TONE[row.status.tone] }}>{row.status.label}</span>
              </span>
            </summary>
            <div className="vw-cashout-details" style={{ paddingBottom: 16 }}>
              {row.amountCrypto ? <Fact label={row.coinLabel} value={`${row.amountCrypto} ${row.asset.toUpperCase()}`} /> : null}
              {row.token && <Fact label="Prepaid token" value={row.token} />}
              <Fact label="Reference" value={row.orderId} />
              {row.txHash && <p><TxLink hash={row.txHash} network="mainnet" /></p>}
            </div>
          </details>
        </li>
      ))}
    </ul>
  )
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="vw-cashout-row">
      <span>{label}</span>
      <span>{value}</span>
    </div>
  )
}

/** Paid cash-outs that go on, to stand over the form for a new one. */
export function CashOutsUnderWay({ account, on }: { account: string | null; on: boolean }) {
  const kept = useNairaOrders(account, on)
  const rows = (kept?.orders ?? []).filter((one) => one.kind === 'cashout' && wentIn(one) && isAsked(one)).map(ofOrder)
  if (!rows.length) return null
  return (
    <section aria-label="Under way" style={{ margin: '14px 0 26px' }}>
      <span className="vw-label">Under way</span>
      <NairaOrders rows={rows} />
    </section>
  )
}
