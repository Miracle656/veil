// The rules check-sources.mjs copies from price-guard/src/lib.rs, checked on
// the cases the guard's own tests cover. Run: node --test scripts/check-sources.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { close, fromChainlink, fromRedStone, fromSep40, judge, rescale, settle } from './check-sources.mjs'

const usd = (n) => BigInt(Math.round(n * 1e6)) * 10n ** 8n // 14 decimals

test('rescales each precision to fourteen decimals', () => {
  assert.equal(rescale(12_020_857n, 8), 12_020_857_000_000n)
  assert.equal(rescale(119_851_850_000_000_000n, 18), 11_985_185_000_000n)
  assert.equal(rescale(12_028_659_303_089n, 14), 12_028_659_303_089n)
  assert.equal(rescale(2n ** 120n, 0), null) // past the guard's i128
  assert.equal(rescale(10n ** 38n, 52), 1n) // 10^38 still fits an i128
  assert.equal(rescale(10n ** 38n, 53), null) // 10^39 does not, so checked_pow fails
  assert.equal(rescale(5n, 2n ** 32n - 1n), null) // a u32 at its largest
})

test('reads each kind of source as the guard does', () => {
  const t = 1_797_687_600n
  assert.deepEqual(fromSep40(11_955_188n, t, 8), { price: 11_955_188_000_000n, timestamp: t })
  assert.equal(fromSep40(1n, t, 53), null)
  // Chainlink's BTC round on mainnet, 19 December 2026, read at 18 decimals;
  // the proxy gave 4_715_228_761_930_352_300 when asked for 14.
  assert.deepEqual(fromChainlink(47_152_287_619_303_523_000_000n, t), { price: 4_715_228_761_930_352_300n, timestamp: t })
  assert.equal(fromChainlink(119_444_815_689_569_999n, t).price, 11_944_481_568_956n) // extra digits dropped
  assert.equal(fromChainlink(2n ** 127n, t), null) // an I256 past the i128
  assert.deepEqual(fromRedStone(4_723_016_832_098n, 1_797_687_600_999n, 8n), {
    price: 4_723_016_832_098_000_000n,
    timestamp: t, // milliseconds, rounded down to seconds
  })
  assert.equal(fromRedStone(2n ** 127n, 1_797_687_600_000n, 18n), null) // a U256 past the i128, before rescaling
  assert.equal(fromRedStone(1n, 1_797_687_600_000n, 2n ** 32n), null) // decimals past a u32
})

test('measures tolerance against the lower price', () => {
  assert.equal(close(10_000n, 10_100n, 100), true) // 1% of the lower, exactly
  assert.equal(close(10_100n, 10_000n, 100), true)
  assert.equal(close(10_000n, 10_101n, 100), false)
  assert.equal(close(10_000n, 10_100n, 99), false)
})

test('answers with the median of three agreeing feeds', () => {
  assert.deepEqual(settle([usd(0.1202), usd(0.1198), usd(0.1203)], 150), { verdict: 'Accepted', price: usd(0.1202) })
})

test('outvotes one wild feed', () => {
  assert.deepEqual(settle([usd(1), usd(1.0002), usd(1.5)], 50), { verdict: 'Accepted', price: usd(1.0002) })
})

test('refuses when no two feeds agree', () => {
  assert.deepEqual(settle([usd(1), usd(1.1), usd(1.2)], 50), { verdict: 'FeedsDisagree' })
})

test('settles two by their mean, and one not at all', () => {
  assert.deepEqual(settle([usd(1.0666), usd(1.0664)], 50), { verdict: 'Accepted', price: usd(1.0665) })
  assert.deepEqual(settle([106_662_959_511_328n, 106_647_659_111_907n], 50), {
    verdict: 'Accepted',
    price: 106_655_309_311_617n, // rounds down, as the guard did on testnet on 19 Dec
  })
  assert.deepEqual(settle([usd(1), usd(1.1)], 50), { verdict: 'FeedsDisagree' })
  assert.deepEqual(settle([usd(1)], 50), { verdict: 'TooFewFreshFeeds' })
  assert.deepEqual(settle([], 50), { verdict: 'TooFewFreshFeeds' })
})

test('settles four on the mean of the middle two when most agree', () => {
  assert.deepEqual(settle([usd(1), usd(1.0002), usd(1.0004), usd(2)], 50), { verdict: 'Accepted', price: usd(1.0003) })
  assert.deepEqual(settle([usd(1), usd(1.0002), usd(2), usd(2.0002)], 50), { verdict: 'FeedsDisagree' })
})

test('marks readings as the guard does', () => {
  const now = 1_797_687_600n
  assert.equal(judge({ price: usd(1), timestamp: now - 900n }, now, 900), 'Fresh') // at the limit
  assert.equal(judge({ price: usd(1), timestamp: now - 901n }, now, 900), 'Stale')
  assert.equal(judge({ price: usd(1), timestamp: now + 60n }, now, 900), 'Fresh') // within the clock skew
  assert.equal(judge({ price: usd(1), timestamp: now + 61n }, now, 900), 'Stale') // dated in the future
  assert.equal(judge({ price: 0n, timestamp: now }, now, 900), 'Missing')
  assert.equal(judge({ price: null, timestamp: now }, now, 900), 'Missing')
  assert.equal(judge(null, now, 900), 'Missing')
})
