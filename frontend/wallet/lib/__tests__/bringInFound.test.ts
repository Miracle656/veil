/**
 * @jest-environment node
 *
 * Bringing in the transfers that were found (lib/bringInFound.ts), on a clock of
 * its own, with a stand-in for Veil's server that keeps the real one's limits.
 */

import { bringInFound, type Became } from '../bringInFound'
import { createBucket } from '../../app/api/cctp/deliver/brakes'
import { keepUnfinished, unfinishedTransfers } from '../unfinishedTransfers'

const WALLET = 'CDS2E2O33WQ7I4OYOHEF3ZQQHQOW4YORDKPSY6JXVG3F75XMZ6QRQ4I5'
const BASE = 6
const MINUTE = 60_000
const hashOf = (pair: string) => '0x' + pair.repeat(32)
const [A, B, C, D, E] = ['a1', 'b2', 'c3', 'd4', 'e5'].map(hashOf)

type Answer = { status: number; body: object }
const waiting: Answer = { status: 202, body: { status: 'waiting', detail: 'Circle has not attested it yet.' } }
const here: Answer = { status: 200, body: { status: 'already-delivered', recipient: WALLET, amount: '5' } }
const brought: Answer = { status: 200, body: { status: 'delivered', hash: 'f'.repeat(64), recipient: WALLET, amount: '5', feeXlm: 0.01 } }
const silent: Answer = { status: 502, body: { error: "Circle's attestation service could not be reached. Try again." } }
const busy: Answer = { status: 503, body: { error: 'Veil is busy just now.', code: 'busy' } }
const notThere: Answer = { status: 422, body: { error: 'No wallet there.', code: 'recipient-refused', recipient: WALLET } }
const TRY_AGAIN = 'Veil could not get an answer. Look again in a moment.'

function world(answer: (hash: string, time: number) => Answer | 'offline') {
  let time = 0
  /** Every question, as [seconds since the start, hash]. */
  const asked: [number, string][] = []
  /** The last thing said of each. */
  const became: Record<string, Became> = {}
  const details: string[] = []
  const gone = new AbortController()
  const stop = new AbortController()
  let waits = 0
  const run = (hashes: string[], more: Partial<Parameters<typeof bringInFound>[0]> = {}) =>
    bringInFound({
      wallet: WALLET,
      domain: BASE,
      hashes,
      network: 'mainnet',
      gone: gone.signal,
      mayWait: true,
      startWaiting: () => {
        waits += 1
        return stop.signal
      },
      setUp: async () => {
        throw new Error('not expected')
      },
      onBecame: (hash, now) => (became[hash] = now),
      onWaiting: (detail) => details.push(detail),
      fetchImpl: async (_url, init) => {
        const { transactionHash } = JSON.parse(String(init?.body)) as { transactionHash: string }
        asked.push([time / 1000, transactionHash])
        const said = answer(transactionHash, time)
        if (said === 'offline') throw new TypeError('Failed to fetch')
        return { ok: said.status < 400, status: said.status, json: async () => said.body } as Response
      },
      sleep: async (ms) => {
        time += ms
      },
      now: () => time,
      ...more,
    })
  const is = () => Object.fromEntries(Object.entries(became).map(([hash, { is }]) => [hash, is]))
  return { run, asked, became, is, details, gone, stop, waits: () => waits, kept: () => unfinishedTransfers(WALLET).map(({ hash }) => hash) }
}

beforeAll(() => {
  // Enough of localStorage for this.
  const kept = new Map<string, string>()
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
    clear: () => kept.clear(),
  }
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })
})
beforeEach(() => localStorage.clear())
afterAll(() => {
  delete (globalThis as { localStorage?: unknown }).localStorage
})

