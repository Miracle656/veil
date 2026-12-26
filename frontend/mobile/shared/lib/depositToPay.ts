// Copied from frontend/wallet/lib/depositToPay.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * An address with a number in it, as Send is given one: typed, pasted or scanned,
 * bare or in its whole pay link, or handed over in Send's own address by another
 * page. W… is a number on a wallet's contract and M… one on an ordinary account.
 *
 * A bare M… can be anybody's, an exchange's too, and is paid like any address, on
 * both networks. A bare W… and every pay link are Veil's deposit addresses, and
 * work where those are open (depositsAreOpen).
 *
 * All of it is anybody's to write. Where the money goes, how much and of what is
 * read by readPayLink (lib/depositAddresses.ts), which refuses what is not exactly
 * right. Reading changes nothing: Send fills in a request that is good, or none.
 */
import { decodeMuxedContract } from '@veil/muxed-contract'

import { depositAssets, depositsAreOpen, payQuery, readAmount, readPayLink, type DepositAsset, type PayRequest, type Refused } from './depositAddresses'
import { contractAddressesWork } from './depositKind'
import { getNetworkName, type VeilNetworkName } from './network'
import { decodeSpendingAddress, looksLikeSpendingAddress } from './spendingAddress'
import { formatUnits } from './yield/units'

/** Said wherever somebody would pay a deposit address from mainnet, while those are closed there (lib/depositsOpen.ts). */
export const DEPOSITS_CLOSED = 'Deposit addresses work on the test network for now, so this one cannot be paid from mainnet.'

/** Said on mainnet of the kind that is not for real money (lib/depositKind.ts). */
export const CONTRACT_KIND_CLOSED = 'A deposit address that starts with W works on the test network only, so this one cannot be paid from mainnet. Ask for a new link.'

const NOT_WHOLE = 'This deposit address is not right. Copy the whole of it again, or ask for its link.'
const NOT_WHOLE_M = 'This address is not right. Copy the whole of it again.'

/** Whom an address with a number in it pays, read from the address itself and from nothing beside it. */
export type PaidBehind =
  | { kind: 'contract'; /** The wallet's contract, C…. */ is: string; id: string }
  | { kind: 'account'; /** The account, G…. */ is: string; id: string }

/** Null for an address that is not right, or that has no number in it. */
export function behindAddress(address: string): PaidBehind | null {
  const account = decodeSpendingAddress(address)
  if (account) return { kind: 'account', is: account.account, id: account.id }
  const wallet = decodeMuxedContract(address)
  return wallet && { kind: 'contract', is: wallet.contract, id: wallet.id.toString() }
}

/** What was asked for. `network` can be another one than the wallet is on: then it is not to be filled in. */
export interface DepositRequest extends PayRequest {
  /** What is still to come of the amount, when some of it was paid. */
  rest?: bigint
  /** It can be paid in its asset alone, as the page that hands it over is priced in it. */
  locked?: true
}

const refuse = (reason: string): Refused => ({ ok: false, reason })

/** A bare address says nothing of a network, an asset or an amount: it is taken for the wallet's own network. */
export function readDepositAddress(text: string, network: VeilNetworkName = getNetworkName()): DepositRequest | Refused | null {
  if (looksLikeSpendingAddress(text)) {
    const to = decodeSpendingAddress(text)
    return to ? { ...bare(text, network, to.account, to.id), kind: 'account' } : refuse(NOT_WHOLE_M)
  }
  // Its first letter and its length tell it from every other address, and one that is still being typed is not refused.
  if (!/^W[A-Z2-7]*$/.test(text) || text.length < 69) return null
  const muxed = decodeMuxedContract(text)
  if (!muxed || muxed.id === 0n) return refuse(NOT_WHOLE)
  if (!depositsAreOpen(network)) return refuse(DEPOSITS_CLOSED)
  if (!contractAddressesWork(network)) return refuse(CONTRACT_KIND_CLOSED)
  return bare(text, network, muxed.contract, muxed.id.toString())
}

const bare = (address: string, network: VeilNetworkName, contract: string, id: string): DepositRequest =>
  ({ ok: true, network, address, contract, id, asset: null, amount: null, note: '', noteDropped: false, fromLedger: null })

