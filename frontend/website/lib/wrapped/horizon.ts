/**
 * Reads one account's year from Stellar's public history service, straight from
 * the visitor's browser.
 *
 * Straight from the browser on purpose: the address someone looks up never
 * reaches a Veil server, so there is nothing for us to log, store or leak. The
 * page is a static file and the reading is between the visitor and the network.
 */
import { analyze } from './analyze'
import type { RawOp, RawTrade, Service, Wrapped } from './types'
import { WRAPPED_YEAR } from './types'
import { shortAddress } from './strkey'

export const HORIZON = 'https://horizon.stellar.org'

/** 200 a page, so this is the latest 12,000 operations. Past it we say so. */
const MAX_OP_PAGES = 60
const MAX_TRADE_PAGES = 15
const PAGE = 200

export class AccountNotFound extends Error {}
export class HistoryUnavailable extends Error {}

export interface Progress {
  stage: 'history' | 'trades' | 'prices' | 'names'
  /** Records read so far in this stage. */
  count: number
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => {
      clearTimeout(t)
      reject(new DOMException('Aborted', 'AbortError'))
    })
  })

async function getJson(url: string, signal?: AbortSignal): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    let res: Response
    try {
      res = await fetch(url, { signal, headers: { Accept: 'application/json' }, credentials: 'omit', referrerPolicy: 'no-referrer' })
    } catch (err) {
      if ((err as Error).name === 'AbortError') throw err
      if (attempt >= 2) throw new HistoryUnavailable('network')
      await sleep(800 * (attempt + 1), signal)
      continue
    }
    if (res.status === 404) throw new AccountNotFound()
    // The service allows a fixed number of requests an hour; wait as long as it asks.
    if (res.status === 429 || res.status >= 500) {
      if (attempt >= 3) throw new HistoryUnavailable(String(res.status))
      const wait = Number(res.headers.get('Retry-After'))
      await sleep(Number.isFinite(wait) && wait > 0 ? Math.min(wait, 20) * 1000 : 1500 * (attempt + 1), signal)
      continue
    }
    if (!res.ok) throw new HistoryUnavailable(String(res.status))
    return res.json()
  }
}

/** Newest first, a page at a time, until the year runs out or the cap is hit. */
async function readBack<T>(
  first: string,
  when: (r: T) => string,
  maxPages: number,
  onCount: (n: number) => void,
  signal?: AbortSignal,
): Promise<{ records: T[]; truncated: boolean }> {
  const yearStart = `${WRAPPED_YEAR}-01-01`
  const yearEnd = `${WRAPPED_YEAR + 1}-01-01`
  const records: T[] = []
  let url: string | undefined = first
  for (let page = 0; url; page++) {
    if (page >= maxPages) return { records, truncated: true }
    const body = await getJson(url, signal)
    const batch: T[] = body?._embedded?.records ?? []
    let reachedEarlier = false
    for (const r of batch) {
      const at = when(r)
      if (at < yearStart) reachedEarlier = true
      else if (at < yearEnd) records.push(r)
    }
    onCount(records.length)
    if (reachedEarlier || batch.length < PAGE) break
    url = body?._links?.next?.href
  }
  return { records, truncated: false }
}

const USDC = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN'
type PriceTable = Map<string, number>

interface Candle {
  timestamp: string
  avg: string
  trade_count: string
  counter_volume: string
}

async function candles(base: string, counter: string, resolution: number, signal?: AbortSignal): Promise<Candle[]> {
  const start = Date.UTC(WRAPPED_YEAR, 0, 1)
  const end = Date.UTC(WRAPPED_YEAR + 1, 0, 1)
  const out: Candle[] = []
  let url: string | undefined = `${HORIZON}/trade_aggregations?${base}&${counter}&resolution=${resolution}&start_time=${start}&end_time=${end}&limit=${PAGE}&order=asc`
  for (let page = 0; url && page < 3; page++) {
    const body = await getJson(url, signal)
    const batch: Candle[] = body?._embedded?.records ?? []
    out.push(...batch)
    if (batch.length < PAGE) break
    url = body?._links?.next?.href
  }
  return out
}

const dayOf = (c: Candle) => new Date(Number(c.timestamp)).toISOString().slice(0, 10)
const USDC_COUNTER = `counter_asset_type=credit_alphanum4&counter_asset_code=USDC&counter_asset_issuer=${USDC}`