describe('those still on their way', () => {
  // Breaks: a slow Standard transfer holds up a Fast one that Circle confirmed long ago.
  it('are waited for together, so a slow one holds up no other', async () => {
    const w = world((hash, time) => (hash === A && time >= 10_000 ? brought : waiting))
    await w.run([A, B])
    expect(w.is()).toEqual({ [A]: 'brought', [B]: 'coming' })
    const [when] = w.asked.filter(([, hash]) => hash === A).slice(-1)[0]
    expect(when).toBeLessThan(20)
    // One that is in is not asked about again, nor kept, and the slow one is until the wait is over.
    expect(w.kept()).toEqual([B])
    expect(w.asked[w.asked.length - 1][0]).toBeGreaterThan(29 * 60)
    expect(w.asked[w.asked.length - 1][0]).toBeLessThanOrEqual(30 * 60)
  })

  // Breaks: Veil's server stops answering the person, for up to an hour.
  it('are asked about within the limits of the server, however many there are', async () => {
    let time = 0
    const posts = createBucket(6, 1, () => time)
    let refused = 0
    const w = world((_hash, at) => {
      time = at
      if (!posts.take('caller')) refused += 1
      return waiting
    })
    await w.run([A, B, C, D, E])
    expect(refused).toBe(0)
    // 1,200 an hour from one caller, and a wait is half an hour.
    expect(w.asked.length).toBeLessThanOrEqual(600)
    for (const hash of [A, B, C, D, E]) {
      const times = w.asked.filter(([, h]) => h === hash).map(([at]) => at)
      expect(Math.max(...times.slice(1).map((at, i) => at - times[i]))).toBeLessThanOrEqual(25)
    }
  })

  it('stop being asked about when the person stops the wait, and are kept', async () => {
    const w = world(() => waiting)
    const run = w.run([A, B], { onWaiting: () => w.asked.length === 5 && w.stop.abort() })
    await run
    expect(w.asked).toHaveLength(5)
    expect(w.is()).toEqual({ [A]: 'coming', [B]: 'coming' })
    expect(w.kept().sort()).toEqual([A, B].sort())
  })

  it('are asked about less often while the server gives no answer, and stay on their way', async () => {
    const w = world((_hash, time) => (time === 0 ? waiting : silent))
    await w.run([A])
    expect(w.asked.slice(1, 5).map(([at], i) => at - w.asked[i][0])).toEqual([4, 5, 10, 20])
    expect(w.details[1]).toBe('Veil could not get an answer just now. It will ask again in 5 seconds.')
    expect(w.is()).toEqual({ [A]: 'coming' })
    expect(w.kept()).toEqual([A])
  })

  it('are refused for what the server says then', async () => {
    const w = world((_hash, time) => (time === 0 ? waiting : { status: 422, body: { error: 'Under 1 USDC.', code: 'below-minimum' } }))
    await w.run([A])
    expect(w.became[A]).toMatchObject({ is: 'refused', why: 'Under 1 USDC.' })
    expect(w.asked).toHaveLength(2)
  })
})

describe('no answer from the server', () => {
  // Breaks: USDC that arrived days ago is called not arrived, and is listed so from then on.
  it.each<[string, Answer | 'offline', string]>([
    ['Circle is out of reach', silent, TRY_AGAIN],
    ['Veil is busy', busy, TRY_AGAIN],
    ['it takes too long', { status: 504, body: {} }, TRY_AGAIN],
    ['the connection drops', 'offline', TRY_AGAIN],
  ])('is not taken for a transfer on its way when %s', async (_case, answer, why) => {
    const w = world(() => answer)
    await w.run([A, B])
    expect(w.became).toEqual({ [A]: { is: 'unchecked', why }, [B]: { is: 'unchecked', why } })
    expect(w.kept()).toEqual([])
    // Each once more after a rest, and no long wait.
    expect(w.asked.map(([, hash]) => hash)).toEqual([A, A, B, B])
    expect(w.waits()).toBe(0)
  })

  it.each([
    [{ status: 429, body: { error: 'Too many requests from here. Try again within the hour.' } }, 'Too many requests from here. Try again within the hour.'],
    [{ status: 503, body: { error: 'Veil is not delivering from Base right now.', code: 'chain-closed' } }, 'Veil is not delivering from Base right now.'],
  ])('says why when the server does, and does not ask again: %j', async (answer, why) => {
    const w = world(() => answer)
    await w.run([A])
    expect(w.became[A]).toEqual({ is: 'unchecked', why })
    expect(w.asked).toHaveLength(1)
    expect(w.kept()).toEqual([])
  })

  it('is got over when it passes', async () => {
    const w = world((_hash, time) => (time === 0 ? busy : here))
    await w.run([A])
    expect(w.is()).toEqual({ [A]: 'here' })
  })

  it('leaves one that was kept before in the list', async () => {
    keepUnfinished(WALLET, { domain: BASE, hash: A })
    const w = world(() => silent)
    await w.run([A])
    expect(w.kept()).toEqual([A])
  })
})

