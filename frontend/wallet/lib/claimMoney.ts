/**
 * Reading a money link's account on the ledger, and taking what is in it
 * (lib/moneyLink.ts makes the transaction). Everything goes from this browser
 * straight to Stellar: no server of Veil's takes part.
 *
 * What became of a taking is what the ledger says, never the answer alone. When
 * two people send at once, the second may get no answer at all. So after
 * anything that is not a clear yes the link's account is asked for: while it is
 * there nothing was taken, and once it is gone its last operation says into
 * which account it went.
 */
import { Account, Asset, Horizon, Keypair, Operation, TransactionBuilder, type Transaction } from '@stellar/stellar-sdk'
import { getUsdcIssuer, inclusionFee } from '@veil/sdk'

import { askHorizon } from './horizonAsk'
import { CannotTake, amountUnits, contentOf, signLink, takeTx, type LinkAccount, type OldBalance } from './moneyLink'
import { NETWORKS, type VeilNetworkName } from './network'
import { wait } from './rpcAsk'
import { SEND_LIMIT_MS, withTimeLimit } from './txUnconfirmed'
import { TX_VALID_SECONDS, applyTxDeadline } from './txValidity'

/** The two that a link can hold. Any other coin is not shown and not taken. */
export type LinkAsset = 'XLM' | 'USDC'
export interface LinkMoney {
  asset: LinkAsset
  /** In smallest units (7 decimals). */
  amount: bigint
}

export interface OpenLink extends LinkMoney {
  is: 'open'
  /** The link's own account. Null for an older link whose account was never opened. */
  link: LinkAccount | null
  /** The balance that an older link is about. */
  old: OldBalance | null
  /** The XLM that comes with a coin, in stroops. */
  beside: bigint
  /** Who made it, G…, or null when that is not known. */
  sender: string | null
}

export type Found =
  | OpenLink
  | { is: 'other-coin' }
  /** The account it went into, or null when the ledger knows of no such link. */
  | { is: 'gone'; into: string | null; sender: string | null; money: LinkMoney | null }

export interface Looked {
  found: Found
  /** The visitor's spending account, or null when it is not open. */
  taker: LinkAccount | null
  /** What Stellar keeps locked for each thing in an account, in stroops. */
  base: bigint
}

export interface WhichLink {
  network: VeilNetworkName
  /** The link's account, G…. */
  account: string
  oldId: string | null
}

// ── What the ledger says ───────────────────────────────────────────────────

const accountOn = async (network: VeilNetworkName, id: string) => (await askHorizon(network, `/accounts/${id}`)).body as unknown as LinkAccount | null

interface LedgerOperation {
  type: string
  into?: string
  to?: string
  amount?: string
  asset_type?: string
  asset_code?: string
  asset_issuer?: string
  signer_key?: string
  claimant?: string
  source_account?: string
}
/** Operations of an account or a balance. None when the ledger has never heard of it. */
async function operationsOf(network: VeilNetworkName, what: string, order: 'asc' | 'desc'): Promise<LedgerOperation[]> {
  const { body } = await askHorizon(network, `${what}/operations?order=${order}&limit=10`)
  return (body?._embedded as { records?: LedgerOperation[] } | undefined)?.records ?? []
}

const linkAsset = (network: VeilNetworkName, asset: Asset): LinkAsset | null =>
  asset.isNative() ? 'XLM' : asset.getCode() === 'USDC' && asset.getIssuer() === getUsdcIssuer(network) ? 'USDC' : null

