// Copied from frontend/wallet/lib/depositAddresses.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * The deposit addresses a wallet has handed out: the wallet's own address, and a
 * number for each person or invoice, in an address of its own. The money goes to
 * the wallet itself. Only the number tells one payer from another
 * (lib/muxedDeposits.ts reads it).
 *
 * There are two kinds. One stands on the wallet's contract and starts with W
 * (CAP-84, sdk/src/muxedContract.ts). The other stands on its spending account and
 * starts with M (CAP-27, lib/spendingAddress.ts). lib/depositKind.ts decides which
 * one is made, and an address never changes from one to the other.
 *
 * The list is kept on this device alone, for each network and wallet. An address
 * works without it, but nobody else knows which name goes with which number, so
 * it can be saved to a file and read back.
 */
import { Asset, StrKey } from '@stellar/stellar-sdk'
import { MAX_MUXED_ID, decodeMuxedContract, encodeMuxedContract } from '@veil/muxed-contract'

import { EURC_TESTNET_ISSUER, getAssetIssuer } from './assets'
import { contractAddressesWork, type AddressKind } from './depositKind'
import { keep, putAside, readKept } from './depositsKept'
import { DEPOSITS_ON_MAINNET } from './depositsOpen'
import { NETWORKS, getNetworkName, type VeilNetworkName } from './network'
import { decodeSpendingAddress, encodeSpendingAddress } from './spendingAddress'
import { formatUnits, parseUnits } from './yield/units'

// ── What can be asked for ──────────────────────────────────────────────────

export const DEPOSIT_ASSETS = ['XLM', 'USDC', 'EURC'] as const
export type DepositAsset = (typeof DEPOSIT_ASSETS)[number]

export interface KnownAsset {
  code: DepositAsset
  /** Its Stellar Asset Contract: the only kind of token that can pay a deposit address. */
  contract: string
  /** How the contract names it in its events: "native", or "CODE:ISSUER". */
  event: string
}

const known = new Map<VeilNetworkName, readonly KnownAsset[]>()

/** The assets whose payments count on `network`, with their contracts. */
export function depositAssets(network: VeilNetworkName): readonly KnownAsset[] {
  const before = known.get(network)
  if (before) return before
  const assets = DEPOSIT_ASSETS.flatMap((code): KnownAsset[] => {
    const issuer = code === 'EURC' && network === 'testnet' ? EURC_TESTNET_ISSUER : getAssetIssuer(code, network)
    if (code !== 'XLM' && !issuer) return []
    const asset = code === 'XLM' ? Asset.native() : new Asset(code, issuer!)
    return [{ code, contract: asset.contractId(NETWORKS[network].networkPassphrase), event: asset.toString() }]
  })
  known.set(network, assets)
  return assets
}

const isDepositAsset = (code: unknown, network: VeilNetworkName): code is DepositAsset =>
  depositAssets(network).some((asset) => asset.code === code)

/** Whether deposit addresses are made and paid on `network`. The one answer for the owner's page, the pay page and Send. */
export const depositsAreOpen = (network: VeilNetworkName = getNetworkName(), onMainnet: boolean = DEPOSITS_ON_MAINNET): boolean =>
  network !== 'mainnet' || onMainnet

// ── One address ────────────────────────────────────────────────────────────

/** What an address asks its payer for. No asset: any of depositAssets. No amount: any amount. */
export interface AskedFor {
  asset: DepositAsset | null
  /** In the asset's smallest units (7 decimals). Never without an asset. */
  amount: bigint | null
}

/** What an address stands on, which never changes. */
export interface StandsOn {
  kind: AddressKind
  /** The wallet's own contract (C…), or its spending account (G…). */
  on: string
}

/** The address itself: W… on a contract, M… on an account. */
const addressOf = ({ kind, on }: StandsOn, id: string) => (kind === 'account' ? encodeSpendingAddress(on, id) : encodeMuxedContract(on, BigInt(id)))

export interface DepositAddress extends AskedFor, StandsOn {
  /** The number in the address, as decimal text: it can be larger than a JavaScript number holds. */
  id: string
  /** The address itself, W… or M…. */
  address: string
  /** What the owner calls it. Never in the pay link. */
  name: string
  /** A few words for the payer, shown on the pay page. Empty when there are none. */
  note: string
  /** When it was made, in Unix milliseconds. */
  madeAt: number
  /** The network's last ledger when it was made: nothing came in before it. Null when that was not known. */
  fromLedger: number | null
}

