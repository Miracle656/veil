/**
 * Reads what Home shows and puts it in the snapshot (lib/homeSnapshot.ts).
 *
 * Balances, prices, lending and history are read side by side and each is
 * shown when it comes, so a slow indexer does not hold up the balance. A part
 * that could not be read keeps its last value: no answer is not a zero.
 */

import { Horizon } from '@stellar/stellar-sdk'

import type { TxRecord } from '@/components/TxDetailSheet'
import { activityRows, appendActivityFeed, hydrateActivityFeed, initActivityFeed } from './activityFeed'
import { loadBlendPositions } from './blend'
import { readContractAssetBalances, readContractXlm } from './contractAssets'
import { depositRows, withDeposits } from './depositActivity'
import { depositAddresses, depositsAreOpen } from './depositAddresses'
import { fetchPrices } from './fetchPrice'
import { assetKey, assetOfContract, assetsToPrice, type AssetId } from './homePortfolio'
import { homeOf, updateHome, type Home } from './homeSnapshot'
import { isHorizonNotFound } from './horizonError'
import { fetchHorizonLiquidityPool, filterPlainAssetBalances, parseLpShares, type HorizonBalanceEntry } from './lpPositions'
import { standingOn, updateAllDeposits } from './muxedDeposits'
import { getNetwork, getNetworkName, type VeilNetworkName } from './network'
import { calculateAccountReserve, type HorizonAccountLike } from './reserves'
import { within } from './timeLimit'
import { withClosed } from './closedAccounts'
import { HISTORY_MAX_ROWS, HISTORY_PAGE_SIZE, mapOperations, mergeHistory, seconds, wholeOnes, type HorizonOperation } from './walletHistory'
import { wraithBase, wraithReady } from './wraithBase'
import { placesOn } from './yield/places'

const horizon = () => new Horizon.Server(getNetwork().horizonUrl)

const ANSWER_LIMIT_MS = 20_000

/** Null after a while, so one hung connection cannot keep Home waiting. */
const answered = <T>(work: Promise<T | null>) => within(work, ANSWER_LIMIT_MS)

// ── Balances ─────────────────────────────────────────────────────────────────

type SpendingParts = Pick<Home, 'spendingXlm' | 'spendingAssets' | 'reserve' | 'poolShares'>

const EMPTY_ACCOUNT: SpendingParts = { spendingXlm: 0, spendingAssets: [], reserve: null, poolShares: [] }
const UNREAD_ACCOUNT: SpendingParts = { spendingXlm: null, spendingAssets: null, reserve: null, poolShares: [] }

/**
 * The spending account to read. A passkey that gave no key this visit leaves
 * it unknown, and the one this wallet had last is still its account.
 */
const accountOf = (wallet: string, spending: string | null) => spending ?? homeOf(wallet).spending

/** What the spending account holds. Null when its address is unknown, or Horizon gave no answer. */
async function readSpendingAccount(address: string | null): Promise<SpendingParts | null> {
  if (!address) return null
  try {
    const account = await horizon().loadAccount(address)
    const balances = account.balances as unknown as HorizonBalanceEntry[]
    return {
      spendingXlm: parseFloat(balances.find((b) => b.asset_type === 'native')?.balance ?? '0'),
      // Pool shares are kept apart, so a share is never added up as if it were a plain asset.
      spendingAssets: filterPlainAssetBalances(balances)
        .filter((b) => b.asset_type !== 'native' && parseFloat(b.balance) > 0)
        .map((b) => ({ code: b.asset_code as string, issuer: b.asset_issuer ?? null, balance: b.balance })),
      reserve: calculateAccountReserve(account as unknown as HorizonAccountLike),
      poolShares: parseLpShares(balances).map((s) => ({
        asset_type: 'liquidity_pool_shares',
        liquidity_pool_id: s.poolId,
        balance: s.shares,
      })),
    }
  } catch (err) {
    // An account nobody has paid into does not exist yet. That is an answer: it holds nothing.
    return isHorizonNotFound(err) ? EMPTY_ACCOUNT : null
  }
}