/** Where the money of a link went whose account is closed. */
async function whereItWent({ network, account, oldId }: WhichLink): Promise<Extract<Found, { is: 'gone' }>> {
  const last = await operationsOf(network, `/accounts/${account}`, 'desc')
  const merge = last.find(({ type }) => type === 'account_merge')
  const into = merge?.into ?? null
  const paid = last.find(({ type, to, asset_type }) => type === 'payment' && to === into && asset_type !== 'native')
  const asset = paid?.asset_code && paid.asset_issuer ? linkAsset(network, new Asset(paid.asset_code, paid.asset_issuer)) : null
  const money = asset && paid?.amount ? { asset, amount: amountUnits(paid.amount) } : null

  if (oldId === null) {
    const sender = merge ? (await operationsOf(network, `/accounts/${account}`, 'asc')).find(({ type, signer_key }) => type === 'set_options' && signer_key)?.signer_key ?? null : null
    return { is: 'gone', into, sender, money }
  }
  const ofBalance = await operationsOf(network, `/claimable_balances/${oldId}`, 'desc')
  const sender = ofBalance.find(({ type }) => type === 'create_claimable_balance')?.source_account ?? null
  const claimant = ofBalance.find(({ type }) => type === 'claim_claimable_balance')?.claimant ?? null
  // Claimed by the link's own account, it went on to where that was closed into.
  return { is: 'gone', into: claimant === account ? into ?? claimant : claimant, sender, money }
}

/** The balance of an older link, or null when it is gone or is not for this link's key. */
async function balanceOf({ network, account, oldId }: WhichLink): Promise<{ old: OldBalance; sender: string | null } | null> {
  if (oldId === null) return null
  const { body } = await askHorizon(network, `/claimable_balances/${oldId}`)
  const balance = body as unknown as { asset: string; amount: string; sponsor?: string; claimants: { destination: string }[] } | null
  if (!balance?.claimants.some(({ destination }) => destination === account)) return null
  const [code, issuer] = balance.asset.split(':')
  const sender = balance.claimants.find(({ destination }) => destination !== account)?.destination ?? balance.sponsor ?? null
  return { old: { id: oldId, asset: issuer ? new Asset(code, issuer) : Asset.native(), amount: amountUnits(balance.amount) }, sender }
}

async function find(which: WhichLink): Promise<Found> {
  const { network, account } = which
  const [link, waiting] = await Promise.all([accountOn(network, account), balanceOf(which)])
  if (waiting) {
    const asset = linkAsset(network, waiting.old.asset)
    if (!asset) return { is: 'other-coin' }
    return { is: 'open', link, old: waiting.old, asset, amount: waiting.old.amount, beside: asset === 'USDC' && link ? contentOf(link).xlm : 0n, sender: waiting.sender }
  }
  if (!link) return whereItWent(which)
  const { xlm, coin, coins } = contentOf(link)
  const asset = coin && linkAsset(network, coin.asset)
  if (coins > 0 && !asset) return { is: 'other-coin' }
  const sender = link.signers.find(({ key }) => key !== account)?.key ?? null
  // A coin that is turned on with nothing in it: what there is to take is the XLM.
  return coin && asset && coin.amount > 0n
    ? { is: 'open', link, old: null, asset, amount: coin.amount, beside: xlm, sender }
    : { is: 'open', link, old: null, asset: 'XLM', amount: xlm, beside: 0n, sender }
}

/** What is in the link, and the visitor's own account `me` when they have one. Throws when Stellar does not answer. */
export async function lookUp({ me, ...which }: WhichLink & { me: string | null }): Promise<Looked> {
  const [found, taker, ledgers] = await Promise.all([
    find(which),
    me === null ? null : accountOn(which.network, me),
    askHorizon(which.network, '/ledgers?order=desc&limit=1'),
  ])
  const [ledger] = (ledgers.body?._embedded as { records?: { base_reserve_in_stroops?: number }[] } | undefined)?.records ?? []
  const base = ledger?.base_reserve_in_stroops
  if (typeof base !== 'number' || !(base > 0)) throw new Error('Horizon did not say the base reserve.')
  return { found, taker, base: BigInt(base) }
}

// ── Whether it can be taken ────────────────────────────────────────────────

/** What somebody with an account lends an older link for a few seconds, so that its own account can be opened, in stroops. */
export const LENT = { XLM: 15_000_000n, USDC: 22_000_000n } as const

const freeXlm = (account: LinkAccount, base: bigint) => {
  const { balance, selling_liabilities = '0' } = account.balances.find(({ asset_type }) => asset_type === 'native')!
  return amountUnits(balance) - amountUnits(selling_liabilities) - BigInt(2 + account.subentry_count + (account.num_sponsoring ?? 0) - (account.num_sponsored ?? 0)) * base
}

