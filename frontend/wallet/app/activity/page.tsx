'use client'

/**
 * Full transaction history.
 *
 * The dashboard used to carry the entire feed, with filters and paging. The
 * design replaces that with a four-item preview and a "See all" link, so the
 * full list needs somewhere to live — without this route that history became
 * unreachable, which is a worse regression than the old layout ever was.
 *
 * It opens with the rows Home remembered (lib/homeSnapshot.ts) and reads the
 * history again behind them, so it also works when it is opened first.
 */
import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'

import { PageHeader, PendingRows } from '@/components/ui/primitives'
import { NairaOrders, nairaRows, useNairaOrders } from '@/components/NairaOrders'
import { TxDetailSheet, type TxRecord } from '@/components/TxDetailSheet'
import { useSessionWallet } from '@/hooks/useSessionWallet'
import { LIVE_PAUSE_MS, onLiveActivity, openActivityFeed, useActivityFeed } from '@/lib/activityFeed'
import { peekFeePayerAddress } from '@/lib/feePayer'
import { isNairaNetwork } from '@/lib/ngn'
import { knownDepositAddresses } from '@/lib/offramp'
import { walletSession } from '@/lib/walletStorage'
import { refreshActivity } from '@/lib/homeRefresh'
import { homeOf } from '@/lib/homeSnapshot'
import { decodeMuxedContract } from '@veil/muxed-contract'
import { StellarIdenticon } from '@/components/StellarIdenticon'
import { useReverseName } from '@/hooks/useReverseName'
import { formatTxAmount } from '@/lib/formatTxAmount'

type Filter = 'all' | 'sent' | 'received' | 'swapped' | 'naira'

const FILTERS: { key: Filter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'sent', label: 'Sent' },
  { key: 'received', label: 'Received' },
  { key: 'swapped', label: 'Swaps' },
]

function label(tx: TxRecord): string {
  return tx.type === 'sent' ? 'Sent' : tx.type === 'swapped' ? 'Swapped' : 'Received'
}

/** "6:02 AM" for today, "Nov 17, 2026" for any other day. */
function when(timestamp: number): string {
  if (!timestamp) return ''
  const date = new Date(timestamp * 1000)
  const today = new Date()
  const sameDay = date.toDateString() === today.toDateString()
  return sameDay
    ? date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : date.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })
}

function short(value: string): string {
  return value.length > 14 ? `${value.slice(0, 6)}…${value.slice(-6)}` : value
}

function ActivityRow({ tx, toCashOut, onSelect }: { tx: TxRecord; toCashOut: boolean; onSelect: () => void }) {
  const { name } = useReverseName(tx.counterparty)
  const displayParty = name ?? short(tx.counterparty)

  return (
    <button
      type="button"
      className="vw-listrow"
      onClick={onSelect}
    >
      <span style={{ display: 'flex', alignItems: 'center', gap: '12px', minWidth: 0 }}>
        {/* A deposit address (W…) has the picture of the wallet it pays. */}
        <StellarIdenticon address={decodeMuxedContract(tx.counterparty)?.contract ?? tx.counterparty} />
        <span style={{ display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 }}>
          <span style={{ fontSize: '14px', fontWeight: 500, overflowWrap: 'anywhere' }}>{tx.deposit ?? (toCashOut ? 'Sent to cash out' : label(tx))}</span>
          <span className="vw-meta">{tx.deposit && 'From '}{tx.toSelf ? 'yourself' : displayParty}</span>
        </span>
      </span>
      <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '2px', flexShrink: 0 }}>
        {tx.type === 'swapped' ? (
          <>
            <span className="font-mono" style={{ fontSize: '14px' }}>
              -{formatTxAmount(tx.amount)} {tx.asset}
            </span>
            <span className="font-mono" style={{ fontSize: '13px', color: 'var(--up)' }}>
              +{tx.destAmount} {tx.destAsset}
            </span>
          </>
        ) : (
          <span
            className="font-mono"
            style={{ fontSize: '14px', color: tx.type === 'received' && !tx.toSelf ? 'var(--up)' : 'var(--fg)' }}
          >
            {tx.toSelf ? '' : tx.type === 'sent' ? '-' : '+'}{formatTxAmount(tx.amount)} {tx.asset}
          </span>
        )}
        <span className="vw-meta">{when(tx.timestamp)}</span>
      </span>
    </button>
  )
}

