// Copied from frontend/wallet/lib/spendingPayment.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * A payment to an address with a number on an ordinary account (M…,
 * lib/spendingAddress.ts), made and sent by Send: one classic payment, as to a G…
 * address, with the number in its destination. Such an address can be anybody's:
 * one that Veil made, or the one an exchange gives for a deposit.
 *
 * What differs from G… is what must never go wrong. The number is what says who
 * paid, so the finished bytes are read again and compared with what was asked for
 * before they are signed. The account is looked up first, since a payment cannot
 * open one. And a payment that may still go through is written down
 * (lib/depositsPaid.ts), so that it is not made twice.
 */
import { Asset, Horizon, Keypair, Operation, StrKey, Transaction, TransactionBuilder, type xdr } from '@stellar/stellar-sdk'
import { inclusionFee } from '@veil/sdk'

import { DEPOSIT_NETWORKS } from './depositNetworks'
import { ONE_IN_DOUBT, ONE_MEANWHILE, inDoubt, paidMeanwhile, rememberPaid, settlePaid } from './depositsPaid'
import { isHorizonNotFound, loadPayingAccount } from './horizonError'
import { NETWORKS, type VeilNetworkName } from './network'
import type { PlatformFee } from './platformFee'
import { spendableNativeXlm } from './reserves'
import { decodeSpendingAddress } from './spendingAddress'
import { submitClassic } from './submitClassic'
import { LOOK_LIMIT_MS, UnconfirmedTransactionError, withTimeLimit } from './txUnconfirmed'
import { applyTxDeadline } from './txValidity'
import { formatUnits, parseUnits } from './yield/units'

/** An asset by its code and its issuer, and never by the code alone. No issuer: XLM. */
export interface PaidAsset {
  code: string
  issuer: string | null
}

const MOST = 2n ** 63n - 1n

const stellarAsset = ({ code, issuer }: PaidAsset): Asset => (issuer ? new Asset(code, issuer) : Asset.native())

// ── The account that is paid ───────────────────────────────────────────────

type Balance = Horizon.HorizonApi.BalanceLine

/** What Stellar says of the account in an address. 'missing': it is not there. 'unknown': there was no answer. */
export type AccountToPay = { is: 'there'; account: string; balances: Balance[] } | { is: 'missing' } | { is: 'unknown' }

/** Looks up the account an address pays. Never throws. */
export async function accountToPay(network: VeilNetworkName, account: string, server = new Horizon.Server(NETWORKS[network].horizonUrl)): Promise<AccountToPay> {
  try {
    const { balances } = await withTimeLimit(server.loadAccount(account), LOOK_LIMIT_MS)
    return { is: 'there', account, balances }
  } catch (error) {
    return { is: isHorizonNotFound(error) ? 'missing' : 'unknown' }
  }
}

/**
 * Why the account cannot take `amount` of `asset`, in words, or null when nothing
 * speaks against it. A payment to a number cannot open an account: Stellar has no
 * place for the number in that.
 */
export function cannotTake(network: VeilNetworkName, to: AccountToPay, asset: PaidAsset, amount: bigint | null): string | null {
  if (to.is === 'unknown') return null
  const { realMoney } = DEPOSIT_NETWORKS[network]
  if (to.is === 'missing') {
    return `The account behind this address is not on ${realMoney ? 'Stellar' : 'the test network'} yet, so nothing can be paid to it. The person it belongs to has to open it first.`
  }
  // XLM needs nothing, and an issuer takes its own asset back.
  if (!asset.issuer || asset.issuer === to.account) return null
  const line = to.balances.find((one) => 'asset_code' in one && one.asset_code === asset.code && 'asset_issuer' in one && one.asset_issuer === asset.issuer) as
    { balance: string; limit?: string; buying_liabilities?: string; is_authorized?: boolean } | undefined
  if (!line) return `The account behind this address cannot hold ${asset.code} yet, so Stellar would refuse this payment. Choose another asset, or ask them to add ${asset.code} first.`
  if (line.is_authorized === false) return `The account behind this address is not allowed to receive ${asset.code}, so Stellar would refuse this payment.`
  const room = line.limit === undefined ? null : (parseUnits(line.limit) ?? 0n) - (parseUnits(line.balance) ?? 0n) - (parseUnits(line.buying_liabilities ?? '0') ?? 0n)
  if (amount !== null && room !== null && amount > room) return `The account behind this address cannot hold that much more ${asset.code}, so Stellar would refuse this payment.`
  return null
}