let runs = 0
let shownRun = 0

/** Read both accounts again. False when some of it got no answer and still shows what was known before. */
export async function refreshBalances(wallet: string, known: string | null): Promise<boolean> {
  const spending = accountOf(wallet, known)
  const run = ++runs
  const at = Date.now()
  const lastAccount = () => {
    const home = homeOf(wallet)
    return home.spending === spending ? home : UNREAD_ACCOUNT
  }

  const [contractXlm, account] = await Promise.all([
    answered(readContractXlm(wallet)),
    answered(readSpendingAccount(spending)),
  ])
  const held = (account ?? lastAccount()).spendingAssets ?? []
  const contractAssets = await answered(readContractAssetBalances(wallet, held, { strict: true }).catch(() => null))

  const complete = contractXlm !== null && account !== null && contractAssets !== null
  // A slow, older run must not put its numbers over a newer one's.
  if (run < shownRun) return complete
  shownRun = run

  const { spendingXlm, spendingAssets, reserve, poolShares } = account ?? lastAccount()
  updateHome(wallet, {
    spending, spendingXlm, spendingAssets, reserve, poolShares,
    ...(contractXlm !== null && { contractXlm }),
    ...(contractAssets !== null && { contractAssets }),
    ...(complete && { balancesAt: at }),
  })
  return complete
}

async function refreshPools(wallet: string): Promise<void> {
  const shares = homeOf(wallet).poolShares
  if (shares.length === 0) return
  const read = await Promise.all(
    shares.map(async ({ liquidity_pool_id: id = '' }) =>
      [id, await fetchHorizonLiquidityPool(getNetwork().horizonUrl, id)] as const),
  )
  const known = homeOf(wallet).pools
  updateHome(wallet, {
    pools: Object.fromEntries(read.map(([id, pool]) => [id, pool.status === 'error' ? known[id] ?? pool : pool])),
  })
}

/**
 * Whose Blend positions Home adds up, and which pools it reads besides the
 * configured ones. Earn and the yield screen lend from the spending account, so
 * Home reads the yield screen's pools for it as well as for the wallet: on
 * testnet Blend's two lending pools, on mainnet Fixed v2.1 and Fixed V2, so
 * the lending total counts both.
 */
export function lendingReads(
  wallet: string,
  spending: string | null,
  network: VeilNetworkName = getNetworkName(),
): { holders: string[]; extraPools: string[] } {
  return {
    holders: [...new Set(spending ? [wallet, spending] : [wallet])],
    extraPools: placesOn(network).places.filter((place) => place.kind === 'pool').map((place) => place.id),
  }
}

/** Read the Blend positions again. A holder or a pool that gives no answer keeps what was known. */
export async function refreshLending(wallet: string, known: string | null): Promise<void> {
  const { holders, extraPools } = lendingReads(wallet, accountOf(wallet, known))
  const lending = await answered(
    Promise.all(holders.map((holder) => loadBlendPositions(holder, { strict: true, extraPools })))
      .then((positions) => positions.flat())
      .catch(() => null),
  )
  if (lending) updateHome(wallet, { lending })
}

// ── Prices ───────────────────────────────────────────────────────────────────

/** How long a price stands in, with its own time on it, when a newer one cannot be had. */
export const QUOTE_KEPT_MS = 24 * 60 * 60 * 1000

export async function refreshQuotes(wallet: string, assets: AssetId[]): Promise<void> {
  if (assets.length === 0) return
  const at = Date.now()
  const prices = await fetchPrices(assets)

  const home = homeOf(wallet)
  const quotes = { ...home.quotes }
  for (const asset of assets) {
    const key = assetKey(asset)
    const price = prices[key] ?? null
    const last = quotes[key]
    if (last && last.at > at) continue
    if (price === null && last?.price != null && at - last.at < QUOTE_KEPT_MS) continue
    quotes[key] = { price, at }
  }
  // Only what Home still shows, so a token sold long ago does not date the rest.
  const shown = assetsToPrice(home).map(assetKey).filter((key) => quotes[key])
  updateHome(wallet, { quotes: Object.fromEntries(shown.map((key) => [key, quotes[key]])) })
}

