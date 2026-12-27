/** The most that is signed for as a network fee, with the figures of 26 December 2026. */
import { webcrypto } from 'crypto'
import { TextDecoder, TextEncoder } from 'util'

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { TextEncoder, TextDecoder })

import { Networks } from '@stellar/stellar-sdk'

import { MOST_FEE_OUT, checkFee } from '../fees'

/** What the main network asked for each call that Veil makes, simulated with a key that never held anything, in stroops. */
const ASKED = {
  'a wallet that is made': 847_674,
  'USDC from a wallet to an account': 118_624,
  'USDC from a wallet to a contract that never held any': 549_652,
  'USDC from an account to such a contract': 443_065,
  'a name for five years': 1_066_021,
  'money put in a pool, or taken out': 660_000,
  'a swap': 61_000,
}
const BID = 100_000

it.each(Object.entries(ASKED))('%s is signed, and at four times its fee too', (_what, asked) => {
  expect(() => checkFee(String(asked + BID), Networks.PUBLIC)).not.toThrow()
  expect(() => checkFee(String(4 * (asked + BID)), Networks.PUBLIC)).not.toThrow()
})

it('a fee far above the usual is not signed with real money', () => {
  expect(() => checkFee('5000000', Networks.PUBLIC)).not.toThrow()
  expect(() => checkFee('5000001', Networks.PUBLIC)).toThrow(
    'The network asks 0.51 XLM for this just now, far more than usual. Nothing was sent. Try again later.',
  )
  expect(() => checkFee(99_999_999_999n, Networks.PUBLIC)).toThrow('The network asks 10000 XLM for this just now')
})

it('what takes money out of a pool may cost more, up to 5 XLM', () => {
  expect(() => checkFee('50000000', Networks.PUBLIC, MOST_FEE_OUT)).not.toThrow()
  expect(() => checkFee('50000001', Networks.PUBLIC, MOST_FEE_OUT)).toThrow('The network asks 5.01 XLM')
})

it('test money has no limit: that network is dear at times', () => {
  expect(() => checkFee('4000000000', Networks.TESTNET)).not.toThrow()
})