// ── The bytes ──────────────────────────────────────────────────────────────

/**
 * Veil's own fee behind a payment of `amount` in the same asset, or null when there
 * is none or the account cannot cover all of it: then the payment goes without it.
 * All of it is the payment, the fee, and the network's `bid` (in stroops) for each of
 * the two. Asked before the check, so that it shows what is signed, and once more as
 * it is signed.
 */
export function veilFeeOperation(account: Horizon.AccountResponse, amount: string, fee: PlatformFee | null | undefined, bid: string): xdr.Operation | null {
  if (!fee) return null
  const units = (text: string | undefined) => parseUnits(text ?? '0') ?? 0n
  const held = account.balances.find((b) =>
    fee.assetIssuer === null
      ? b.asset_type === 'native'
      : 'asset_code' in b && b.asset_code === fee.assetCode && 'asset_issuer' in b && b.asset_issuer === fee.assetIssuer,
  )
  // XLM is not spendable down to zero: the network locks 1 XLM for the account
  // plus 0.5 for every trustline it holds, and a transaction that would breach
  // that is rejected outright with `tx_insufficient_balance`. Comparing against
  // the raw balance is how a fee nobody asked for kills the payment they did.
  // Issued assets have no reserve, so for those the balance is the balance.
  // What open offers would sell cannot be spent either.
  const xlm = units(spendableNativeXlm(account))
  const network = BigInt(bid) * 2n
  const both = units(amount) + units(fee.amount)
  const issued = held ? units(held.balance) - units((held as { selling_liabilities?: string }).selling_liabilities) : 0n
  if (fee.assetIssuer === null ? xlm < both + network : issued < both || xlm < network) return null
  return Operation.payment({
    destination: fee.destination,
    asset: stellarAsset({ code: fee.assetCode, issuer: fee.assetIssuer }),
    amount: fee.amount,
  })
}

/** What was asked for, and by whom: what the finished bytes are compared with. */
export interface AskedPayment {
  network: VeilNetworkName
  /** The address to pay, M…. */
  address: string
  asset: PaidAsset
  /** In smallest units (7 decimals). */
  amount: bigint
  /** The account that pays, G…. */
  payer: string
  /** The number the account's next transaction has. */
  sequence: string
  /** The bid for each operation, in stroops. */
  bid: string
  /** Veil's own fee, when it is in there. */
  veilFee: PlatformFee | null
}

/**
 * `envelope`, read again from its bytes, ready to be signed. Throws unless it is
 * one payment of exactly what was asked, to that account with that number, by
 * that account, with nothing beside it but the fee that was shown.
 */
export function checkedPayment(envelope: string, { network, address, asset, amount, payer, sequence, bid, veilFee }: AskedPayment): Transaction {
  const pays = (op: Operation | undefined, destination: string, what: PaidAsset, units: bigint | null) =>
    op?.type === 'payment' && op.source === undefined && op.destination === destination
    && op.asset.equals(stellarAsset(what)) && parseUnits(op.amount) === units
  const isIt = (tx: Transaction) => {
    const to = decodeSpendingAddress(address)
    if (!to || amount <= 0n) return false
    if (tx.source !== payer || tx.sequence !== sequence || tx.memo.type !== 'none') return false
    if (tx.timeBounds?.minTime !== '0' || !(Number(tx.timeBounds.maxTime) > 0)) return false
    const count = veilFee ? 2 : 1
    if (tx.operations.length !== count || tx.fee !== String(Number(bid) * count)) return false
    if (!pays(tx.operations[0], address, asset, amount)) return false
    if (veilFee && !pays(tx.operations[1], veilFee.destination, { code: veilFee.assetCode, issuer: veilFee.assetIssuer }, parseUnits(veilFee.amount))) return false
    // And from the bytes themselves, not from the address the SDK makes of them.
    const muxed = tx.toEnvelope().v1().tx().operations()[0].body().paymentOp().destination()
    return muxed.switch().name === 'keyTypeMuxedEd25519'
      && muxed.med25519().id().toString() === to.id
      && StrKey.encodeEd25519PublicKey(muxed.med25519().ed25519()) === to.account
  }
  try {
    const tx = new Transaction(envelope, DEPOSIT_NETWORKS[network].passphrase)
    if (isIt(tx)) return tx
  } catch {
    // Not a shape that is made here.
  }
  throw new Error('The payment that was made is not the one you asked for, so it was not signed. Nothing was paid.')
}

