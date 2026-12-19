#!/usr/bin/env node
// Reads every source in scripts/<network>-feeds.json the way the price guard
// does, and prints what the guard would decide for each asset right now. Reads
// only: every call is a simulation from the all-zeros account, so nothing is
// signed, sent or paid, and no identity is needed.
//
//   node scripts/check-sources.mjs <testnet|mainnet> [rpc url]   (from contracts-defi/)
//
// It follows the guard's rules in price-guard/src/lib.rs: the three readers,
// with the value types the guard's clients accept and its integer limits, then
// `read`, `rescale`, `close` and `settle`. Each reading is Fresh, Stale or
// Missing, and two or more fresh readings settle on their median (two on their
// mean) when more than half agree within the asset's tolerance. It also shows
// how long the ledger entries behind each source stay live: a source renews
// them as it updates, so entries about to lapse point to a source that has
// stopped.
//
// It exits 0 only when every asset is Accepted, so deploy.sh can gate on it.
// The sources are fixed for good when the guard is deployed: run this just
// before.
//
// The RPC is the second argument, else VEIL_TESTNET_RPC or VEIL_MAINNET_RPC,
// else the public one below, and it must serve the network named. The check
// uses the Stellar SDK installed for the web wallet: run `npm install` in
// frontend/wallet first.

import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const DECIMALS = 14n
/** The precision the guard asks of Chainlink's proxy: the 18 decimals it stores. */
export const CHAINLINK_DECIMALS = 18n
export const MAX_CLOCK_SKEW = 60n
const I128_MAX = 2n ** 127n - 1n
const I128_MIN = -(2n ** 127n)
const U32_MAX = 2n ** 32n - 1n
const ZERO = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF'
const SECONDS_PER_LEDGER = 5

const NETWORKS = {
  testnet: {
    rpc: 'https://soroban-testnet.stellar.org',
    env: 'VEIL_TESTNET_RPC',
    passphrase: 'Test SDF Network ; September 2015',
  },
  mainnet: {
    rpc: 'https://mainnet.sorobanrpc.com',
    env: 'VEIL_MAINNET_RPC',
    passphrase: 'Public Global Stellar Network ; September 2015',
  },
}

// Names for the ids the feeds files use, so the output reads as words.
const NAMES = {
  CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63: 'Reflector',
  CAFJZQWSED6YAWZU3GWRTOCNPPCGBN32L7QV43XX5LZLFTK6JLN34DLN: 'Reflector',
  CA7MY6TYNL5Z5H5FYGMN7YWSY3JIZG7LFY3DZ26EEGRBQ2UKTFWHD4ZJ: 'RedStone',
  CBMGLKUQZVSAIL5CPDDAWSUY7MAKXISHMOZEVLMBUWBMFGHRJSR4WYRF: 'RedStone',
  CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC: 'XLM',
  CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA: 'USDC',
  CCUUDM434BMZMYWYDITHFXHDMIVTGGD6T2I5UKNX5BSLXLW7HVR4MCGZ: 'EURC',
  CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA: 'XLM',
  CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75: 'USDC',
  CDTKPWPLOURQA2SGTKTUQOWRCBZEORB4BWBOMJ3D3ZTQQSGE5F6JBQLV: 'EURC',
}

// ---- The guard's rules, as in price-guard/src/lib.rs ----

const fitsI128 = (n) => n <= I128_MAX && n >= I128_MIN

/** `rescale`: a price with `from` decimals on the guard's 14, or null where the guard's i128 arithmetic fails. */
export function rescale(price, from) {
  const f = BigInt(from)
  if (f >= DECIMALS) {
    const k = f - DECIMALS
    return k > 38n ? null : price / 10n ** k // 10^39 is past an i128, so checked_pow fails
  }
  const out = price * 10n ** (DECIMALS - f)
  return fitsI128(out) ? out : null
}

/** `read_sep40`: a PriceData (i128 price, u64 seconds) and the feed's u32 decimals. */
export function fromSep40(price, timestamp, decimals) {
  const p = rescale(price, decimals)
  return p === null ? null : { price: p, timestamp }
}