/**
 * `yes`, or why not:
 *  - `lends`         it can, once the visitor's account has opened the older link's with some XLM, which comes back;
 *  - `cannot-lend`   the same, and the account has not that much to spare;
 *  - `not-ready`     an older link whose account is not open, and the visitor has none either;
 *  - `too-little`    the XLM in it does not reach;
 *  - `closed-to-you` the coin's issuer has closed the visitor's account to it.
 */
export type CanTake = 'yes' | 'lends' | 'cannot-lend' | 'not-ready' | 'too-little' | 'closed-to-you'

export function canTake({ found, taker, base }: Looked, network: VeilNetworkName): CanTake {
  if (found.is !== 'open') return 'yes'
  const bid = inclusionFee(network)
  if (!found.link) {
    if (!taker) return 'not-ready'
    return freeXlm(taker, base) >= LENT[found.asset] + BigInt(bid) ? 'lends' : 'cannot-lend'
  }
  try {
    // For somebody who has no account yet, any address does: it is the same sum.
    takeTx({ link: found.link, old: found.old, taker, to: taker?.account_id ?? Keypair.random().publicKey(), base, feeEach: bid, passphrase: NETWORKS[network].networkPassphrase, until: 1 })
    return 'yes'
  } catch (error) {
    if (error instanceof CannotTake) return error.code
    throw error
  }
}

// ── Taking it ──────────────────────────────────────────────────────────────

export type Taken =
  | { is: 'taken'; hash: string }
  /** Somebody was first, or its sender took it back: `into` says which. */
  | { is: 'gone'; into: string | null }
  /** Nothing moved, and the money is still in the link. */
  | { is: 'refused' }
  | { is: 'busy' }
  | { is: Exclude<CanTake, 'yes' | 'lends'> }

/** The most a taking may bid for each operation, in stroops: what 3.5 XLM bears for somebody without an account. */
const MOST_BID = 833_333
const LOOK_AGAIN_MS = 2_500
/** Horizon has a ledger a little after the network does. */
const LAG_MS = 6_000

type Answer = { is: 'in' } | { is: 'refused'; code: string | null } | { is: 'unknown' }

/** Sends it. A refusal is only one when Horizon says so itself. */
async function send(network: VeilNetworkName, tx: Transaction): Promise<Answer> {
  try {
    const response = await withTimeLimit(
      fetch(`${NETWORKS[network].horizonUrl}/transactions`, { method: 'POST', body: new URLSearchParams({ tx: tx.toXDR() }), cache: 'no-store' }),
      SEND_LIMIT_MS,
    )
    if (response.ok) return { is: 'in' }
    if (response.status < 400 || response.status >= 500 || response.status === 408) return { is: 'unknown' }
    const said = (await response.json().catch(() => null)) as { extras?: { result_codes?: { transaction?: string } } } | null
    return { is: 'refused', code: said?.extras?.result_codes?.transaction ?? null }
  } catch {
    return { is: 'unknown' }
  }
}

/** The last moment of a transaction that is made now, by the network's own clock. */
async function lastMoment(network: VeilNetworkName): Promise<number> {
  let until = 0
  await applyTxDeadline({
    setTimeout: (seconds) => { until = Math.floor(Date.now() / 1000) + seconds },
    setTimebounds: (_, max) => { until = Number(max) },
  }, new Horizon.Server(NETWORKS[network].horizonUrl))
  return until
}

/** The bid after a refused one: twice what 99 of 100 paid lately. */
async function higherBid(network: VeilNetworkName, bid: number): Promise<number> {
  const { body } = await askHorizon(network, '/fee_stats').catch(() => ({ body: null }))
  const lately = Number((body?.fee_charged as { p99?: unknown } | undefined)?.p99)
  return Math.min(Math.max(Number.isFinite(lately) ? Math.ceil(lately) * 2 : 0, bid * 2), MOST_BID)
}

/**
 * Asks `look` until it says what became of a transaction, or until that can no
 * longer go through: null then. While Stellar cannot be reached nothing is
 * known, so it goes on asking, however long that takes.
 */