export const MAX_NAME = 60
export const MAX_NOTE = 60
/** The most one payment of a Stellar asset can be. */
const MOST = 2n ** 63n - 1n
const LAST_LEDGER = 2 ** 32 - 1

/** Characters that show nothing and can make a line read as another one: controls, line breaks, and what turns text around. */
const UNSEEN = /[\p{Cc}\u061C\u200B\u200E\u200F\u2028-\u202E\u2060-\u206F\uFEFF]/gu

/** A name or a note on one line, without characters that hide. */
const tidy = (text: string) => text.replace(/\s+/gu, ' ').replace(UNSEEN, '').trim()
/** Its length as people count it: an emoji is not two. */
const lengthOf = (text: string) => [...text].length

const isId = (id: unknown): id is string => typeof id === 'string' && /^[1-9]\d{0,19}$/.test(id) && BigInt(id) <= MAX_MUXED_ID
const isLedger = (ledger: unknown): ledger is number => Number.isInteger(ledger) && Number(ledger) > 0 && Number(ledger) <= LAST_LEDGER

/** An amount as written in a form or a link, in smallest units. Null when it is not one above zero that can be paid. */
export function readAmount(text: string): bigint | null {
  if (!/^\d{1,12}(\.\d{1,7})?$/.test(text)) return null
  const units = parseUnits(text)
  return units !== null && units <= MOST ? units : null
}

/** A random number from 1 to 2^64 - 1. Never counted up: that would tell each payer how many there are. */
function randomId(): string {
  for (;;) {
    const id = new DataView(crypto.getRandomValues(new Uint8Array(8)).buffer).getBigUint64(0)
    if (id !== 0n) return id.toString()
  }
}

// ── The list on this device ────────────────────────────────────────────────

/** The list after a change, newest first. `kept` is false when this browser did not let it be written down: it is then gone when the page closes. */
export interface ChangedList {
  list: DepositAddress[]
  kept: boolean
}

export type Refused = { ok: false; reason: string }

/**
 * The first version knows addresses on the wallet's contract alone, and reads
 * every entry as one. A list with another kind says that it is of the second, so
 * that a Veil from before leaves it alone and makes no wrong address of it.
 */
const VERSION = 1
const WITH_KINDS = 2
const versionOf = (list: readonly Pick<DepositAddress, 'kind'>[]) => (list.some(({ kind }) => kind !== 'contract') ? WITH_KINDS : VERSION)

type Written = Omit<DepositAddress, 'address' | 'amount' | 'kind' | 'on'> & { amount: string | null; kind?: 'account'; account?: string }

/** The address is left out: it is always made from what it stands on and the number, so it cannot be changed in the store or in a file. */
const written = (entry: DepositAddress): Written => ({
  ...(entry.kind === 'account' && { kind: 'account', account: entry.on }),
  id: entry.id,
  name: entry.name,
  asset: entry.asset,
  amount: entry.amount === null ? null : entry.amount.toString(),
  note: entry.note,
  madeAt: entry.madeAt,
  fromLedger: entry.fromLedger,
})

/** One written entry as an address of `wallet`, or null when any part of it is not right. */
function entryFrom(wallet: string, raw: unknown): DepositAddress | null {
  const { kind, account, id, name, asset, amount, note, madeAt, fromLedger } = (raw ?? {}) as Record<string, unknown>
  // From before there were two kinds, an entry says none, and is on the wallet's contract.
  if (kind !== undefined && kind !== 'account') return null
  if (kind === 'account' && (typeof account !== 'string' || !StrKey.isValidEd25519PublicKey(account))) return null
  const stands: StandsOn = kind === 'account' ? { kind, on: account as string } : { kind: 'contract', on: wallet }
  if (!isId(id) || typeof name !== 'string' || typeof note !== 'string') return null
  if (asset !== null && !isDepositAsset(asset, getNetworkName())) return null
  const units = typeof amount === 'string' && /^[1-9]\d{0,18}$/.test(amount) ? BigInt(amount) : null
  if (amount !== null && (units === null || units > MOST || asset === null)) return null
  // A time that a date can hold, or showing it would throw.
  if (typeof madeAt !== 'number' || !(madeAt > 0 && madeAt <= 8.64e15)) return null
  if (fromLedger !== null && !isLedger(fromLedger)) return null
  const shown = { name: tidy(name), note: tidy(note) }
  if (!shown.name || lengthOf(shown.name) > MAX_NAME || lengthOf(shown.note) > MAX_NOTE) return null
  return { ...stands, id, address: addressOf(stands, id), ...shown, asset, amount: units, madeAt, fromLedger }
}

