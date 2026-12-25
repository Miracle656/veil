/** The trial of deposit addresses on mainnet: who has it, and what cannot give it to them. */
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { TextEncoder, TextDecoder })

import { StrKey } from '@stellar/stellar-sdk'
import { encodeMuxedContract } from '@veil/muxed-contract'

import { depositsAreOpen, readPayLink } from '../depositAddresses'
import { DEPOSIT_NETWORKS } from '../depositNetworks'
import { DEPOSITS_ON_MAINNET, depositsTriedHere, onDepositsTry, readDepositsTry, stopDepositsTry } from '../depositsOpen'
import { readDeposit, readHandOver } from '../depositToPay'
import { freeForCall } from '../fees'

const W = encodeMuxedContract(StrKey.encodeContract(Buffer.alloc(32, 7)), 104n)

beforeEach(() => localStorage.clear())
afterEach(() => jest.restoreAllMocks())

it('is closed to the public on mainnet, and open on the test network', () => {
  expect(DEPOSITS_ON_MAINNET).toBe(false)
  expect(depositsAreOpen('mainnet')).toBe(false)
  expect(depositsAreOpen('testnet')).toBe(true)
})

it('begins for a browser that asks, and ends when it says so', () => {
  expect(readDepositsTry('?try=mainnet')).toBe(true)
  expect(depositsAreOpen('mainnet')).toBe(true)
  // Another visit without it changes nothing.
  expect(readDepositsTry('')).toBe(false)
  expect(depositsAreOpen('mainnet')).toBe(true)
  expect(readDepositsTry('?try=off')).toBe(true)
  expect(depositsAreOpen('mainnet')).toBe(false)
  readDepositsTry('?try=mainnet')
  stopDepositsTry()
  expect(depositsAreOpen('mainnet')).toBe(false)
})

it.each(['?try=testnet', '?try=', '?try=MAINNET', '?try=1', '?mainnet', '?try=off&try=mainnet', '?try=mainnet&try=mainnet'])('does not begin with %s', (search) => {
  expect(readDepositsTry(search)).toBe(false)
  expect(depositsTriedHere()).toBe(false)
})

// Breaks: whoever opens somebody's pay link is in the trial too, and is shown an address for real money.
it('is not given to anybody by a pay link, whatever is in it', () => {
  for (const query of ['n=mainnet&try=mainnet', 'try=mainnet&n=mainnet&asset=XLM&amount=5']) {
    expect(readPayLink(W, query)).toMatchObject({ ok: false, reason: expect.stringMatching(/Do not pay it/) })
    expect(readDeposit(`https://app.useveilapp.xyz/pay/${W}?${query}`, 'mainnet')).toMatchObject({ ok: false })
    expect(readHandOver(new URLSearchParams(`to=${W}&${query}`), 'mainnet')).toMatchObject({ ok: false })
  }
  expect(depositsTriedHere()).toBe(false)
})

it('stays closed where the browser stores nothing', () => {
  jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
  jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
  expect(() => readDepositsTry('?try=mainnet')).not.toThrow()
  expect(depositsAreOpen('mainnet')).toBe(false)
})

it('is told to the pages that are open, also when it changes in another tab', () => {
  const changed = jest.fn()
  const stop = onDepositsTry(changed)
  readDepositsTry('?try=mainnet')
  expect(changed).toHaveBeenCalledTimes(1)
  window.dispatchEvent(new StorageEvent('storage', { key: 'veil_deposits_try' }))
  expect(changed).toHaveBeenCalledTimes(2)
  stop()
  stopDepositsTry()
  expect(changed).toHaveBeenCalledTimes(2)
})

// Send had these on testnet before mainnet had numbers of its own.
it('keeps testnet’s own numbers as they were', () => {
  const { bid, margin, mostFee, room, mostAtOnce, realMoney, ownerLooksMs, payerLooksMs } = DEPOSIT_NETWORKS.testnet
  expect([bid({ sorobanInclusionFee: { p99: '9999999' } }), margin(10_000_000), mostFee, room, mostAtOnce, realMoney, ownerLooksMs, payerLooksMs]).toEqual([1_000_000, 0, null, freeForCall(), null, false, 6_000, 3_000])
})
