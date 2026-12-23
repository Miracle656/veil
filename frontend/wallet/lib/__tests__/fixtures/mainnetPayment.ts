/** A stand-in for mainnet's RPC when a deposit address is paid there: it asks and answers as payDepositAddress does. Nothing here reaches a network. */
import { Networks, xdr } from '@stellar/stellar-sdk'

import { androidSettings, contractAt, instanceKey, websiteSettings } from './mainnetWallet'
import { accountEntry, json, simulateTransfer } from './testnetPayment'

export interface Mainnet {
  passphrase: string
  /** What is at the address of the wallet that is paid. 'silent': the network does not say. */
  payee: 'website' | 'android' | 'nothing' | 'other code' | 'silent'
  account: boolean
  stroops: string
  /** What 99 of 100 contract calls bid. Null: the network does not say. */
  p99: string | null
  resourceFee: string
  refusal: string | null
  /** Changes what the simulation gives back before it is used. */
  spoil: ((found: ReturnType<typeof simulateTransfer>) => object) | null
  sent: string | 'lost'
  looked: { status: string; latestLedgerCloseTime?: string }
  asked: string[]
  urls: Set<string>
  transactions: Buffer[]
}

export const mainnetAsItIs = (): Mainnet => ({
  passphrase: Networks.PUBLIC, payee: 'website', account: true, stroops: '100000000000', p99: '200',
  // A wallet's first payment in an asset, as it was on 23 December 2026.
  resourceFee: '443084', refusal: null, spoil: null, sent: 'PENDING', looked: { status: 'SUCCESS' }, asked: [], urls: new Set(), transactions: [],
})

/** Answers `body` for a payment to the wallet at `contract`, or undefined for a question that is not about one. */
export function mainnetAnswer(net: Mainnet, url: string, body: string, contract: string) {
  const { method, params } = JSON.parse(body)
  net.asked.push(method)
  net.urls.add(url)
  if (method === 'getNetwork') return json({ result: { passphrase: net.passphrase } })
  if (method === 'getFeeStats') return net.p99 === null ? json({}, 503) : json({ result: { sorobanInclusionFee: { p99: net.p99 } } })
  if (method === 'getLedgerEntries' && params.keys[0] === instanceKey(contract).toXDR('base64')) {
    if (net.payee === 'silent') return json({}, 503)
    if (net.payee === 'nothing') return json({ result: { entries: [] } })
    const { key, val } = contractAt(contract, net.payee === 'android' ? androidSettings() : websiteSettings(), net.payee === 'other code' ? 'ab'.repeat(32) : undefined)
    return json({ result: { entries: [{ key: key.toXDR('base64'), xdr: val.toXDR('base64') }] } })
  }
  if (method === 'getLedgerEntries') return json({ result: { entries: net.account ? [{ xdr: accountEntry(params.keys[0], net.stroops) }] : [] } })
  if (method === 'simulateTransaction') {
    if (net.refusal) return json({ result: { error: net.refusal, latestLedger: 100, events: [] } })
    const found = simulateTransfer(params.transaction)
    const data = xdr.SorobanTransactionData.fromXDR(found.transactionData, 'base64')
    data.resourceFee(xdr.Int64.fromString(net.resourceFee))
    const answer = { ...found, minResourceFee: net.resourceFee, transactionData: data.toXDR('base64') }
    return json({ result: net.spoil ? net.spoil(answer) : answer })
  }
  if (method === 'sendTransaction') {
    net.transactions.push(Buffer.from(params.transaction, 'base64'))
    if (net.sent === 'lost') throw new TypeError('Failed to fetch')
    return json({ result: { status: net.sent } })
  }
  if (method === 'getTransaction') return json({ result: net.looked })
  return undefined
}