/** The good entries of a written list, each number once. */
function entriesFrom(wallet: string, raw: unknown[]): DepositAddress[] {
  const byId = new Map<string, DepositAddress>()
  for (const one of raw) {
    const entry = entryFrom(wallet, one)
    if (entry && !byId.has(entry.id)) byId.set(entry.id, entry)
  }
  return [...byId.values()]
}

/** The list in `text`, or null when it is not one this version can read. */
function listIn(text: string | null): unknown[] | null {
  try {
    const { version, addresses } = JSON.parse(text ?? '') as { version?: unknown; addresses?: unknown }
    return (version === VERSION || version === WITH_KINDS) && Array.isArray(addresses) ? addresses : null
  } catch {
    return null
  }
}

/** The addresses `wallet` (C…) handed out on this network, newest first. Never throws: with blocked storage there are none. */
export function depositAddresses(wallet: string): DepositAddress[] {
  if (!StrKey.isValidContract(wallet)) return []
  return entriesFrom(wallet, listIn(readKept('addresses', wallet)) ?? [])
}

function save(wallet: string, list: DepositAddress[]): ChangedList {
  const before = readKept('addresses', wallet)
  if (before !== null && listIn(before) === null) putAside('addresses', wallet)
  return { list, kept: keep('addresses', wallet, JSON.stringify({ version: versionOf(list), addresses: list.map(written) })) }
}

export interface NewAddress {
  name: string
  asset?: DepositAsset | null
  /** As typed: "12.5". Empty for any amount. */
  amount?: string
  note?: string
  /** The network's last ledger (latestLedger in lib/muxedDeposits.ts), or null when it could not be read. */
  fromLedger: number | null
  /**
   * The spending account (G…) that it stands on, when lib/depositKind.ts says so.
   * Left out, it stands on the wallet's own contract. Whoever makes one makes sure
   * first that this browser has the key of the account, and that it can take what
   * is asked for (components/deposit/NewAddress.tsx).
   */
  account?: string
}

/** The field of the form that a refusal is about, when it is about one. */
export type RefusedField = 'name' | 'amount' | 'note'
export type Made = ({ ok: true; made: DepositAddress } & ChangedList) | (Refused & { field?: RefusedField })

/**
 * Makes an address of `wallet`, the wallet's own C… address and never a typed
 * one, and puts it on the list. Needs no network: the address works at once.
 */
export function makeDepositAddress(wallet: string, wanted: NewAddress): Made {
  const refuse = (reason: string, field?: RefusedField) => ({ ok: false as const, reason, field })
  if (!depositsAreOpen()) return refuse('Deposit addresses work on the test network for now.')
  if (!StrKey.isValidContract(wallet)) return refuse('Open your wallet first. An address is made from your own wallet’s address.')
  const stands: StandsOn = wanted.account === undefined ? { kind: 'contract', on: wallet } : { kind: 'account', on: wanted.account }
  if (stands.kind === 'account' ? !StrKey.isValidEd25519PublicKey(stands.on) : !contractAddressesWork(getNetworkName())) {
    return refuse('Veil does not know your spending account yet. Open Home first, then come back.')
  }
  const name = tidy(wanted.name)
  if (!name) return refuse('Give it a name, so that you know who paid.', 'name')
  if (lengthOf(name) > MAX_NAME) return refuse(`Use at most ${MAX_NAME} characters for the name.`, 'name')
  const note = tidy(wanted.note ?? '')
  if (lengthOf(note) > MAX_NOTE) return refuse(`Use at most ${MAX_NOTE} characters for the note.`, 'note')
  const asset = wanted.asset ?? null
  if (asset !== null && !isDepositAsset(asset, getNetworkName())) return refuse(`${String(asset)} cannot be asked for on this network.`)
  const typed = wanted.amount?.trim() ?? ''
  const amount = typed ? readAmount(typed) : null
  if (typed && amount === null) return refuse('Write the amount in numbers, like 12.5, with at most 7 decimals.', 'amount')
  if (amount !== null && asset === null) return refuse('Choose what the amount is in, or leave the amount empty.')

  const list = depositAddresses(wallet)
  let id = randomId()
  while (list.some((entry) => entry.id === id)) id = randomId()
  const made: DepositAddress = {
    ...stands,
    id,
    address: addressOf(stands, id),
    name,
    note,
    asset,
    amount,
    madeAt: Date.now(),
    fromLedger: isLedger(wanted.fromLedger) ? wanted.fromLedger : null,
  }
  return { ok: true, made, ...save(wallet, [made, ...list]) }
}

