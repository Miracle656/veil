/** The receipt of a swap: what the ledger says that it gave and cost. */
import { TextEncoder, TextDecoder } from 'util'
Object.assign(globalThis, { TextEncoder, TextDecoder })

import { VEIL_FEE_ACCOUNT } from '../platformFee'
import { readSwapReceipt, receiptOf } from '../swapReceipt'

const me = 'G' + 'A'.repeat(55)
const issuer = 'G' + 'B'.repeat(55)
const usdc = { code: 'USDC', issuer }
const xlm = { code: 'XLM', issuer: null }
const transaction = { fee_charged: '300' }
const isUsdc = { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: issuer }
const swapped = { type: 'path_payment_strict_send', to: me, amount: '4.6341244', ...isUsdc, transaction }
const body = (...records: unknown[]) => ({ _embedded: { records } })

describe('receiptOf', () => {
  it('reads what a swap on Stellar’s own exchange gave, the network’s fee and Veil’s', () => {
    const fee = { type: 'payment', to: VEIL_FEE_ACCOUNT, asset_type: 'native', amount: '0.1500000', transaction }
    expect(receiptOf(body({ type: 'change_trust', transaction }, swapped, fee), me, usdc)).toEqual({ got: 46_341_244n, networkFee: 300n, veilFee: 1_500_000n })
  })

  it('adds up what a contract paid out, and nothing that went elsewhere', () => {
    const moved = [
      { to: 'C' + 'A'.repeat(55), asset_type: 'native', amount: '10.0000000' },
      { to: me, ...isUsdc, amount: '1.5000000' },
      { to: me, ...isUsdc, amount: '0.2500000' },
      { to: me, asset_type: 'native', amount: '7.0000000' },
    ]
    expect(receiptOf(body({ type: 'invoke_host_function', asset_balance_changes: moved, transaction }), me, usdc)).toMatchObject({ got: 17_500_000n, veilFee: 0n })
  })

  it.each([
    ['another account was paid', { ...swapped, to: issuer }, usdc],
    ['another coin of the same name was paid', { ...swapped, asset_issuer: me }, usdc],
    ['another coin was paid', swapped, xlm],
  ])('is nothing when %s', (_, operation, coin) => expect(receiptOf(body(operation), me, coin)).toBeNull())

  it.each([null, {}, { _embedded: { records: 'x' } }, body()])('is nothing for %j', (answer) => expect(receiptOf(answer, me, usdc)).toBeNull())
})

describe('readSwapReceipt', () => {
  const read = () => readSwapReceipt({ horizonUrl: 'https://horizon.invalid', hash: 'ab', account: me, coin: usdc, wait: 0 })
  const answers = (...list: (() => unknown)[]) => (globalThis.fetch = jest.fn(async () => (list.length > 1 ? list.shift()! : list[0])()) as unknown as typeof fetch)
  const late = () => ({ ok: false, status: 404 })

  it('asks again while the ledger has not heard of it', async () => {
    const asked = answers(late, () => { throw new Error('offline') }, () => ({ ok: true, json: async () => body(swapped) }))
    expect(await read()).toMatchObject({ got: 46_341_244n })
    expect(asked).toHaveBeenCalledTimes(3)
  })

  it('stops after a few times, and says that it could not', async () => {
    const asked = answers(late)
    expect(await read()).toBeNull()
    expect(asked).toHaveBeenCalledTimes(5)
  })
})
