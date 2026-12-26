// Copied from frontend/wallet/lib/moneyLink.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * A money link: an account of its own on Stellar, whose secret key is made of the
 * code in the link (lib/linkCode.ts). It holds the money and some XLM. Whoever has
 * the link empties the account into their own and closes it, in one transaction
 * that they send themselves. No server takes part, and nobody else's XLM.
 *
 * This file makes and signs the transactions, for the website and the app
 * alike. It asks Stellar nothing and keeps nothing: lib/claimMoney.ts does the
 * first, and lib/claimLink.ts reads a link.
 *
 * The XLM beside the money opens an account for somebody who has none: 1.5 stay
 * in the new account and 1.5 in the link's until it is closed, and the fee
 * comes on top.
 */
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { Account, Asset, Keypair, Operation, StrKey, TransactionBuilder, type Transaction, type xdr } from '@stellar/stellar-sdk'

import { linkText, makeCode, seedOf } from './linkCode'
import type { VeilNetworkName } from './network'

/** What is put in beside the money, in stroops: 1.5 XLM for a link of XLM, 3.5 for a coin. */
export const START = { XLM: 15_000_000n, other: 35_000_000n } as const
/**
 * The same for somebody who has an account already: 0.6 XLM, for the fee and for
 * turning the coin on. What the link's account must keep is then kept by the
 * sender's, which gets it back when the link is taken.
 */
export const START_FOR_WALLET = 6_000_000n

/** As much of Horizon's record of an account as is needed here. */
export interface LinkAccount {
  account_id: string
  sequence: string
  subentry_count: number
  num_sponsoring?: number
  num_sponsored?: number
  home_domain?: string
  balances: {
    asset_type: string
    asset_code?: string
    asset_issuer?: string
    balance: string
    limit?: string
    buying_liabilities?: string
    selling_liabilities?: string
    is_authorized?: boolean
  }[]
  signers: { key: string; weight: number; /** Who keeps the reserve for it, when it is not the account itself. */ sponsor?: string }[]
}

/** Money waiting on the ledger for the link's key: what links of the older kind are. */
export interface OldBalance {
  /** The balance's id, 72 hex digits. */
  id: string
  asset: Asset
  amount: bigint
}

/** An amount as Horizon writes it, in smallest units. */
export function amountUnits(amount: string): bigint {
  const [whole, fraction = ''] = amount.split('.')
  return BigInt(whole) * 10_000_000n + BigInt(fraction.padEnd(7, '0').slice(0, 7))
}
const amountText = (units: bigint) => `${units / 10_000_000n}.${String(units % 10_000_000n).padStart(7, '0')}`
const most = (...each: bigint[]) => each.reduce((one, other) => (other > one ? other : one))

// ── Its key, and how its sender finds it again ─────────────────────────────

const utf8 = (text: string) => new Uint8Array(Buffer.from(text, 'utf8'))

/**
 * The 16 bytes that a link stands for, made of the sender's spending key and the
 * number of the transaction that makes the link. So they are written down nowhere,
 * the sender can show the same link again on any phone, and one number is never two
 * links.
 */
const secretOf = (spending: Keypair, network: VeilNetworkName, sequence: string) =>
  hkdf(sha256, new Uint8Array(spending.rawSecretKey()), utf8('veil:link:salt:v1'), utf8(`veil:link:code:v1:${network}:${sequence}`), 16)

/** The code that stands in the link. Whoever has it has the money. */
export const linkCode = (spending: Keypair, network: VeilNetworkName, sequence: string): string =>
  makeCode(secretOf(spending, network, sequence), network, sha256)

/** The key of the link's account, which the code leads to. */
export const linkKey = (spending: Keypair, network: VeilNetworkName, sequence: string): Keypair =>
  Keypair.fromRawEd25519Seed(Buffer.from(seedOf(secretOf(spending, network, sequence), network, sha256)))

const HOME = '.useveilapp.xyz'

/** The number as the link's account carries it, in its home domain: a note for the sender's own Veil, and no address that answers. */
export const markOf = (sequence: string): string => `${BigInt(sequence).toString(36)}${HOME}`

