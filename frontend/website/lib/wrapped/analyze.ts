/**
 * Turns a year of raw account history into the numbers the story shows.
 *
 * Pure: no network, no clock, nothing but its arguments, so the same history
 * always tells the same story and the whole thing can be checked from a script.
 *
 * Two rules run through it:
 *
 *  - Junk is left out. Real accounts are full of 0.0000001 XLM "payments" whose
 *    memo is an advert. Counted as payments they would make a scam bot
 *    somebody's best friend, so they are counted once, as junk, and nowhere else.
 *  - Nothing is guessed. A dollar figure is given only where the caller hands
 *    in a price: XLM at that day's market price, Circle's USDC at one dollar,
 *    and other assets only when the network's own market for them is busy
 *    enough to trust (see horizon.ts). Everything else is counted in its own
 *    units and reported as unpriced rather than valued at a number we made up.
 */
import { contractFromParameter } from './strkey'
import type {
  AssetStat,
  Moment,
  MonthEra,
  PartOfDay,
  Party,
  PersonaId,
  RawOp,
  RawTrade,
  Wrapped,
} from './types'
import { WRAPPED_YEAR } from './types'

/** Circle's USDC on Stellar mainnet. The only non-XLM asset priced, at $1. */
export const USDC_ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN'

/** At or under this, an incoming payment from a stranger is treated as junk. */
const DUST = 0.001

const TRADE_OPS = new Set([
  'manage_sell_offer',
  'manage_buy_offer',
  'create_passive_sell_offer',
  'liquidity_pool_deposit',
  'liquidity_pool_withdraw',
])

type Dir = 'in' | 'out'
interface Move {
  dir: Dir
  amount: number
  code: string
  issuer: string
  other: string
  at: string
  usd: number | null
  /** A plain payment, as opposed to a transfer inside a contract call. */
  classic: boolean
}

const pad = (n: number) => String(n).padStart(2, '0')
/** The day in the reader's own time zone, which is the day they remember. */
export const localDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const utcDay = (iso: string) => iso.slice(0, 10)

function assetOf(type: string | undefined, code: string | undefined, issuer: string | undefined) {
  return type === 'native' || !code ? { code: 'XLM', issuer: '' } : { code, issuer: issuer ?? '' }
}

/** "CODE:ISSUER" or "native", as claimable balances write an asset. */
function assetFromString(text: string | undefined) {
  if (!text || text === 'native') return { code: 'XLM', issuer: '' }
  const [code, issuer] = text.split(':')
  return { code, issuer: issuer ?? '' }
}

export function partOfDay(hour: number): PartOfDay {
  if (hour >= 5 && hour < 12) return 'morning'
  if (hour >= 12 && hour < 17) return 'afternoon'
  if (hour >= 17 && hour < 22) return 'evening'
  return 'night'
}

export interface AnalyzeInput {
  address: string
  ops: RawOp[]
  trades: RawTrade[]
  /**
   * Dollar prices by asset ("XLM:" or "CODE:ISSUER"), each a map from a UTC day
   * to the price from that day on: "2026-03-14" -> 0.21. Days in between use
   * the nearest earlier price, so weekly prices work as well as daily ones.
   */
  prices: Map<string, Map<string, number>>
  truncated?: boolean
  sample?: boolean
}