/** `read_chainlink`: an I256 answer at 18 decimals that must fit an i128, put on the guard's 14. */
export function fromChainlink(answer, timestamp) {
  if (!fitsI128(answer)) return null
  const p = rescale(answer, CHAINLINK_DECIMALS)
  return p === null ? null : { price: p, timestamp }
}

/** `read_redstone`: a U256 price that must fit an i128, u64 decimals that must fit a u32, and time in milliseconds. */
export function fromRedStone(price, milliseconds, decimals) {
  if (price > I128_MAX || decimals > U32_MAX) return null
  const p = rescale(price, decimals)
  return p === null ? null : { price: p, timestamp: milliseconds / 1000n }
}

/** Whether two positive prices are within `bps` basis points of the lower. */
export function close(a, b, bps) {
  const low = a < b ? a : b
  const diff = a > b ? a - b : b - a
  return diff * 10000n <= BigInt(bps) * low
}

/** The agreed price of fresh readings, or why there is none. */
export function settle(values, bps) {
  const n = values.length
  if (n < 2) return { verdict: 'TooFewFreshFeeds' }
  const s = [...values].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0))
  if (n === 2) {
    return close(s[0], s[1], bps)
      ? { verdict: 'Accepted', price: s[0] + (s[1] - s[0]) / 2n }
      : { verdict: 'FeedsDisagree' }
  }
  const median = n % 2 === 1 ? s[(n - 1) / 2] : s[n / 2 - 1] + (s[n / 2] - s[n / 2 - 1]) / 2n
  const agreeing = s.filter((p) => close(p, median, bps)).length
  return agreeing * 2 > n ? { verdict: 'Accepted', price: median } : { verdict: 'FeedsDisagree' }
}

/** How the guard marks one reading: `got` is {price, timestamp} on its scale, or null. */
export function judge(got, now, maxAge) {
  if (!got || got.price === null || got.price <= 0n) return 'Missing'
  const future = got.timestamp > now + MAX_CLOCK_SKEW
  const age = now > got.timestamp ? now - got.timestamp : 0n
  return future || age > BigInt(maxAge) ? 'Stale' : 'Fresh'
}

// ---- Output ----

const short = (id) => `${id.slice(0, 6)}…${id.slice(-3)}`

function assetName(asset) {
  if (asset.Other) return asset.Other
  return NAMES[asset.Stellar] ?? short(asset.Stellar)
}

function dollars(p) {
  const unit = 10n ** DECIMALS
  const whole = p / unit
  const frac = (p % unit).toString().padStart(Number(DECIMALS), '0')
  return `${whole.toLocaleString('en-US')}.${frac.slice(0, whole >= 1000n ? 2 : 6)}`
}

function span(seconds) {
  const s = Number(seconds)
  if (s < 120) return `${s} s`
  if (s < 7200) return `${Math.round(s / 60)} min`
  return `${(s / 3600).toFixed(1)} h`
}

// ---- Reading the chain ----