// ── History ──────────────────────────────────────────────────────────────────

/** How many rows are remembered for the next visit. */
const ROWS_KEPT = 30

/** Put the newest rows of the feed in the snapshot. */
export function rememberActivity(wallet: string): void {
  updateHome(wallet, { activity: activityRows().slice(0, ROWS_KEPT) })
}

/** How many answers are read, one after the other, until there is something to tell. Many operations move no money. */
const MOST_PAGES = 5

/**
 * Operations, not payments: the payments feed leaves out contract calls, so
 * cash-outs and anything else the wallet contract did never showed here. See
 * lib/walletHistory.ts.
 */
async function readHorizonHistory(wallet: string, spending: string | null): Promise<{ rows: TxRecord[]; until: number } | null> {
  if (!spending) return null
  /** When the last operation was that Horizon had, whether or not it moved money. */
  let until = Infinity
  let before = ''
  try {
    for (let page = 1; ; page++) {
      const newest = horizon().operations().forAccount(spending).limit(HISTORY_PAGE_SIZE).order('desc')
      const { records } = await (before ? newest.cursor(before) : newest).call()
      const operations = wholeOnes(records as unknown as HorizonOperation[], HISTORY_PAGE_SIZE)
      if (page === 1 && records.length > 0) until = seconds(records[0].created_at)
      const rows = mapOperations(await withClosed(getNetworkName(), spending, operations), [spending, wallet])
      if (rows.length > 0 || records.length < HISTORY_PAGE_SIZE || page === MOST_PAGES) return { rows, until }
      before = operations[operations.length - 1].id
    }
  } catch (err) {
    return isHorizonNotFound(err) ? { rows: [], until } : null
  }
}

type Transfer = {
  id: number
  fromAddress: string | null
  toAddress: string | null
  amount: string
  ledgerClosedAt: string
  txHash: string
  contractId: string
}

/**
 * Transfers the indexer saw: into the wallet contract, which Horizon has no
 * account for, and out of the spending account.
 */
async function readIndexerHistory(wallet: string, spending: string | null): Promise<TxRecord[] | null> {
  await wraithReady()
  const base = wraithBase()
  if (!base) return []

  const page = async (type: 'received' | 'sent', address: string): Promise<TxRecord[]> => {
    // The network goes with the question. A G… address is the same on both, and
    // an indexer that is not told answers for its own default.
    const res = await fetch(
      `${base}/transfers/${type === 'received' ? 'incoming' : 'outgoing'}/${address}?limit=20&network=${getNetworkName()}`,
      { signal: AbortSignal.timeout(ANSWER_LIMIT_MS) },
    )
    if (!res.ok) throw new Error(`The indexer answered ${res.status}.`)
    const { transfers } = (await res.json()) as { transfers: Transfer[] }
    return transfers.map((t) => ({
      id: `w-${t.id}`,
      type,
      amount: (Math.abs(Number(t.amount)) / 10_000_000).toFixed(7),
      asset: assetOfContract(t.contractId)?.code ?? `${t.contractId.slice(0, 4)}…${t.contractId.slice(-4)}`,
      counterparty: (type === 'received' ? t.fromAddress : t.toAddress) ?? 'unknown',
      timestamp: Math.floor(new Date(t.ledgerClosedAt).getTime() / 1000),
      hash: t.txHash,
    }))
  }
  try {
    return (await Promise.all([page('received', wallet), page('sent', spending ?? wallet)])).flat()
  } catch {
    return null
  }
}

/** Leave a note for the agent screen about money that came in since it was last open. */
function tellAgent(rows: TxRecord[], spending: string | null): void {
  try {
    const lastVisit = parseInt(localStorage.getItem('veil_agent_last_visit') ?? '0', 10)
    // Not what the person paid to themselves: nothing was gained. Nor what came for something they gave.
    const gave = new Set(rows.filter((row) => row.type === 'sent').map((row) => row.hash))
    const latest = rows.find((row) => row.type === 'received' && !row.toSelf && row.counterparty !== spending && !gave.has(row.hash) && row.timestamp * 1000 > lastVisit)
    if (!latest) return
    localStorage.setItem('veil_agent_notification', JSON.stringify({
      amount: parseFloat(latest.amount).toFixed(2),
      asset: latest.asset,
      from: latest.counterparty,
      timestamp: latest.timestamp,
    }))
  } catch {
    // Blocked storage: the agent screen goes without the note.
  }
}