export function analyze({ address: me, ops: allOps, trades, prices, truncated = false, sample = false }: AnalyzeInput): Wrapped {
  const inYear = (iso: string) => iso.startsWith(`${WRAPPED_YEAR}-`)
  const ops = allOps.filter((o) => inYear(o.created_at)).sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0))

  // A day with no trades has no price; fall back to the nearest earlier day.
  const sortedDays = new Map<string, string[]>()
  const priceOn = (key: string, day: string): number | null => {
    const table = prices.get(key)
    if (!table || table.size === 0) return null
    const exact = table.get(day)
    if (exact) return exact
    let days = sortedDays.get(key)
    if (!days) sortedDays.set(key, (days = [...table.keys()].sort()))
    let found: number | null = null
    for (const d of days) {
      if (d > day) break
      found = table.get(d) ?? found
    }
    return found ?? table.get(days[0]) ?? null
  }
  const priced = (code: string, issuer: string) => (code === 'USDC' && issuer === USDC_ISSUER) || prices.has(`${code}:${issuer}`)
  const usdOf = (code: string, issuer: string, amount: number, iso: string): number | null => {
    if (code === 'USDC' && issuer === USDC_ISSUER) return amount
    const p = priceOn(`${code}:${issuer}`, utcDay(iso))
    return p === null ? null : amount * p
  }

  const mine = (o: RawOp) => o.source_account === me || o.transaction?.source_account === me

  // ── every movement of value in or out ──────────────────────────────────
  const moves: Move[] = []
  const moveOps = new Map<Move, RawOp>()
  let swaps = 0
  const push = (o: RawOp, dir: Dir, amount: string | undefined, a: { code: string; issuer: string }, other: string | undefined, classic = true) => {
    const n = Number(amount)
    if (!other || other === me || !Number.isFinite(n) || n <= 0) return
    const m: Move = { dir, amount: n, code: a.code, issuer: a.issuer, other, at: o.created_at, usd: usdOf(a.code, a.issuer, n, o.created_at), classic }
    moves.push(m)
    moveOps.set(m, o)
  }
  /** A swap moves two assets through the account without paying anyone. */
  const swapLegs: { code: string; issuer: string; amount: number; dir: Dir }[] = []

  for (const o of ops) {
    switch (o.type) {
      case 'payment':
        if (o.from === me) push(o, 'out', o.amount, assetOf(o.asset_type, o.asset_code, o.asset_issuer), o.to)
        else if (o.to === me) push(o, 'in', o.amount, assetOf(o.asset_type, o.asset_code, o.asset_issuer), o.from)
        break
      case 'create_account':
        if (o.funder === me) push(o, 'out', o.starting_balance, { code: 'XLM', issuer: '' }, o.account)
        else if (o.account === me) push(o, 'in', o.starting_balance, { code: 'XLM', issuer: '' }, o.funder)
        break
      case 'path_payment_strict_send':
      case 'path_payment_strict_receive': {
        const got = assetOf(o.asset_type, o.asset_code, o.asset_issuer)
        const spent = assetOf(o.source_asset_type, o.source_asset_code, o.source_asset_issuer)
        if (o.from === me && o.to === me) {
          swaps++
          swapLegs.push({ ...spent, amount: Number(o.source_amount) || 0, dir: 'out' })
          swapLegs.push({ ...got, amount: Number(o.amount) || 0, dir: 'in' })
        } else if (o.from === me) push(o, 'out', o.source_amount, spent, o.to)
        else if (o.to === me) push(o, 'in', o.amount, got, o.from)
        break
      }
      case 'create_claimable_balance':
        if (o.source_account === me) {
          const to = o.claimants?.find((c) => c.destination !== me)?.destination
          push(o, 'out', o.amount, assetFromString(o.asset), to)
        }
        break
      case 'invoke_host_function':
        for (const c of o.asset_balance_changes ?? []) {
          if (c.type !== 'transfer') continue
          const a = assetOf(c.asset_type, c.asset_code, c.asset_issuer)
          if (c.from === me) push(o, 'out', c.amount, a, c.to, false)
          else if (c.to === me) push(o, 'in', c.amount, a, c.from, false)
        }
        break
    }
  }

  // ── junk: dust from strangers, and claimable balances nobody asked for ──
  const paidSomeone = new Set(moves.filter((m) => m.dir === 'out').map((m) => m.other))
  const isJunkMove = (m: Move) => m.dir === 'in' && m.classic && m.amount <= DUST && !paidSomeone.has(m.other)
  const junkOps = new Set<RawOp>()
  const junkSenders = new Set<string>()
  for (const m of moves) {
    if (!isJunkMove(m)) continue
    junkOps.add(moveOps.get(m)!)
    junkSenders.add(m.other)
  }
  for (const o of ops) {
    if (o.type === 'create_claimable_balance' && o.source_account !== me && o.claimants?.some((c) => c.destination === me)) {
      junkOps.add(o)
      junkSenders.add(o.source_account)
    }
  }
  const real = moves.filter((m) => !isJunkMove(m))
  const cleanOps = ops.filter((o) => !junkOps.has(o))
  const ownOps = cleanOps.filter(mine)
  // Somebody who only ever receives still has a year worth telling.
  const rhythmOps = ownOps.length ? ownOps : cleanOps

  // ── money ──────────────────────────────────────────────────────────────
  let sentUsd = 0
  let receivedUsd = 0
  let sentCount = 0
  let receivedCount = 0
  let unpricedMoves = 0
  let biggestMove: Move | null = null
  for (const m of real) {
    if (m.dir === 'out') sentCount++
    else receivedCount++
    if (m.usd === null) {
      unpricedMoves++
      continue
    }
    if (m.dir === 'out') sentUsd += m.usd
    else receivedUsd += m.usd
    if (!biggestMove || m.usd > (biggestMove.usd ?? 0)) biggestMove = m
  }

  // ── assets ─────────────────────────────────────────────────────────────
  const assetMap = new Map<string, AssetStat>()
  const assetStat = (code: string, issuer: string) => {
    const key = `${code}:${issuer}`
    let s = assetMap.get(key)
    if (!s) assetMap.set(key, (s = { code, issuer, moves: 0, sent: 0, received: 0, usd: priced(code, issuer) ? 0 : null }))
    return s
  }
  for (const m of real) {
    const s = assetStat(m.code, m.issuer)
    s.moves++
    if (m.dir === 'out') s.sent += m.amount
    else s.received += m.amount
    if (s.usd !== null && m.usd !== null) s.usd += m.usd
  }
  for (const leg of swapLegs) {
    const s = assetStat(leg.code, leg.issuer)
    s.moves++
    if (leg.dir === 'out') s.sent += leg.amount
    else s.received += leg.amount
  }
  const assets = [...assetMap.values()].sort((a, b) => b.moves - a.moves || (b.usd ?? 0) - (a.usd ?? 0))

  // ── people ─────────────────────────────────────────────────────────────
  const partyList = (dir: Dir): Party[] => {
    const map = new Map<string, Party>()
    for (const m of real) {
      // People are G accounts. A contract on the other side is counted under contracts.
      if (m.dir !== dir || !m.other.startsWith('G')) continue
      let p = map.get(m.other)
      if (!p) map.set(m.other, (p = { address: m.other, count: 0, usd: 0, amounts: {} }))
      p.count++
      p.usd += m.usd ?? 0
      p.amounts[m.code] = (p.amounts[m.code] ?? 0) + m.amount
    }
    return [...map.values()].sort((a, b) => b.count - a.count || b.usd - a.usd)
  }
  const paidAll = partyList('out')
  const paidByAll = partyList('in')
  const unique = new Set([...paidAll, ...paidByAll].map((p) => p.address)).size
  const paidMe = new Set(paidByAll.map((p) => p.address))
  const oneOffs = paidAll.filter((p) => p.count === 1 && !paidMe.has(p.address)).length
  // Someone you pay again, or who pays you back, is a person or a regular. A one-off is not evidence of either.
  const regulars = paidAll.length - oneOffs

  // ── trustlines, contracts, trading ─────────────────────────────────────
  let added = 0
  let removed = 0
  let offers = 0
  const contractCalls = new Map<string, number>()
  let calls = 0
  for (const o of ownOps) {
    if (o.type === 'change_trust' && (o.trustor ?? o.source_account) === me) {
      if (Number(o.limit) === 0) removed++
      else {
        added++
        if (o.asset_code) assetStat(o.asset_code, o.asset_issuer ?? '')
      }
    } else if (TRADE_OPS.has(o.type)) offers++
    else if (o.type === 'invoke_host_function') {
      calls++
      const id = o.parameters?.[0]?.type === 'Address' ? contractFromParameter(o.parameters[0].value) : null
      if (id) contractCalls.set(id, (contractCalls.get(id) ?? 0) + 1)
    }
  }
  // Assets only ever trusted, never moved, still belong in the issuer lookup.
  const assetsOut = [...assetMap.values()].sort((a, b) => b.moves - a.moves || (b.usd ?? 0) - (a.usd ?? 0))

  const yearTrades = trades.filter((t) => inYear(t.ledger_close_time))
  const pairCount = new Map<string, number>()
  for (const t of yearTrades) {
    const a = t.base_asset_type === 'native' ? 'XLM' : t.base_asset_code ?? '?'
    const b = t.counter_asset_type === 'native' ? 'XLM' : t.counter_asset_code ?? '?'
    const pair = [a, b].sort().join(' / ')
    pairCount.set(pair, (pairCount.get(pair) ?? 0) + 1)
  }
  const pairs = [...pairCount.entries()].map(([pair, count]) => ({ pair, count })).sort((a, b) => b.count - a.count)

  // ── fees ───────────────────────────────────────────────────────────────
  const seenTx = new Set<string>()
  let feeXlm = 0
  let feeUsd = 0
  let paid = 0
  let covered = 0
  for (const o of ownOps) {
    if (seenTx.has(o.transaction_hash)) continue
    seenTx.add(o.transaction_hash)
    const tx = o.transaction
    if (!tx) continue
    if ((tx.fee_account ?? tx.source_account) === me) {
      const xlm = Number(tx.fee_charged) / 1e7
      feeXlm += xlm
      feeUsd += usdOf('XLM', '', xlm, o.created_at) ?? 0
      paid++
    } else covered++
  }

  // ── rhythm ─────────────────────────────────────────────────────────────
  const byHour = new Array<number>(24).fill(0)
  const byMonth = new Array<number>(12).fill(0)
  const dayCount = new Map<string, number>()
  const rhythmTx = new Set<string>()
  for (const o of rhythmOps) {
    // One transaction is one thing done, however many operations it carried.
    if (rhythmTx.has(o.transaction_hash)) continue
    rhythmTx.add(o.transaction_hash)
    const d = new Date(o.created_at)
    byHour[d.getHours()]++
    byMonth[d.getMonth()]++
    const key = localDay(d)
    dayCount.set(key, (dayCount.get(key) ?? 0) + 1)
  }
  const parts: Record<PartOfDay, number> = { morning: 0, afternoon: 0, evening: 0, night: 0 }
  byHour.forEach((n, h) => (parts[partOfDay(h)] += n))
  const totalRhythm = rhythmTx.size
  const part = (Object.keys(parts) as PartOfDay[]).sort((a, b) => parts[b] - parts[a])[0]

  let busiestDay: { date: string; count: number } | null = null
  for (const [date, count] of dayCount) if (!busiestDay || count > busiestDay.count) busiestDay = { date, count }

  const days = [...dayCount.keys()].sort()
  let streak: { days: number; from: string; to: string } | null = null
  let runStart = 0
  for (let i = 0; i < days.length; i++) {
    const next = days[i + 1]
    const consecutive = next !== undefined && Math.round((Date.parse(next) - Date.parse(days[i])) / 86_400_000) === 1
    if (!consecutive) {
      const len = i - runStart + 1
      if (!streak || len > streak.days) streak = { days: len, from: days[runStart], to: days[i] }
      runStart = i + 1
    }
  }

  // What led each month: the story's "eras".
  const eras: MonthEra[] = Array.from({ length: 12 }, (_, month) => ({ month, count: byMonth[month], lead: null }))
  const tally = Array.from({ length: 12 }, () => ({ sending: 0, receiving: 0, trading: 0, contracts: 0, setup: 0 }))
  for (const m of real) tally[new Date(m.at).getMonth()][m.dir === 'out' ? 'sending' : 'receiving']++
  for (const o of ownOps) {
    const t = tally[new Date(o.created_at).getMonth()]
    if (TRADE_OPS.has(o.type) || ((o.type === 'path_payment_strict_send' || o.type === 'path_payment_strict_receive') && o.from === o.to)) t.trading++
    else if (o.type === 'invoke_host_function') t.contracts++
    else if (o.type === 'change_trust' || o.type === 'set_options' || o.type === 'manage_data') t.setup++
  }
  for (const t of yearTrades) tally[new Date(t.ledger_close_time).getMonth()].trading += 0.25
  for (const era of eras) {
    const t = tally[era.month]
    const lead = (Object.keys(t) as (keyof typeof t)[]).sort((a, b) => t[b] - t[a])[0]
    era.lead = t[lead] > 0 ? lead : null
  }

  // ── moments ────────────────────────────────────────────────────────────
  const moveByOp = new Map<RawOp, Move>()
  for (const m of real) if (!moveByOp.has(moveOps.get(m)!)) moveByOp.set(moveOps.get(m)!, m)
  const momentOf = (o: RawOp): Moment => {
    const m = moveByOp.get(o)
    if (m) return { at: o.created_at, kind: m.dir === 'out' ? 'sent' : 'received', amount: m.amount, code: m.code, usd: m.usd, counterparty: m.other }
    if ((o.type === 'path_payment_strict_send' || o.type === 'path_payment_strict_receive') && o.from === o.to)
      return { at: o.created_at, kind: 'swapped', amount: Number(o.amount), code: assetOf(o.asset_type, o.asset_code, o.asset_issuer).code }
    if (o.type === 'change_trust') return { at: o.created_at, kind: 'trusted', code: o.asset_code }
    if (o.type === 'invoke_host_function') return { at: o.created_at, kind: 'contract' }
    if (TRADE_OPS.has(o.type)) return { at: o.created_at, kind: 'offer' }
    return { at: o.created_at, kind: 'other' }
  }
  // The very beginning is the first thing that happened, even if someone else did it.
  const firstOp = cleanOps[0]
  const first = firstOp ? (firstOp.type === 'create_account' && firstOp.account === me ? { ...momentOf(firstOp), kind: 'created' as const } : momentOf(firstOp)) : null
  const biggest: Moment | null = biggestMove
    ? { at: biggestMove.at, kind: biggestMove.dir === 'out' ? 'sent' : 'received', amount: biggestMove.amount, code: biggestMove.code, usd: biggestMove.usd, counterparty: biggestMove.other }
    : null

  // ── persona ────────────────────────────────────────────────────────────
  const transactions = new Set(ownOps.map((o) => o.transaction_hash)).size
  const tradeScore = swaps + offers
  const pct = (n: number, of: number) => `${Math.round((100 * n) / Math.max(1, of))}%`
  let persona: { id: PersonaId; why: string }
  if (transactions < 6 && receivedCount < 5) persona = { id: 'holder', why: `${transactions} transaction${transactions === 1 ? '' : 's'} all year` }
  else if (calls >= 5 && calls >= 0.4 * ownOps.length) persona = { id: 'builder', why: `${pct(calls, ownOps.length)} of what you did was a smart contract call` }
  else if (tradeScore >= 5 && tradeScore >= 0.3 * ownOps.length) persona = { id: 'trader', why: `${tradeScore} swaps and offers` }
  else if (totalRhythm >= 10 && parts.night >= 0.4 * totalRhythm) persona = { id: 'night-owl', why: `${pct(parts.night, totalRhythm)} of your activity was after 10pm` }
  else if (assets.filter((a) => a.moves > 0).length >= 6) persona = { id: 'explorer', why: `${assets.filter((a) => a.moves > 0).length} different assets moved` }
  else if (sentCount >= 5 && sentCount >= 2 * receivedCount && regulars >= 3) persona = { id: 'giver', why: `you kept paying ${regulars} different accounts` }
  else if (receivedCount >= 5 && receivedCount >= 2 * sentCount) persona = { id: 'collector', why: `${receivedCount} payments came in, ${sentCount} went out` }
  else persona = { id: 'regular', why: `active on ${dayCount.size} days` }

  return {
    address: me,
    year: WRAPPED_YEAR,
    sample,
    truncated,
    coveredFrom: truncated && ops.length ? ops[0].created_at : null,
    totals: { transactions, operations: cleanOps.length, activeDays: dayCount.size },
    first,
    biggest,
    money: { sentUsd, receivedUsd, sentCount, receivedCount, unpricedMoves },
    assets: assetsOut,
    people: { paid: paidAll.slice(0, 8), paidBy: paidByAll.slice(0, 8), unique, oneOffs },
    services: [],
    rhythm: {
      byHour,
      byMonth,
      partOfDay: part,
      partShare: totalRhythm ? parts[part] / totalRhythm : 0,
      busiestDay,
      days: Object.fromEntries(dayCount),
      streak,
      eras,
    },
    trading: { swaps: tradeScore, fills: yearTrades.length, pairs: pairs.slice(0, 5) },
    contracts: {
      calls,
      distinct: contractCalls.size,
      top: [...contractCalls.entries()].map(([address, count]) => ({ address, count })).sort((a, b) => b.count - a.count).slice(0, 5),
    },
    fees: { xlm: feeXlm, usd: feeUsd, paid, covered },
    junk: { count: junkOps.size, senders: junkSenders.size },
    trustlines: { added, removed },
    persona,
  }
}

/** True when there is nothing in the year worth a story. */
export function isEmptyYear(w: Wrapped): boolean {
  return w.totals.operations === 0
}