async function untilKnown<T>(look: () => Promise<T | null>, builtAt: number, settled: boolean, onLate?: () => void): Promise<T | null> {
  const over = settled ? Date.now() + LAG_MS : builtAt + TX_VALID_SECONDS * 1_000 + LAG_MS
  for (let times = 0; ; times++) {
    const last = Date.now() >= over
    try {
      const said = await look()
      if (said !== null) return said
      if (last) return null
    } catch {
      // No answer says nothing about it.
    }
    if (times === 1) onLate?.()
    await wait(LOOK_AGAIN_MS)
  }
}

/** Opens an older link's account with XLM of the person's own, which comes back as the link is taken. Whether it is open. */
async function lend(network: VeilNetworkName, to: string, asset: LinkAsset, taker: LinkAccount, spending: Keypair): Promise<boolean> {
  const until = await lastMoment(network)
  const builtAt = Date.now()
  const tx = new TransactionBuilder(new Account(taker.account_id, taker.sequence), { fee: inclusionFee(network), networkPassphrase: NETWORKS[network].networkPassphrase })
    .addOperation(Operation.createAccount({ destination: to, startingBalance: (Number(LENT[asset]) / 10_000_000).toString() }))
    .setTimebounds(0, until)
    .build()
  tx.sign(spending)
  const answer = await send(network, tx)
  return (await untilKnown(async () => ((await accountOn(network, to)) ? true : null), builtAt, answer.is !== 'unknown')) === true
}

/**
 * Takes all that is in a link into the account of `spending`, and closes the
 * link. The same takes it back for its sender. Resolves with what became of it,
 * and throws only when nothing was sent, because Stellar could not be read.
 */
export async function takeMoney({ network, key, oldId, spending, onSending, onLate }: {
  network: VeilNetworkName
  /** The link's key. */
  key: Keypair
  oldId: string | null
  /** The key of the account that it goes to. */
  spending: Keypair
  /** Told just before anything is sent. */
  onSending?: () => void
  /** Told when the first answer did not say how it ended. */
  onLate?: () => void
}): Promise<Taken> {
  const which: WhichLink = { network, account: key.publicKey(), oldId }
  const me = spending.publicKey()
  let bid = Number(inclusionFee(network))
  let lent = false
  for (let tries = 1; ; ) {
    const looked = await lookUp({ ...which, me })
    const { found, taker, base } = looked
    if (found.is === 'gone') return { is: 'gone', into: found.into }
    if (found.is === 'other-coin') return { is: 'refused' }
    const can = canTake(looked, network)
    if (can === 'lends' && !lent) {
      onSending?.()
      lent = true
      if (!(await lend(network, which.account, found.asset, taker!, spending))) return { is: 'refused' }
      continue
    }
    if (can !== 'yes') return { is: can === 'lends' ? 'refused' : can }

    const until = await lastMoment(network)
    const builtAt = Date.now()
    let tx: Transaction
    try {
      tx = signLink(takeTx({ link: found.link!, old: found.old, taker, to: me, base, feeEach: String(bid), passphrase: NETWORKS[network].networkPassphrase, until }), key, spending)
    } catch (error) {
      // It reached at the ordinary bid, so it is the higher one that is too much for it.
      if (error instanceof CannotTake && tries > 1) return { is: 'busy' }
      throw error
    }
    onSending?.()
    const answer = await send(network, tx)
    const hash = tx.hash().toString('hex')
    if (answer.is === 'in') return { is: 'taken', hash }
    if (answer.is === 'refused' && answer.code === 'tx_insufficient_fee') {
      if (tries > 1) return { is: 'busy' }
      bid = await higherBid(network, bid)
      tries++
      continue
    }
    const refused = answer.is === 'refused'
    const became = await untilKnown(async (): Promise<Taken | null> => {
      if (await accountOn(network, which.account)) return refused ? { is: 'refused' } : null
      const { into } = await whereItWent(which)
      return into === null ? null : into === me ? { is: 'taken', hash } : { is: 'gone', into }
    }, builtAt, refused, onLate)
    return became ?? { is: 'refused' }
  }
}
