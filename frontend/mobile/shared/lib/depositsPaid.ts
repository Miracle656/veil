// Copied from frontend/wallet/lib/depositsPaid.ts by scripts/copy-shared.mjs. Change it there, then run the script.
import { localStorage, window } from './onPhone'
/**
 * The payments to deposit addresses (W…) and to addresses with a number on an
 * account (M…) that this browser's Send made a moment ago, until it is known what
 * became of them.
 *
 * A payment whose answer got lost may still go through until its time is over.
 * Send and the pay page forget it when somebody goes from one to the other, so
 * without this both would offer the same payment again, and it would be paid
 * twice. lib/muxedPayment.ts and lib/spendingPayment.ts write here just before they send,
 * whatever happens to the page after that. What became of it stays for an hour: the page that
 * shows what came in can be some seconds behind.
 */
import { NETWORKS, getNetworkName, type VeilNetworkName } from './network'
import { ask } from './rpcAsk'

export interface PaidDeposit {
  network: VeilNetworkName
  /** The address that was paid, W… or M…. */
  address: string
  hash: string
  /** Its code. A W… address takes three of them, and an M… address any that its account can hold. */
  asset: string
  /** In smallest units. */
  amount: bigint
  /** The last moment it can go through, in Unix seconds. */
  until: number
  /** 'sent': nobody knows yet what became of it. 'landed': it is in a ledger. 'gone': it never will be. */
  is: 'sent' | 'landed' | 'gone'
}

/** Said when one is in doubt and somebody would pay the same address again. */
export const ONE_IN_DOUBT = 'You sent a payment to this address a moment ago, and it is not confirmed yet. Nothing more was paid. Wait until Veil knows what became of the first one.'

/** Said when another one went through between the person's approval and the sending of theirs. */
export const ONE_MEANWHILE = 'A payment to this address went through while you approved this one. Nothing more was paid. Look at that one before you pay again.'

const KEY = 'veil_deposits_paid'
/** How long one that is settled is kept after its time, in seconds. */
const KEPT = 3_600
/** Holds the list when this browser lets nothing be written down. It is gone when the page closes. */
let inMemory: string | null = null
const listeners = new Set<() => void>()

/** The list as it is written: the same text until it changes. */
export function depositsPaidText(): string {
  if (inMemory !== null) return inMemory
  try {
    return localStorage.getItem(KEY) ?? '[]'
  } catch {
    return '[]'
  }
}

function onePaid(raw: unknown): PaidDeposit[] {
  const { network, address, hash, asset, amount, until, is } = (raw ?? {}) as Record<string, unknown>
  if ((network !== 'testnet' && network !== 'mainnet') || typeof address !== 'string' || typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) return []
  if (typeof asset !== 'string' || !/^[A-Za-z0-9]{1,12}$/.test(asset) || typeof amount !== 'string' || !/^[1-9]\d{0,18}$/.test(amount) || !Number.isFinite(until)) return []
  if (is !== 'sent' && is !== 'landed' && is !== 'gone') return []
  return [{ network, address, hash, asset, amount: BigInt(amount), until: Number(until), is }]
}

export function depositsPaidIn(text: string): PaidDeposit[] {
  try {
    const list: unknown = JSON.parse(text)
    return Array.isArray(list) ? list.flatMap(onePaid) : []
  } catch {
    return []
  }
}

function write(list: PaidDeposit[]): void {
  const now = Date.now() / 1000
  const text = JSON.stringify(list.filter(({ is, until }) => is === 'sent' || until + KEPT > now).map((one) => ({ ...one, amount: one.amount.toString() })))
  try {
    localStorage.setItem(KEY, text)
    inMemory = null
  } catch {
    inMemory = text
  }
  for (const listener of listeners) listener()
}

/** Just before it is sent: from here on it may go through. */
export function rememberPaid(paid: Omit<PaidDeposit, 'is'>): void {
  write([{ ...paid, is: 'sent' }, ...depositsPaidIn(depositsPaidText()).filter(({ hash }) => hash !== paid.hash)])
}

/** What became of it: it is in a ledger, or it is known that it never will be. */
export function settlePaid(hash: string, is: 'landed' | 'gone'): void {
  const list = depositsPaidIn(depositsPaidText())
  if (list.some((one) => one.hash === hash && one.is !== is)) write(list.map((one) => (one.hash === hash ? { ...one, is } : one)))
}

/** The payment to `address` that may still go through, as far as this browser knows. */
export const inDoubt = (address: string, network: VeilNetworkName, text = depositsPaidText()): PaidDeposit | null =>
  depositsPaidIn(text).find((one) => one.address === address && one.network === network && one.is === 'sent') ?? null

/** Whether another payment to `address` went through that is not among `known`, the hashes of those that the person knew of. */
export const paidMeanwhile = (address: string, network: VeilNetworkName, known: readonly string[]): boolean =>
  depositsPaidIn(depositsPaidText()).some((one) => one.address === address && one.network === network && one.is === 'landed' && !known.includes(one.hash))

/** Calls `changed` when the list does, here or in another tab. */
export function onDepositsPaid(changed: () => void): () => void {
  const elsewhere = (event: StorageEvent) => { if (event.key === KEY || event.key === null) changed() }
  listeners.add(changed)
  window.addEventListener('storage', elsewhere)
  return () => {
    listeners.delete(changed)
    window.removeEventListener('storage', elsewhere)
  }
}

/** Forgets those of this network, when its wallet is removed from this browser. */
export function forgetDepositsPaid(): void {
  if (depositsPaidText() !== '[]') write(depositsPaidIn(depositsPaidText()).filter(({ network }) => network !== getNetworkName()))
}

/** What became of a transaction that nobody confirmed. Null while that cannot be said. */
export async function outcomeOf(network: VeilNetworkName, hash: string, until: number, signal?: AbortSignal): Promise<'paid' | 'refused' | 'too late' | null> {
  try {
    // Its envelope is left alone: it holds the W address, which the Stellar SDK cannot read.
    const { status, latestLedgerCloseTime } = (await ask(NETWORKS[network].rpcUrl, 'getTransaction', { hash }, signal)) as { status?: unknown; latestLedgerCloseTime?: unknown }
    if (status === 'SUCCESS') return 'paid'
    if (status === 'FAILED') return 'refused'
    // By the network's own clock, not this device's, which can be wrong.
    return status === 'NOT_FOUND' && Number(latestLedgerCloseTime) > until ? 'too late' : null
  } catch {
    return null
  }
}
