/** What a spending account can take, and whether an address on it can be paid (lib/depositPayee.ts). */
import { webcrypto } from 'crypto'
import { TextDecoder, TextEncoder } from 'util'

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { TextEncoder, TextDecoder })

import { Keypair } from '@stellar/stellar-sdk'

import { depositAssets } from '../depositAddresses'
import { looksUpPayee, payeeOn } from '../depositPayee'
import { canTakeOf, takes, takesNow } from '../spendingReady'
import { horizonAnswer, newHorizon, type Horizon } from './fixtures/horizonPayments'

const ACCOUNT = Keypair.random().publicKey()
const xlm = { asset_type: 'native', balance: '3.0000000', buying_liabilities: '0.0000000' }
const [code, issuer] = depositAssets('testnet')[1].event.split(':')
const usdc = { asset_type: 'credit_alphanum4', asset_code: code, asset_issuer: issuer, balance: '10.0000000', limit: '100.0000000', buying_liabilities: '5.0000000', is_authorized: true }
const read = (...balances: object[]) => canTakeOf({ balances }, 'testnet')

it('takes XLM alone as it is opened, and says what it cannot', () => {
  const can = read(xlm)
  expect(takes(can, 'XLM', 10n ** 15n)).toBe(true)
  expect(takes(can, null)).toBe(true)
  expect(takes(can, 'USDC')).toBe(false)
  expect(takesNow(can, 'testnet')).toEqual({ can: ['XLM'], not: ['USDC', 'EURC'] })
})

it('takes USDC up to its limit, less what its offers would buy', () => {
  const can = read(xlm, usdc)
  expect(takes(can, 'USDC', 850_000_000n)).toBe(true)
  expect(takes(can, 'USDC', 850_000_001n)).toBe(false)
  expect(takes(read(xlm, { ...usdc, limit: '15.0000000' }), 'USDC')).toBe(false)
})

// Breaks: an account that holds somebody's own "USDC" is said to take the real one.
it('does not take another issuer’s for it, nor one that is closed to it', () => {
  expect(takes(read(xlm, { ...usdc, asset_issuer: ACCOUNT }), 'USDC')).toBe(false)
  expect(takes(read(xlm, { ...usdc, is_authorized: false }), 'USDC')).toBe(false)
})

it('takes nothing when it is not open', () => {
  expect(canTakeOf(null, 'testnet')).toEqual({ open: false, room: {} })
  expect(takes(canTakeOf(null, 'testnet'), null)).toBe(false)
})

describe('an address on it', () => {
  let horizon: Horizon
  beforeEach(() => {
    horizon = newHorizon([xlm])
    global.fetch = jest.fn((url: string) => horizonAnswer(horizon, url)) as unknown as typeof fetch
  })

  it.each(['testnet', 'mainnet'] as const)('is looked up on %s before it can be paid', async (network) => {
    expect(looksUpPayee(network, ACCOUNT)).toBe(true)
    expect(await payeeOn(network, ACCOUNT, undefined, { asset: null, amount: null })).toBe('ready')
    expect(await payeeOn(network, ACCOUNT, undefined, { asset: 'USDC', amount: 5n })).toBe('cannot-hold')
    horizon.balances = null
    expect(await payeeOn(network, ACCOUNT)).toBe('not-open')
  })

  it('is not paid while Horizon says nothing', async () => {
    horizon.down = true
    expect(await payeeOn('testnet', ACCOUNT)).toBe('unknown')
  }, 10_000)
})
