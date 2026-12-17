/**
 * @jest-environment node
 */
jest.mock('../perpsMarkets', () => {
  const real = jest.requireActual('../perpsMarkets')
  const chart = { pair: 'BTC/USD', venue: 'Kraken', kraken: 'XBTUSD' }
  return { ...real, PERPS_MARKETS: [...real.PERPS_MARKETS, { ...real.DEFAULT_MARKET, slug: 'btc', code: 'BTC', chart }] }
})

import { parseKrakenCandles, serveCandles } from '../krakenCandles'
import { MAX_CANDLES } from '../perpsMarketData'

/** Kraken's rows for XBTUSD on 17 December 2026: the newest is still being traded, so it changes. */
const ROWS = [
  [1797526800, '45722.9', '46394.2', '45722.8', '46077.9', '46090.3', '211.94226111', 3655],
  [1797527700, '46078.0', '46302.1', '46021.6', '46172.7', '46159.6', '192.74708448', 2667],
  [1797528600, '46172.3', '46265.0', '46172.3', '46219.8', '46226.2', '13.42792452', 788],
]
const answer = (rows: unknown[]) => ({ error: [], result: { XXBTZUSD: rows, last: 1797527700 } })

describe('Kraken’s prices as candles', () => {
  it('reads each row, oldest first', () => {
    const candles = parseKrakenCandles(answer([ROWS[2], ROWS[0], ROWS[1]]))
    expect(candles.map((c) => c.time)).toEqual([1797526800000, 1797527700000, 1797528600000])
    expect(candles[0]).toEqual({
      time: 1797526800000, open: 45722.9, high: 46394.2, low: 45722.8, close: 46077.9, average: 46090.3, volume: 211.94226111, trades: 3655,
    })
  })

  it('leaves out periods in which nothing traded, and rows it cannot read', () => {
    const quiet = [1797529500, '46219.8', '46219.8', '46219.8', '46219.8', '0.0', '0.00000000', 0]
    expect(parseKrakenCandles(answer([...ROWS, quiet, ['later'], null]))).toHaveLength(3)
  })

  it('keeps the newest the chart can draw', () => {
    const many = Array.from({ length: 721 }, (_, i) => [1797526800 + i * 900, ...ROWS[0].slice(1)])
    const candles = parseKrakenCandles(answer(many))
    expect(candles).toHaveLength(MAX_CANDLES)
    expect(candles[candles.length - 1].time).toBe((1797526800 + 720 * 900) * 1000)
  })

  it('says so when Kraken refuses or answers something else', () => {
    expect(() => parseKrakenCandles({ error: ['EQuery:Unknown asset pair'] })).toThrow('Kraken refused: EQuery:Unknown asset pair')
    expect(() => parseKrakenCandles({ error: [], result: {} })).toThrow('unexpected shape')
    expect(() => parseKrakenCandles(null)).toThrow('unexpected shape')
  })
})

describe('the candles route', () => {
  const ask = (query: string) => `https://wallet.test/api/perps/candles?${query}`
  const kraken = (body: unknown, ok = true) => jest.fn().mockResolvedValue({ ok, json: async () => body })

  it('asks Kraken for the market’s pair and the period in minutes', async () => {
    const fetched = kraken(answer(ROWS))
    const response = await serveCandles(ask('market=btc&interval=900000'), fetched)
    expect(response.status).toBe(200)
    expect(await response.json()).toHaveLength(3)
    const url = new URL(fetched.mock.calls[0][0])
    expect(url.origin).toBe('https://api.kraken.com')
    expect(Object.fromEntries(url.searchParams)).toEqual({ pair: 'XBTUSD', interval: '15' })
  })

  it('asks for nothing it does not chart', async () => {
    const fetched = kraken(answer(ROWS))
    for (const query of ['market=xlm&interval=900000', 'market=DOGEUSD&interval=900000', 'market=btc&interval=1', '']) {
      expect((await serveCandles(ask(query), fetched)).status).toBe(404)
    }
    expect(fetched).not.toHaveBeenCalled()
  })

  it('answers 502, never stored, when Kraken gives no prices', async () => {
    for (const fetched of [kraken(null, false), kraken({ error: ['EService:Busy'] }), jest.fn().mockRejectedValue(new Error('offline'))]) {
      const response = await serveCandles(ask('market=btc&interval=900000'), fetched)
      expect(response.status).toBe(502)
      expect(response.headers.get('Cache-Control')).toBe('no-store')
    }
  })
})