/** Put what came in to the wallet's deposit addresses in the feed, under their names. */
function showDeposits(wallet: string, spending: string | null): void {
  const deposits = depositRows(wallet, spending)
  if (deposits.length === 0) return
  hydrateActivityFeed(withDeposits(activityRows(), deposits).slice(0, HISTORY_MAX_ROWS))
  rememberActivity(wallet)
}

let historyRuns = 0

export async function refreshActivity(wallet: string, known: string | null): Promise<void> {
  const spending = accountOf(wallet, known)
  const run = ++historyRuns
  // What this device has seen is shown at once, by the names as they are now.
  showDeposits(wallet, spending)
  // Where they are closed the network is not asked, and what this device saw before keeps its names.
  const list = depositsAreOpen() ? depositAddresses(wallet) : []
  const fromAddresses = updateAllDeposits(standingOn(wallet, spending, list), list, AbortSignal.timeout(ANSWER_LIMIT_MS)).then(() => {
    if (run === historyRuns) showDeposits(wallet, spending)
  })
  const fromHorizon = answered(readHorizonHistory(wallet, spending))
  const fromIndexer = readIndexerHistory(wallet, spending)

  // Horizon's rows are shown as they come. The indexer can take much longer.
  const horizonHas = await fromHorizon
  if (run !== historyRuns) return
  const operations = horizonHas?.rows
  if (operations && operations.length > 0) {
    // In place of what was remembered or streamed of the same transactions.
    hydrateActivityFeed(mergeHistory(operations, activityRows()).slice(0, HISTORY_MAX_ROWS))
    showDeposits(wallet, spending)
    rememberActivity(wallet)
  }

  const transfers = await fromIndexer
  if (run !== historyRuns) return
  if (horizonHas && transfers) {
    // What was streamed after the last that Horizon had. The indexer's rows and those of deposits are put in anew.
    const since = activityRows().filter((row) => row.timestamp > horizonHas.until && !/^[wd]-/.test(row.id))
    hydrateActivityFeed(mergeHistory([...since, ...horizonHas.rows], transfers).slice(0, HISTORY_MAX_ROWS))
  } else if (transfers) appendActivityFeed(transfers)
  // Again, since the rows above hold the same payments without their names.
  showDeposits(wallet, spending)

  if (operations || activityRows().length > 0) rememberActivity(wallet)
  tellAgent(activityRows(), spending)
  if (spending) initActivityFeed(spending)
  await fromAddresses
}

// ── All of it ────────────────────────────────────────────────────────────────

export type HomePart = 'balances' | 'quotes' | 'lending' | 'activity'

/**
 * Read everything again. `done` is told as each part settles, whether or not
 * it got an answer. Resolves when the balances have, with what
 * `refreshBalances` said of them.
 */
export async function refreshHome(
  wallet: string,
  spending: string | null,
  done: (part: HomePart) => void,
): Promise<boolean> {
  const asked = new Set<string>()
  /** Ask for the prices of whatever has come up since the last time. */
  const quoteNew = () => {
    const assets = assetsToPrice(homeOf(wallet)).filter((asset) => !asked.has(assetKey(asset)))
    for (const asset of assets) asked.add(assetKey(asset))
    return refreshQuotes(wallet, assets)
  }

  const remembered = quoteNew()
  void refreshLending(wallet, spending).then(quoteNew).then(() => done('lending'))
  void refreshActivity(wallet, spending).then(() => done('activity'))

  const complete = await refreshBalances(wallet, spending)
  done('balances')
  void Promise.all([remembered, quoteNew(), refreshPools(wallet).then(quoteNew)]).then(() => done('quotes'))
  return complete
}