/** Gives an address another name. What it asks for cannot change: its link may be with the payer already. */
export function renameDepositAddress(wallet: string, id: string, name: string): ({ ok: true } & ChangedList) | Refused {
  const tidied = tidy(name)
  if (!tidied) return { ok: false, reason: 'Give it a name, so that you know who paid.' }
  if (lengthOf(tidied) > MAX_NAME) return { ok: false, reason: `Use at most ${MAX_NAME} characters for the name.` }
  const list = depositAddresses(wallet).map((entry) => (entry.id === id ? { ...entry, name: tidied } : entry))
  return { ok: true, ...save(wallet, list) }
}

/** Takes an address off the list. It can still be paid, and the money still comes to the wallet. */
export function takeOffDepositAddress(wallet: string, id: string): ChangedList {
  return save(wallet, depositAddresses(wallet).filter((entry) => entry.id !== id))
}

// ── The pay link ───────────────────────────────────────────────────────────

/**
 * The link that shows a payer what to pay: /pay/W…?n=testnet&asset=USDC&amount=12.5&for=…&from=…,
 * or /pay/M…. `n` is there because the address does not say which network it is for, and
 * `from` so that the page looks no further back than it must. The owner's own
 * name for it is not in it.
 */
export function payLink(entry: DepositAddress, origin: string): string {
  return `${origin}/pay/${entry.address}?${payQuery({ ...entry, network: getNetworkName() })}`
}

/** What readPayLink reads, written: for a pay link, and for Send (lib/depositToPay.ts). */
export function payQuery({ network, asset, amount, note, fromLedger }: Pick<PayRequest, 'network' | 'asset' | 'amount' | 'note' | 'fromLedger'>): URLSearchParams {
  const query = new URLSearchParams({ n: network })
  if (asset) query.set('asset', asset)
  if (amount !== null) query.set('amount', formatUnits(amount))
  if (note) query.set('for', note)
  if (fromLedger !== null) query.set('from', String(fromLedger))
  return query
}

export interface PayRequest extends AskedFor {
  ok: true
  network: VeilNetworkName
  /** The address to pay, W… or M…, and what is in it. */
  address: string
  /** Left out, it is on a contract. */
  kind?: AddressKind
  /** What it stands on: the contract (C…), or the spending account (G…) when `kind` is 'account'. */
  contract: string
  id: string
  /** The owner's words, for the payer. Empty when there are none, or when they were dropped. */
  note: string
  /** True when the link had a note that is too long or not plain text. It is not shown. */
  noteDropped: boolean
  fromLedger: number | null
}

/** All that a pay link says, by name. */
const LINK_NAMES = ['n', 'asset', 'amount', 'for', 'from']

/**
 * Reads a pay link's address and query, which anybody can write. What decides
 * where the money goes or how much is refused when it is not exactly right:
 * the address, the network, the asset, the amount. A note or a ledger that is not
 * right is left out.
 */
