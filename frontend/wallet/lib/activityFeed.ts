'use client'

import { useState, useEffect } from 'react'
import { createActivityFeed, type ActivityEvent, type ActivityFeed } from '@veil/events'
import { isFeeFor, sumOf, unitsOf } from './exchangeFee'
import { getNetwork } from './network'
import type { TxRecord } from '@/components/TxDetailSheet'

export type { ActivityEvent }

type ActivityListener = (records: TxRecord[]) => void

let _records: TxRecord[] = []
let _feed: ActivityFeed | null = null
let _currentAccountId: string | null = null
let _wallet: string | null = null
const _listeners = new Set<ActivityListener>()
const _liveListeners = new Set<() => void>()

function notify(): void {
  for (const listener of _listeners) listener([..._records])
}

function toTxRecord(event: ActivityEvent): TxRecord {
  return {
    id: event.id,
    type:
      event.type === 'payment_sent'
        ? 'sent'
        : event.type === 'path_payment'
        ? 'swapped'
        : 'received',
    amount: event.amount,
    asset: event.asset,
    counterparty: event.counterparty,
    timestamp: event.timestamp,
    hash: event.hash,
    memo: event.memo,
    destAmount: event.destAmount,
    destAsset: event.destAsset,
  }
}

/** Whether `row` is what the exchange took of a swap. A swap has one fee: the same sum again is that one, and any other a payment. */
const isInSwap = (row: TxRecord, swap: TxRecord) =>
  swap.type === 'swapped' && row.type === 'sent' && row.hash === swap.hash && row.asset === swap.asset &&
  (!swap.exchangeFee || swap.exchangeFee.amount === row.amount) &&
  isFeeFor({ to: row.counterparty, amount: row.amount }, swap.amount)

const withFee = (swap: TxRecord, { amount, asset }: TxRecord): TxRecord => ({ ...swap, amount: sumOf(unitsOf(swap.amount) + unitsOf(amount)), exchangeFee: { amount, asset } })

/** `rows` with one that was streamed. The exchange's fee goes into its swap, whichever of the two came first, as lib/walletHistory.ts tells them. */
function withStreamed(rows: TxRecord[], record: TxRecord): TxRecord[] {
  const swap = rows.find((row) => isInSwap(record, row))
  if (swap) return swap.exchangeFee ? rows : rows.map((row) => (row === swap ? withFee(swap, record) : row))
  const fee = rows.find((row) => isInSwap(row, record))
  return [fee ? withFee(record, fee) : record, ...rows.filter((row) => row !== fee)]
}

export function initActivityFeed(accountId: string): void {
  if (_feed && _currentAccountId === accountId) return

  _feed?.stop()
  _currentAccountId = accountId

  const { horizonUrl } = getNetwork()

  _feed = createActivityFeed({
    accountId,
    horizonUrl,
    onEvent(event) {
      const record = toTxRecord(event)
      // By row id, not by transaction hash: one transaction can hold a
      // payment and its fee, and both belong in the list.
      if (_records.some(r => r.id === record.id)) return
      const rows = withStreamed(_records, record)
      if (rows !== _records) {
        _records = rows.slice(0, 200)
        notify()
      }
      for (const listener of _liveListeners) listener()
    },
  })
}

export function stopActivityFeed(): void {
  _feed?.stop()
  _feed = null
  _currentAccountId = null
}

/**
 * Show a wallet's remembered rows until its history is read again. Rows already
 * here stay if they are that wallet's, and are replaced if they are another's.
 */
export function openActivityFeed(wallet: string, remembered: TxRecord[]): void {
  if (_wallet === wallet) return
  _wallet = wallet
  hydrateActivityFeed(remembered)
}

/** How long to wait after one for the others of the same moment, before all is read again. */
export const LIVE_PAUSE_MS = 1_000

/** Told when the live stream reports a payment, not when history is loaded. */
export function onLiveActivity(listener: () => void): () => void {
  _liveListeners.add(listener)
  return () => _liveListeners.delete(listener)
}

/** The rows shown now, newest first. */
export function activityRows(): TxRecord[] {
  return _records
}

export function hydrateActivityFeed(records: TxRecord[]): void {
  _records = records
  notify()
}

export function appendActivityFeed(newRecords: TxRecord[]): void {
  // A row is a repeat when its id is already here. A row from the indexer
  // (id `w-…`) also gives way to Horizon's for the same transaction. A deposit's
  // row (id `d-…`) is not Horizon's: it takes the place of the one payment it is
  // about (lib/depositActivity.ts).
  const fromIndexer = (r: TxRecord) => r.id.startsWith('w-')
  const fromHorizon = (r: TxRecord) => !fromIndexer(r) && !r.id.startsWith('d-')
  const horizonHas = (r: TxRecord) =>
    fromIndexer(r) && !!r.hash && _records.some(other => fromHorizon(other) && other.hash === r.hash)
  const deduped = newRecords.filter(r =>
    !_records.some(existing => existing.id === r.id) && !horizonHas(r))
  if (deduped.length === 0) return
  _records = [..._records, ...deduped].sort((a, b) => b.timestamp - a.timestamp)
  notify()
}

export function subscribeActivityFeed(listener: ActivityListener): () => void {
  _listeners.add(listener)
  listener([..._records])
  return () => _listeners.delete(listener)
}

export function useActivityFeed(): TxRecord[] {
  const [records, setRecords] = useState<TxRecord[]>(() => [..._records])

  useEffect(() => subscribeActivityFeed(setRecords), [])

  return records
}