// ── The payment ────────────────────────────────────────────────────────────

export interface SpendingPayment {
  /** The network it is made on, as it stood on the review. */
  network: VeilNetworkName
  /** The address to pay, M…. */
  address: string
  asset: PaidAsset
  /** In smallest units (7 decimals). */
  amount: bigint
  /** The account that pays, and signs. The passkey was asked for before this. */
  key: Keypair
  /** Veil's own fee as it was shown, or null. */
  veilFee: PlatformFee | null
  /** The hashes of the payments to this address that had gone through when this one was approved. */
  known: readonly string[]
  /** Told the hash just before it is sent: from then on it may go through. */
  onSending: (hash: string) => void
}

/**
 * Pays an M… address from the spending account, once. Resolves with the hash when
 * it is in a ledger. Throws an UnconfirmedTransactionError when it may still go
 * through, and otherwise what a person can read, or Horizon's own error.
 */
export async function paySpendingAddress({ network, address, asset, amount, key, veilFee, known, onSending }: SpendingPayment): Promise<string> {
  const { passphrase, name } = DEPOSIT_NETWORKS[network]
  const to = decodeSpendingAddress(address)
  if (!to) throw new Error('This address is not right. Nothing was paid.')
  if (NETWORKS[network].networkPassphrase !== passphrase) throw new Error('Veil is set to another network than this payment is for. Nothing was paid.')
  if (amount <= 0n || amount > MOST) throw new Error('This amount cannot be paid. Nothing was paid.')
  const payer = key.publicKey()

  const server = new Horizon.Server(NETWORKS[network].horizonUrl)
  const [account, payee] = await Promise.all([
    loadPayingAccount(() => server.loadAccount(payer)),
    accountToPay(network, to.account, server),
  ])
  if (payee.is === 'unknown') throw new Error(`${name} did not say whether this address can be paid. Nothing was paid. Try again in a moment.`)
  const why = cannotTake(network, payee, asset, amount)
  if (why) throw new Error(`${why} Nothing was paid.`)

  const bid = inclusionFee(network)
  const sequence = (BigInt(account.sequenceNumber()) + 1n).toString()
  const builder = new TransactionBuilder(account, { fee: bid, networkPassphrase: passphrase })
    .addOperation(Operation.payment({ destination: address, asset: stellarAsset(asset), amount: formatUnits(amount) }))
  const fee = veilFeeOperation(account, formatUnits(amount), veilFee, bid)
  if (fee) builder.addOperation(fee)
  await applyTxDeadline(builder, server)
  const tx = checkedPayment(builder.build().toXDR(), { network, address, asset, amount, payer, sequence, bid, veilFee: fee ? veilFee : null })
  tx.sign(key)

  let sent: string | null = null
  try {
    const hash = await submitClassic(server, tx, (itsHash) => {
      // The last thing before it goes: another tab may have sent one since this one was opened.
      if (inDoubt(address, network)) throw new Error(ONE_IN_DOUBT)
      if (paidMeanwhile(address, network, known)) throw new Error(ONE_MEANWHILE)
      rememberPaid({ network, address, asset: asset.code, amount, hash: itsHash, until: Number(tx.timeBounds!.maxTime) })
      sent = itsHash
      onSending(itsHash)
    })
    settlePaid(hash, 'landed')
    return hash
  } catch (error) {
    if (sent && !(error instanceof UnconfirmedTransactionError)) settlePaid(sent, 'gone')
    throw error
  }
}