/** XLM's dollar price for each day of the year, from the network's own XLM/USDC market. */
async function xlmPrices(signal?: AbortSignal): Promise<PriceTable> {
  const prices: PriceTable = new Map()
  for (const c of await candles('base_asset_type=native', USDC_COUNTER, 86_400_000, signal)) {
    const price = Number(c.avg)
    if (price > 0) prices.set(dayOf(c), price)
  }
  return prices
}

/**
 * A week-by-week dollar price for one more asset, from its market against USDC
 * or, failing that, against XLM.
 *
 * Anyone can mint a token and trade it with themselves at a silly price, so a
 * market is believed only when it is busy: at least 200 trades and $20,000
 * changing hands in the year. Anything quieter stays unpriced, and the story
 * counts it in its own units instead.
 */
async function assetPrices(code: string, issuer: string, xlm: PriceTable, signal?: AbortSignal): Promise<PriceTable | null> {
  const WEEK = 604_800_000
  const base = `base_asset_type=${code.length <= 4 ? 'credit_alphanum4' : 'credit_alphanum12'}&base_asset_code=${encodeURIComponent(code)}&base_asset_issuer=${issuer}`
  const believable = (rows: Candle[], dollarsPer: (c: Candle) => number) => {
    const trades = rows.reduce((n, c) => n + Number(c.trade_count), 0)
    const dollars = rows.reduce((n, c) => n + Number(c.counter_volume) * dollarsPer(c), 0)
    return trades >= 200 && dollars >= 20_000
  }
  try {
    const vsUsdc = await candles(base, USDC_COUNTER, WEEK, signal)
    if (believable(vsUsdc, () => 1)) return new Map(vsUsdc.filter((c) => Number(c.avg) > 0).map((c) => [dayOf(c), Number(c.avg)]))
    const xlmOn = (day: string) => {
      let found = 0
      for (const [d, p] of xlm) {
        if (d > day) break
        found = p
      }
      return found
    }
    const vsXlm = await candles(base, 'counter_asset_type=native', WEEK, signal)
    if (believable(vsXlm, (c) => xlmOn(dayOf(c))))
      return new Map(vsXlm.filter((c) => Number(c.avg) > 0 && xlmOn(dayOf(c)) > 0).map((c) => [dayOf(c), Number(c.avg) * xlmOn(dayOf(c))]))
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err
  }
  return null
}

/** A plain host name, nothing a browser would treat as anything else. */
const HOSTNAME = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/

interface AccountFacts {
  domain?: string
  memoRequired: boolean
}

async function accountFacts(address: string, signal?: AbortSignal): Promise<AccountFacts> {
  try {
    const body = await getJson(`${HORIZON}/accounts/${address}`, signal)
    const domain = typeof body?.home_domain === 'string' ? body.home_domain.trim().toLowerCase() : ''
    return {
      domain: HOSTNAME.test(domain) ? domain : undefined,
      // An account that sets this refuses payments without a memo: an exchange or other shared wallet.
      memoRequired: body?.data?.['config.memo_required'] === 'MQ==',
    }
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err
    return { memoRequired: false }
  }
}

/**
 * Does the service agree the account is theirs?
 *
 * An account can claim any web address as its home. The claim counts only when
 * the file that address publishes names the account back. A file we cannot
 * read (many are not readable from a browser) leaves the claim unconfirmed,
 * which is not the same as false, and the page says "unconfirmed", not "fake".
 */