export default function ActivityPage() {
  const router = useRouter()
  const wallet = useSessionWallet()
  const transactions = useActivityFeed()
  const [reading, setReading] = useState(true)
  const [filter, setFilter] = useState<Filter>('all')
  const [selected, setSelected] = useState<TxRecord | null>(null)

  useEffect(() => {
    if (!walletSession.getItem('invisible_wallet_address')) router.replace('/lock')
  }, [router])

  useEffect(() => {
    if (!wallet) return
    openActivityFeed(wallet, homeOf(wallet).activity ?? [])
    const read = () => refreshActivity(wallet, peekFeePayerAddress()).then(() => setReading(false))
    void read()
    // What the live stream tells of has no name: a payment to a deposit address gets its own when it is read again.
    let timer: ReturnType<typeof setTimeout> | undefined
    const stop = onLiveActivity(() => { timer ??= setTimeout(() => { timer = undefined; void read() }, LIVE_PAUSE_MS) })
    return () => {
      stop()
      clearTimeout(timer)
    }
  }, [wallet])

  // What was bought and paid out in naira is real money, so it is here on mainnet only.
  const [naira, setNaira] = useState<{ account: string | null; paidTo: string[] } | null>(null)
  useEffect(() => {
    if (wallet && isNairaNetwork()) setNaira({ account: peekFeePayerAddress(), paidTo: knownDepositAddresses() })
  }, [wallet])
  const kept = useNairaOrders(naira?.account ?? null, naira !== null)
  const inNaira = kept ? nairaRows(kept.orders, kept.bills) : []

  const rows = filter === 'all' ? transactions : transactions.filter((t) => t.type === filter)

  return (
    <>
      <PageHeader title="Activity" />

      <div className="vw-more" style={{ marginTop: '18px' }}>
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            className={filter === f.key ? 'vw-chip vw-chip--active' : 'vw-chip'}
            aria-pressed={filter === f.key}
            onClick={() => setFilter(f.key)}
          >
            {f.label}
          </button>
        ))}
        {inNaira.length > 0 && (
          <button type="button" className={filter === 'naira' ? 'vw-chip vw-chip--active' : 'vw-chip'} aria-pressed={filter === 'naira'} onClick={() => setFilter('naira')}>
            In naira
          </button>
        )}
      </div>

      <div className="vw-panel" style={{ marginTop: '20px', padding: '8px 28px 18px' }}>
        {filter === 'naira' ? (
          <NairaOrders rows={inNaira} />
        ) : reading && transactions.length === 0 ? (
          <PendingRows count={6} className="vw-listrow" icon={32} />
        ) : rows.length === 0 ? (
          <p style={{ fontSize: '13px', color: 'var(--muted)', padding: '20px 0' }}>
            {transactions.length > 0
              ? 'Nothing matches this filter.'
              : wallet && homeOf(wallet).activity === null
                ? 'Your activity could not be read. It is tried again when you come back to this page.'
                : 'Nothing yet. Payments you send and receive will show here.'}
          </p>
        ) : (
          rows.map((tx) => (
            <ActivityRow
              key={tx.id}
              tx={tx}
              toCashOut={tx.type === 'sent' && (naira?.paidTo.includes(tx.counterparty) ?? false)}
              onSelect={() => setSelected(tx)}
            />
          ))
        )}
      </div>

      {selected && <TxDetailSheet tx={selected} onClose={() => setSelected(null)} />}
    </>
  )
}