/** The number in such a note, or null when it is none. */
export function sequenceOf(mark: string | null | undefined): string | null {
  if (!mark || !/^[0-9a-z]{1,13}\.useveilapp\.xyz$/.test(mark)) return null
  return [...mark.slice(0, -HOME.length)].reduce((sum, digit) => sum * 36n + BigInt(parseInt(digit, 36)), 0n).toString()
}

// ── Making one ─────────────────────────────────────────────────────────────

/** The transaction that makes a link, signed. `account` is the sender's spending account as it is now. */
export function makeTx({ account, spending, network, passphrase, asset, amount, forNew = true, fee, until }: {
  account: Pick<LinkAccount, 'account_id' | 'sequence'>
  spending: Keypair
  network: VeilNetworkName
  passphrase: string
  asset: Asset
  amount: bigint
  /** Somebody with no account can take it. When false, only somebody who has one. */
  forNew?: boolean
  /** The bid for each operation, in stroops. */
  fee: string
  /** The last moment it is good for, in Unix seconds. */
  until: number
}): { tx: Transaction; link: Keypair; code: string } {
  const sequence = (BigInt(account.sequence) + 1n).toString()
  const link = linkKey(spending, network, sequence)
  const source = link.publicKey()
  const native = asset.isNative()
  const start = forNew ? START[native ? 'XLM' : 'other'] : START_FOR_WALLET
  const builder = new TransactionBuilder(new Account(account.account_id, account.sequence), { fee, networkPassphrase: passphrase })
  if (!forNew) builder.addOperation(Operation.beginSponsoringFutureReserves({ sponsoredId: source }))
  builder.addOperation(Operation.createAccount({ destination: source, startingBalance: amountText(native ? start + amount : start) }))
  if (!native) {
    builder
      .addOperation(Operation.changeTrust({ asset, source }))
      .addOperation(Operation.payment({ destination: source, asset, amount: amountText(amount) }))
  }
  // The sender signs for the link's account too, so they can take it back at any time.
  builder.addOperation(Operation.setOptions({ source, signer: { ed25519PublicKey: spending.publicKey(), weight: 1 }, homeDomain: markOf(sequence) }))
  if (!forNew) builder.addOperation(Operation.endSponsoringFutureReserves({ source }))
  const tx = builder.setTimebounds(0, until).build()
  tx.sign(spending, link)
  return { tx, link, code: linkCode(spending, network, sequence) }
}

// ── Taking one ─────────────────────────────────────────────────────────────

const nativeOf = (account: LinkAccount) => account.balances.find(({ asset_type }) => asset_type === 'native')!
const lineOf = (account: LinkAccount, asset: Asset) =>
  account.balances.find((one) => one.asset_code === asset.getCode() && one.asset_issuer === asset.getIssuer())
/** What must stay in an account, with `more` things in it than now. */
const locked = (account: LinkAccount, base: bigint, more = 0) =>
  BigInt(2 + account.subentry_count + (account.num_sponsoring ?? 0) - (account.num_sponsored ?? 0) + more) * base

/** A signer as an operation names it, by the first letter of its key: another account, a hash, a transaction, or a payload. */
function signerOf(key: string) {
  if (key.startsWith('X')) return { sha256Hash: StrKey.decodeSha256Hash(key) }
  if (key.startsWith('T')) return { preAuthTx: StrKey.decodePreAuthTx(key) }
  return key.startsWith('P') ? { ed25519SignedPayload: key } : { ed25519PublicKey: key }
}

/** What is on a link's account: its XLM, and its coin when it has just the one. */
export function contentOf(link: LinkAccount): { xlm: bigint; coin: { asset: Asset; amount: bigint } | null; coins: number } {
  const others = link.balances.filter(({ asset_type }) => asset_type !== 'native')
  const [one] = others
  return {
    xlm: amountUnits(nativeOf(link).balance),
    coin: others.length === 1 && one.asset_code && one.asset_issuer ? { asset: new Asset(one.asset_code, one.asset_issuer), amount: amountUnits(one.balance) } : null,
    coins: others.length,
  }
}

/** Why a link cannot be taken into an account: the XLM in it does not reach, or the coin's issuer has closed the account. */
export class CannotTake extends Error {
  constructor(readonly code: 'too-little' | 'closed-to-you', /** The XLM that is missing, in stroops. */ readonly short = 0n) {
    super(code)
    this.name = 'CannotTake'
  }
}

