/** @jest-environment jsdom */
/** One without a last moment of its own is asked about for an hour, and then the next one goes. */
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { TextDecoder, TextEncoder })

const mockLookup = jest.fn()
jest.mock('@stellar/stellar-sdk', () => {
  const actual = jest.requireActual('@stellar/stellar-sdk')
  return { ...actual, Horizon: { ...actual.Horizon, Server: jest.fn(() => ({ transactions: () => ({ transaction: () => ({ call: mockLookup }) }) })) } }
})

import { LastSwapError, keepTrade, sentTrade, settleSwapBefore } from '../unconfirmed'

const HASH = 'cd'.repeat(32)
const start = Date.now()
/** Seconds that went by since it was sent, on the network's clock and on this device's. */
let later = 0

beforeEach(() => {
  localStorage.clear()
  later = 0
  jest.spyOn(Date, 'now').mockImplementation(() => start + later * 1_000)
  mockLookup.mockRejectedValue({ response: { status: 404 } })
  globalThis.fetch = jest.fn(async (_url: unknown, options: { body: string }) => {
    const { id } = JSON.parse(options.body)
    return { ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id, result: { status: 'NOT_FOUND', latestLedgerCloseTime: String(Math.floor(Date.now() / 1000)) } }) }
  }) as unknown as typeof fetch
})

it('waits for it within the hour, and lets go of it after', async () => {
  keepTrade('mainnet', 'GA', { hash: HASH, until: null, what: '10 XLM for USDC' }, 'swap')
  later = 3_000
  await expect(settleSwapBefore('mainnet', 'GA')).rejects.toThrow('not confirmed yet')
  later = 3_700
  await expect(settleSwapBefore('mainnet', 'GA')).resolves.toBeUndefined()
  expect(sentTrade('mainnet', 'GA', 'swap')).toBeNull()
})

it.each([['is not known yet', 'NOT_FOUND', false], ['went through', 'SUCCESS', true]])('says of the last swap, which %s, whether it went through', async (_, status, wentThrough) => {
  globalThis.fetch = jest.fn(async (_url: unknown, options: { body: string }) => {
    const { id } = JSON.parse(options.body)
    return { ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id, result: { status, latestLedgerCloseTime: String(Math.floor(Date.now() / 1000)) } }) }
  }) as unknown as typeof fetch
  keepTrade('mainnet', 'GA', { hash: HASH, until: Math.floor(start / 1_000) + 90, what: '10 XLM for USDC' }, 'swap')
  const error = await settleSwapBefore('mainnet', 'GA').catch((thrown: unknown) => thrown)
  expect(error).toBeInstanceOf(LastSwapError)
  expect(error).toMatchObject({ wentThrough })
})