async function main() {
  const network = process.argv[2]
  if (!NETWORKS[network]) {
    console.error('usage: node scripts/check-sources.mjs <testnet|mainnet> [rpc url]')
    process.exit(2)
  }
  const here = dirname(fileURLToPath(import.meta.url))
  const feeds = JSON.parse(readFileSync(join(here, `${network}-feeds.json`), 'utf8'))

  let sdk
  try {
    sdk = createRequire(join(here, '../../frontend/wallet/package.json'))('@stellar/stellar-sdk')
  } catch {
    console.error('This check uses the web wallet\'s Stellar SDK: run `npm install` in frontend/wallet first.')
    process.exit(2)
  }
  const { Account, Address, Contract, TransactionBuilder, rpc, scValToNative, xdr } = sdk
  const { passphrase } = NETWORKS[network]
  const url = process.argv[3] || process.env[NETWORKS[network].env] || NETWORKS[network].rpc
  const server = new rpc.Server(url, { allowHttp: url.startsWith('http://') })

  const served = await server.getNetwork()
  if (served.passphrase !== passphrase) {
    console.error(`${url} serves "${served.passphrase}", not ${network}.`)
    process.exit(2)
  }
  const latest = await server.getLatestLedger()
  const closeTime = latest.closeTime ?? latest.ledgerCloseTime
  const now = BigInt(closeTime ?? Math.floor(Date.now() / 1000))

  async function sim(contract, fn, args = []) {
    const tx = new TransactionBuilder(new Account(ZERO, '0'), { fee: '100', networkPassphrase: passphrase })
      .addOperation(new Contract(contract).call(fn, ...args))
      .setTimeout(30)
      .build()
    const r = await server.simulateTransaction(tx)
    if (!rpc.Api.isSimulationSuccess(r) || !r.result) {
      return { error: String(r.error ?? 'no result').split('\n')[0].slice(0, 160) }
    }
    return {
      raw: r.result.retval,
      keys: r.transactionData.build().resources().footprint().readOnly(),
      restore: rpc.Api.isSimulationRestore(r),
    }
  }

  const kind = (v) => v.switch().name

  /** A #[contracttype] struct as the guard's client takes it: a map of exactly these fields and types, or null. */
  function struct(v, fields) {
    if (kind(v) !== 'scvMap' || !v.map() || v.map().length !== Object.keys(fields).length) return null
    const out = {}
    for (const entry of v.map()) {
      if (kind(entry.key()) !== 'scvSymbol') return null
      const name = entry.key().sym().toString()
      if (fields[name] !== kind(entry.val())) return null
      out[name] = scValToNative(entry.val())
    }
    return out
  }

  function assetKey(asset) {
    if (asset.Stellar) return xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Stellar'), new Address(asset.Stellar).toScVal()])
    if (asset.Other) return xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Other'), xdr.ScVal.scvSymbol(asset.Other)])
    throw new Error(`unknown asset key ${JSON.stringify(asset)}`)
  }

  /** One source, read as the guard reads it: the reading plus the entries it touched. */
  async function readSource(source) {
    const keys = []
    let restore = false
    let problem = null
    const note = (text) => {
      if (!problem) problem = text
    }
    // The value a call returned, or null after noting why the guard would not take it.
    const call = async (id, fn, args, type) => {
      const r = await sim(id, fn, args)
      if (r.keys) keys.push(...r.keys)
      if (r.restore) restore = true
      if (r.error) return note(`${fn}: ${r.error}`), null
      if (type && kind(r.raw) !== type) return note(`${fn}: answered ${kind(r.raw)}, not ${type}`), null
      return r.raw
    }

    let got = null
    let id
    let name
    let maxAge
    if (source.Sep40) {
      const [feed, key] = source.Sep40
      ;[id, , maxAge] = source.Sep40
      name = NAMES[id] ?? 'SEP-40'
      const p = await call(feed, 'lastprice', [assetKey(key)])
      if (p && kind(p) === 'scvVoid') note('lastprice: no price for this asset')
      const data = p && kind(p) !== 'scvVoid' ? struct(p, { price: 'scvI128', timestamp: 'scvU64' }) : null
      if (p && kind(p) !== 'scvVoid' && !data) note('lastprice: not the PriceData the guard reads')
      const d = data ? await call(feed, 'decimals', [], 'scvU32') : null
      if (d) got = fromSep40(data.price, data.timestamp, scValToNative(d))
    } else if (source.Chainlink) {
      const [proxy, dataId] = source.Chainlink
      ;[id, , maxAge] = source.Chainlink
      name = 'Chainlink'
      const args = [xdr.ScVal.scvBytes(Buffer.from(dataId, 'hex')), xdr.ScVal.scvU32(Number(CHAINLINK_DECIMALS))]
      const r = await call(proxy, 'latest_round', args)
      const round = r ? struct(r, { answer: 'scvI256', round_id: 'scvU64', timestamp: 'scvU64' }) : null
      if (r && !round) note('latest_round: not the Round the guard reads')
      if (round) got = fromChainlink(round.answer, round.timestamp)
    } else if (source.RedStone) {
      const [feed] = source.RedStone
      ;[id, maxAge] = source.RedStone
      name = 'RedStone'
      const p = await call(feed, 'read_price', [], 'scvU256')
      const t = p ? await call(feed, 'read_timestamp', [], 'scvU64') : null
      const price = p ? scValToNative(p) : null
      if (t && price > I128_MAX) note('read_price: too large for the guard')
      const d = t && price <= I128_MAX ? await call(feed, 'decimals', [], 'scvU64') : null
      if (d) got = fromRedStone(price, scValToNative(t), scValToNative(d))
    } else {
      throw new Error(`unknown source ${JSON.stringify(source)}`)
    }
    if (!got) note('the guard cannot put this price on its scale')
    return { id, name, maxAge, got, keys, restore, problem }
  }

  /** Days until the soonest of the entries a read touched is archived, and how many are not live. */
  async function lifetime(keys) {
    const unique = [...new Map(keys.map((k) => [k.toXDR('base64'), k])).values()]
    if (!unique.length) return null
    const { entries } = await server.getLedgerEntries(...unique)
    const ends = entries.map((e) => e.liveUntilLedgerSeq).filter((n) => typeof n === 'number')
    if (!ends.length) return { missing: unique.length - entries.length }
    const days = Math.floor(((Math.min(...ends) - latest.sequence) * SECONDS_PER_LEDGER) / 86400)
    return { days, missing: unique.length - entries.length }
  }

  const when = new Date(Number(now) * 1000).toISOString().replace('T', ' ').slice(0, 16)
  console.log(`Price guard sources on ${network}, at ledger ${latest.sequence} (${when} UTC), through ${url}.`)
  console.log('Prices in US dollars. Reads only: nothing is signed or sent.\n')

  const failed = []
  const lapsing = []
  for (const feed of feeds) {
    const asset = assetName(feed.asset)
    const rows = []
    for (const source of feed.sources) rows.push(await readSource(source))
    for (const row of rows) row.state = judge(row.got, now, row.maxAge)
    const fresh = rows.filter((r) => r.state === 'Fresh').map((r) => r.got.price)
    const outcome = settle(fresh, feed.max_dev_bps)
    for (const row of rows) {
      if (row.state === 'Fresh' && !(outcome.price && close(row.got.price, outcome.price, feed.max_dev_bps))) {
        row.state = 'Outlier'
      }
    }

    let gap = ''
    if (fresh.length >= 2) {
      const hi = fresh.reduce((a, b) => (a > b ? a : b))
      const lo = fresh.reduce((a, b) => (a < b ? a : b))
      gap = `, widest gap ${(Number(((hi - lo) * 1000000n) / lo) / 10000).toFixed(2)}% (limit ${(feed.max_dev_bps / 100).toFixed(2)}%)`
    }
    const price = outcome.price ? ` at ${dollars(outcome.price)}` : ''
    console.log(`${asset}: ${outcome.verdict}${price}, from ${fresh.length} fresh reading${fresh.length === 1 ? '' : 's'}${gap}`)
    if (outcome.verdict !== 'Accepted') failed.push(`${asset} (${outcome.verdict})`)

    for (const row of rows) {
      const life = await lifetime(row.keys)
      let lives = ''
      if (row.restore) lives = 'ARCHIVED: needs a restore'
      else if (life?.missing) lives = `${life.missing} entr${life.missing === 1 ? 'y is' : 'ies are'} not live`
      else if (life && life.days !== undefined) lives = `live ${life.days} more days`
      if (row.restore || life?.missing || (life && life.days < 1)) lapsing.push(`${asset} ${row.name} ${short(row.id)}`)
      const reading = row.got
        ? `${dollars(row.got.price)}, set ${span(now > row.got.timestamp ? now - row.got.timestamp : 0n)} ago (limit ${span(row.maxAge)})`
        : row.problem
      console.log(`  ${row.name.padEnd(9)} ${short(row.id)}  ${row.state.padEnd(7)}  ${reading}${lives ? `; ${lives}` : ''}`)
    }
    console.log()
  }

  if (lapsing.length) {
    console.log(`Archived, or archived within a day: ${lapsing.join('; ')}.`)
    console.log('Sources renew their entries as they update, so these may have stopped updating.\n')
  }
  if (failed.length) {
    console.log(`Not every asset is Accepted: ${failed.join(', ')}.`)
    process.exit(1)
  }
  console.log(`All ${feeds.length} assets Accepted.`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(`Could not finish the check: ${e?.message ?? e}`)
    process.exit(2)
  })
}