export function readPayLink(address: string, query: URLSearchParams | string): PayRequest | Refused {
  const refuse = (reason: string): Refused => ({ ok: false, reason })
  const params = typeof query === 'string' ? new URLSearchParams(query) : query

  const account = decodeSpendingAddress(address)
  const contract = decodeMuxedContract(address)
  const muxed = account ? { on: account.account, id: account.id } : contract && { on: contract.contract, id: contract.id.toString() }
  if (!muxed || muxed.id === '0') return refuse('The address in this link is not right. Ask for the link again.')

  // A name that was damaged on the way ("&amp;amount=5", "Amount=5") would be left out, and the payer not told what was asked for.
  if ([...params.keys()].some((name) => !LINK_NAMES.includes(name) && LINK_NAMES.includes(name.toLowerCase().replace(/^(amp;)+/, '')))) {
    return refuse('This link is not right. Ask for it again.')
  }
  // Said twice, a thing could be read one way here and another way elsewhere.
  if (LINK_NAMES.some((name) => params.getAll(name).length > 1)) {
    return refuse('This link says the same thing twice. Ask for it again.')
  }

  const network = params.get('n')
  if (network === null) return refuse('This link does not say which network it is for. Ask for it again.')
  if (network !== 'testnet' && network !== 'mainnet') return refuse('This link is for a network that Veil does not know.')
  if (!depositsAreOpen(network)) return refuse('Deposit addresses work on the test network for now, and this link is for mainnet. Do not pay it.')
  if (!account && !contractAddressesWork(network)) {
    return refuse('A deposit address that starts with W works on the test network only, and this link is for mainnet. Do not pay it. Ask for a new link.')
  }

  const asset = params.get('asset')
  if (asset !== null && !isDepositAsset(asset, network)) return refuse('This link asks for an asset that Veil does not know. Do not pay it.')

  const typed = params.get('amount')
  const amount = typed === null ? null : readAmount(typed)
  if (typed !== null && amount === null) return refuse('The amount in this link is not right. Ask for the link again.')
  if (amount !== null && asset === null) return refuse('This link has an amount but does not say of what. Ask for it again.')

  const words = params.get('for') ?? ''
  const noteFits = tidy(words) === words && lengthOf(words) <= MAX_NOTE
  const from = params.get('from')
  const ledger = from !== null && /^[1-9]\d{0,9}$/.test(from) ? Number(from) : null
  return {
    ok: true,
    network,
    address,
    ...(account && { kind: 'account' as const }),
    contract: muxed.on,
    id: muxed.id,
    asset,
    amount,
    note: noteFits ? words : '',
    noteDropped: !noteFits,
    fromLedger: isLedger(ledger) ? ledger : null,
  }
}

// ── The list in a file ─────────────────────────────────────────────────────

const FILE_KIND = 'veil-deposit-addresses'
/** Far more than any list needs. A larger file is not one of ours. */
const MAX_FILE = 5_000_000

/** The list as a file to save: its name and its text. It holds names and numbers, and no key. */
export function depositListFile(wallet: string): { name: string; text: string } {
  const network = getNetworkName()
  const list = depositAddresses(wallet)
  return {
    name: `veil-deposit-addresses-${network}-${wallet.slice(0, 4)}${wallet.slice(-4)}.json`,
    text: JSON.stringify({ kind: FILE_KIND, version: versionOf(list), network, wallet, savedAt: new Date().toISOString(), addresses: list.map(written) }, null, 2),
  }
}

export type ReadBack =
  | ({
      ok: true
      /** How many were missing here and are on the list now. */
      added: number
      /** How many were here already, and stay as they are here. */
      already: number
      /** How many in the file could not be read. */
      unreadable: number
    } & ChangedList)
  | Refused

/** Adds what a saved file has and this list does not. Nothing that is here is changed. */
export function readDepositListFile(wallet: string, text: string): ReadBack {
  const refuse = (reason: string): Refused => ({ ok: false, reason })
  const notOne = 'This is not a list of deposit addresses that Veil saved.'
  if (!StrKey.isValidContract(wallet)) return refuse('Open your wallet first.')
  if (text.length > MAX_FILE) return refuse(notOne)
  let file: Record<string, unknown>
  try {
    file = (JSON.parse(text.replace(/^\uFEFF/, '')) ?? {}) as Record<string, unknown>
  } catch {
    return refuse(notOne)
  }
  if (file.kind !== FILE_KIND || !Array.isArray(file.addresses)) return refuse(notOne)
  if (file.version !== VERSION && file.version !== WITH_KINDS) return refuse('A newer Veil saved this list. Load this page again, then try once more.')
  if (file.network !== getNetworkName()) {
    return refuse(`This list is for ${file.network === 'mainnet' ? 'mainnet' : 'the test network'}, and your wallet is on ${getNetworkName() === 'mainnet' ? 'mainnet' : 'the test network'} now.`)
  }
  if (file.wallet !== wallet) return refuse('This list belongs to another wallet. Its addresses do not pay this one.')

  const here = depositAddresses(wallet)
  const known = new Set(here.map((entry) => entry.id))
  const inFile = entriesFrom(wallet, file.addresses)
  const missing = inFile.filter((entry) => !known.has(entry.id))
  const counts = { added: missing.length, already: inFile.length - missing.length, unreadable: file.addresses.length - inFile.length }
  const list = [...here, ...missing].sort((a, b) => b.madeAt - a.madeAt)
  return { ok: true, ...counts, ...save(wallet, list) }
}