it('asks about each once, and waits for none, after the look was stopped', async () => {
  const w = world((hash) => (hash === A ? waiting : hash === B ? silent : hash === C ? notThere : here))
  await w.run([A, B, C, D], { mayWait: false })
  expect(w.asked.map(([, hash]) => hash)).toEqual([A, B, C, D])
  expect(w.is()).toEqual({ [A]: 'coming', [B]: 'unchecked', [C]: 'coming', [D]: 'here' })
  expect(w.waits()).toBe(0)
})

describe('when the page goes', () => {
  it('nothing more is asked, in the first round', async () => {
    const w = world(() => waiting)
    const run = w.run([A, B, C], { onWaiting: () => w.gone.abort() })
    await run
    expect(w.asked).toHaveLength(1)
    expect(w.waits()).toBe(0)
  })

  it('nothing more is asked, in the wait, and what is on its way is kept', async () => {
    const w = world(() => waiting)
    await w.run([A], { onWaiting: () => w.asked.length === 3 && w.gone.abort() })
    expect(w.asked).toHaveLength(3)
    expect(w.kept()).toEqual([A])
  })

  it('nothing is asked when it had gone before', async () => {
    const w = world(() => waiting)
    w.gone.abort()
    await w.run([A])
    expect(w.asked).toEqual([])
  })
})

describe('a wallet that has to be set up first', () => {
  it('is asked about once for all of them, which are then brought in', async () => {
    let there = false
    const w = world(() => (there ? brought : notThere))
    const setUp = jest.fn(async () => (there = true))
    await w.run([A, B], { setUp })
    expect(setUp).toHaveBeenCalledTimes(1)
    expect(w.is()).toEqual({ [A]: 'brought', [B]: 'brought' })
    expect(w.kept()).toEqual([])
  })

  it('keeps them when the person would rather not, does not ask again, and still waits for the others', async () => {
    const w = world((hash, time) => (hash === A ? notThere : time < MINUTE ? waiting : hash === B ? notThere : brought))
    const setUp = jest.fn(async () => false)
    await w.run([A, B, C], { setUp })
    expect(setUp).toHaveBeenCalledTimes(1)
    expect(w.is()).toEqual({ [A]: 'coming', [B]: 'coming', [C]: 'brought' })
    expect(w.kept().sort()).toEqual([A, B].sort())
  })

  it('says why when it cannot be, and keeps them', async () => {
    const w = world(() => notThere)
    await w.run([A], { setUp: async () => Promise.reject(new Error('Veil is not setting wallets up now.')) })
    expect(w.became[A]).toMatchObject({ is: 'refused', why: 'Veil is not setting wallets up now.' })
    expect(w.kept()).toEqual([A])
  })

  it('does not go round again when it is refused after that', async () => {
    const w = world(() => notThere)
    const setUp = jest.fn(async () => true)
    await w.run([A], { setUp })
    expect(setUp).toHaveBeenCalledTimes(1)
    expect(w.became[A]).toMatchObject({ is: 'refused', why: 'No wallet there.' })
  })
})