/** The pay link in `text`, which can have other words around it, as a chat sends it. Null when there is none. */
export function readDepositLink(text: string): DepositRequest | Refused | null {
  const links = text.split(/\s+/).filter((word) => /^(https?:\/\/)?[^/?#]+\/pay\//i.test(word))
  if (links.length === 0) return null
  if (new Set(links).size > 1) return refuse('There is more than one link here. Paste one of them.')
  let link: URL
  try {
    link = new URL(/^https?:/i.test(links[0]) ? links[0] : `https://${links[0]}`)
  } catch {
    return refuse('This link is not right. Ask for it again.')
  }
  // Which site it is on does not matter: the address in it says who is paid.
  return readPayLink(link.pathname.slice('/pay/'.length).replace(/\/$/, ''), link.searchParams)
}

/** Whatever of the two `text` is, or null for anything else. */
export const readDeposit = (text: string, network?: VeilNetworkName): DepositRequest | Refused | null =>
  readDepositLink(text) ?? readDepositAddress(text.trim(), network)

// ── Handed over in Send's own address ──────────────────────────────────────

/** Send with `request` filled in: /send?to=W…&n=testnet&asset=XLM&amount=5&for=…&from=…, and &rest=2 when 3 of the 5 came in. */
export function sendPath(request: DepositRequest): string {
  const query = new URLSearchParams([['to', request.address], ...payQuery(request)])
  if (request.rest !== undefined) query.set('rest', formatUnits(request.rest))
  if (request.locked) query.set('lock', 'asset')
  return `/send?${query}`
}

/** The page that shows whether `request` was paid. */
export const payPath = (request: DepositRequest): string => `/pay/${request.address}?${payQuery(request)}`

/**
 * What Send was opened with, when that is a deposit address. Null when it is not: an
 * M… address that comes without a network is not from a pay link, and is filled in
 * as any other address is.
 */
export function readHandOver(query: URLSearchParams, network: VeilNetworkName = getNetworkName()): DepositRequest | Refused | null {
  const to = query.get('to')
  if (!to?.startsWith('W') && !(to?.startsWith('M') && query.has('n'))) return null
  if (['to', 'issuer', 'rest', 'lock'].some((name) => query.getAll(name).length > 1)) return refuse('This link says the same thing twice. Ask for it again.')
  const params = new URLSearchParams(query)
  if (!params.has('n')) {
    if (!depositsAreOpen(network)) return refuse(DEPOSITS_CLOSED)
    params.set('n', network)
  }
  const request = readPayLink(to, params)
  if (!request.ok) return request
  const issuer = query.get('issuer')
  // The other pages that open Send name the issuer as well. It must be the one that is paid.
  if (issuer !== null && (!request.asset || issuerOf(request.asset, request.network) !== issuer)) {
    return refuse('This link asks for an asset that Veil does not know. Do not pay it.')
  }
  const handed: DepositRequest = query.get('lock') === 'asset' && request.asset ? { ...request, locked: true } : request
  const typed = query.get('rest')
  if (typed === null) return handed
  const rest = readAmount(typed)
  if (rest === null || request.amount === null || rest >= request.amount) {
    return refuse('The amount in this link is not right. Ask for the link again.')
  }
  return { ...handed, rest }
}

// ── What it is paid with ──────────────────────────────────────────────────

/** The amount to fill in: what is still to come, or all that was asked for. Null for any. */
export const toPay = ({ amount, rest }: DepositRequest): bigint | null => rest ?? amount

/** Who issues `asset`, or null for XLM. */
export const issuerOf = (asset: DepositAsset, network: VeilNetworkName = getNetworkName()): string | null =>
  depositAssets(network).find((one) => one.code === asset)?.event.split(':')[1] ?? null

/** The asset by its code and its issuer, when the owner of an address would see it come in. Another one with the same code is not it. */
export const asDepositAsset = ({ code, issuer }: { code: string; issuer: string | null }, network: VeilNetworkName = getNetworkName()): DepositAsset | null =>
  depositAssets(network).find((one) => one.event === (issuer ? `${code}:${issuer}` : code === 'XLM' ? 'native' : ''))?.code ?? null