async function serviceFile(domain: string, signal?: AbortSignal): Promise<{ text: string; name?: string } | null> {
  const timeout = new AbortController()
  const timer = setTimeout(() => timeout.abort(), 5000)
  signal?.addEventListener('abort', () => timeout.abort())
  try {
    const res = await fetch(`https://${domain}/.well-known/stellar.toml`, {
      signal: timeout.signal,
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'follow',
    })
    if (!res.ok) return null
    const text = (await res.text()).slice(0, 400_000)
    const name = /^\s*ORG_NAME\s*=\s*"([^"\n]{1,60})"/m.exec(text)?.[1]?.trim()
    return { text, name }
  } catch {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** Put names to the accounts and assets in the story. Never throws: names are a bonus. */
export async function nameServices(w: Wrapped, signal?: AbortSignal): Promise<Wrapped> {
  const issuers = w.assets.filter((a) => a.issuer).slice(0, 8)
  const parties = [...w.people.paid.slice(0, 6), ...w.people.paidBy.slice(0, 6)]
  const addresses = [...new Set([...issuers.map((a) => a.issuer), ...parties.map((p) => p.address)])]

  const facts = new Map<string, AccountFacts>()
  // A few at a time: the history service counts requests, and so should we.
  for (let i = 0; i < addresses.length; i += 4) {
    const chunk = addresses.slice(i, i + 4)
    const got = await Promise.all(chunk.map((a) => accountFacts(a, signal)))
    chunk.forEach((a, n) => facts.set(a, got[n]))
  }

  const domains = [...new Set([...facts.values()].map((f) => f.domain).filter((d): d is string => !!d))].slice(0, 12)
  const files = new Map<string, { text: string; name?: string } | null>()
  await Promise.all(domains.map(async (d) => files.set(d, await serviceFile(d, signal))))
  const confirmed = (address: string, domain: string | undefined) => !!domain && !!files.get(domain)?.text.includes(address)

  const services = new Map<string, Service>()
  const note = (domain: string | undefined, address: string, via: Service['via'], detail: string) => {
    if (!domain) return
    const verified = confirmed(address, domain)
    const had = services.get(domain)
    if (had) {
      had.verified ||= verified
      return
    }
    services.set(domain, { domain, verified, via, detail, name: files.get(domain)?.name })
  }

  const assets = w.assets.map((a) => {
    const f = a.issuer ? facts.get(a.issuer) : undefined
    if (f?.domain) note(f.domain, a.issuer, 'asset', a.code)
    return f?.domain ? { ...a, domain: f.domain } : a
  })
  const label = (list: typeof w.people.paid) =>
    list.map((p) => {
      const f = facts.get(p.address)
      if (!f) return p
      if (f.domain) note(f.domain, p.address, 'payment', shortAddress(p.address))
      return { ...p, domain: f.domain, verified: confirmed(p.address, f.domain), memoRequired: f.memoRequired }
    })

  return {
    ...w,
    assets,
    people: { ...w.people, paid: label(w.people.paid), paidBy: label(w.people.paidBy) },
    // Confirmed names first: they are the ones worth reading.
    services: [...services.values()].sort((a, b) => Number(b.verified) - Number(a.verified)),
  }
}

/** The whole read: history, trades, prices, then names. */
export async function loadWrapped(address: string, onProgress: (p: Progress) => void, signal?: AbortSignal): Promise<Wrapped> {
  // Three independent reads, started together: the wait is the longest, not the sum.
  // Trades and prices are colour, not the story: lose them and the story still stands.
  const softly = <T,>(fallback: T) => (err: unknown): T => {
    if ((err as Error).name === 'AbortError') throw err
    return fallback
  }
  const tradesRead = readBack<RawTrade>(
    `${HORIZON}/accounts/${address}/trades?limit=${PAGE}&order=desc`,
    (r) => r.ledger_close_time,
    MAX_TRADE_PAGES,
    () => {},
    signal,
  ).catch(softly({ records: [] as RawTrade[], truncated: false }))
  const pricesRead = xlmPrices(signal).catch(softly(new Map<string, number>()))
  const ops = await readBack<RawOp>(
    `${HORIZON}/accounts/${address}/operations?join=transactions&limit=${PAGE}&order=desc`,
    (r) => r.created_at,
    MAX_OP_PAGES,
    (count) => onProgress({ stage: 'history', count }),
    signal,
  )
  onProgress({ stage: 'trades', count: 0 })
  const trades = await tradesRead
  onProgress({ stage: 'prices', count: 0 })
  const xlmUsd = await pricesRead

  const prices = new Map<string, PriceTable>()
  if (xlmUsd.size) prices.set('XLM:', xlmUsd)
  const input = { address, ops: ops.records, trades: trades.records, prices, truncated: ops.truncated }
  let wrapped = analyze(input)

  // A second look, now that we know which other assets mattered: price the
  // busiest few that have a real market, then tell the story again.
  const unpriced = wrapped.assets.filter((a) => a.issuer && a.usd === null && a.moves > 0).slice(0, 5)
  if (unpriced.length && xlmUsd.size) {
    const tables = await Promise.all(unpriced.map((a) => assetPrices(a.code, a.issuer, xlmUsd, signal)))
    let found = false
    unpriced.forEach((a, i) => {
      if (tables[i]?.size) {
        prices.set(`${a.code}:${a.issuer}`, tables[i]!)
        found = true
      }
    })
    if (found) wrapped = analyze(input)
  }
  onProgress({ stage: 'names', count: 0 })
  return nameServices(wrapped, signal)
}