/**
 * One transaction that empties a link's account into `to` and closes it. Its
 * source is the link's account, which pays the fee: of two people only one can
 * be first, and the other pays nothing. Throws CannotTake for what Stellar would
 * refuse, so that nobody is asked for their passkey for it. Not signed yet.
 */
export function takeTx({ link, taker, to, base, feeEach, passphrase, until, old = null }: {
  link: LinkAccount
  /** The account `to` as it is now, or null when it is not open. */
  taker: LinkAccount | null
  to: string
  /** What Stellar keeps locked for each thing in an account, in stroops. */
  base: bigint
  /** The bid for each operation, in stroops. */
  feeEach: string
  passphrase: string
  /** The last moment it is good for, in Unix seconds. */
  until: number
  old?: OldBalance | null
}): Transaction {
  const from = link.account_id
  const content = contentOf(link)
  const asset = old?.asset ?? content.coin?.asset ?? Asset.native()
  const coin = !asset.isNative()
  const amount = old?.amount ?? content.coin?.amount ?? 0n

  const line = taker && coin ? lineOf(taker, asset) : undefined
  if (line?.is_authorized === false) throw new CannotTake('closed-to-you')
  const room = line ? amountUnits(line.limit ?? line.balance) - amountUnits(line.balance) - amountUnits(line.buying_liabilities ?? '0') : 0n

  const ops: xdr.Operation[] = []
  // First, because each other signer keeps 0.5 XLM of the link locked.
  const others = link.signers.filter(({ key }) => key !== from)
  for (const { key } of others) ops.push(Operation.setOptions({ signer: { ...signerOf(key), weight: 0 } }))
  // A balance can only be claimed onto an account that holds its coin.
  const opensCoin = old !== null && coin && !lineOf(link, asset)
  if (opensCoin) ops.push(Operation.changeTrust({ asset }))
  if (old) ops.push(Operation.claimClaimableBalance({ balanceId: old.id }))

  let gives = 0n
  if (!taker) {
    gives = base * (coin ? 3n : 2n)
    ops.push(Operation.createAccount({ destination: to, startingBalance: amountText(gives) }))
  } else if (coin && !line) {
    const has = nativeOf(taker)
    gives = most(0n, locked(taker, base, 1) + amountUnits(has.selling_liabilities ?? '0') - amountUnits(has.balance))
    if (gives > 0n) ops.push(Operation.payment({ destination: to, asset: Asset.native(), amount: amountText(gives) }))
  }
  if (coin) {
    if (!line || room < amount) ops.push(Operation.changeTrust({ asset, source: to }))
    if (amount > 0n) ops.push(Operation.payment({ destination: to, asset, amount: amountText(amount) }))
    ops.push(Operation.changeTrust({ asset, limit: '0' }))
  }
  ops.push(Operation.accountMerge({ destination: to }))

  const fee = BigInt(feeEach) * BigInt(ops.length)
  // Stellar looks at what stays when the fee is taken, and again when `gives` leaves.
  const atStart = locked(link, base) + fee
  const later = locked(link, base, (opensCoin ? 1 : 0) - others.filter(({ sponsor }) => !sponsor).length) + fee
  const claimed = old && !coin ? amount : 0n
  const short = most(atStart - content.xlm, opensCoin ? later - content.xlm : 0n, gives > 0n ? later + gives - content.xlm - claimed : 0n)
  if (short > 0n) throw new CannotTake('too-little', short)

  const builder = new TransactionBuilder(new Account(from, link.sequence), { fee: feeEach, networkPassphrase: passphrase })
  for (const op of ops) builder.addOperation(op)
  return builder.setTimebounds(0, until).build()
}

/**
 * Signs a taking with the link's key, or with none for a sender who takes the
 * link back. `spending` signs only when an operation is its own, or when it is
 * the only one who does: Stellar refuses a signature that nothing needs.
 */
export function signLink(tx: Transaction, link: Keypair | null, spending: Keypair): Transaction {
  if (link) tx.sign(link)
  if (!link || tx.operations.some(({ source }) => source === spending.publicKey())) tx.sign(spending)
  return tx
}

/** The link as it is sent: `code` as linkCode makes it, and a note. */
export const linkUrl = (code: string, network: VeilNetworkName, note = ''): string => linkText(code, network, note)
