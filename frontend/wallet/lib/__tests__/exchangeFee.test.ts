/**
 * @jest-environment node
 *
 * What Activity takes for the fee of Stellar's own exchange, and what it leaves a payment.
 */
import { exchangeFees, givenFor, isOwnSwap, type PaymentOperation } from '../exchangeFee'
import { VEIL_FEE_ACCOUNT } from '../platformFee'
import { USDC, payment, swapWithQuarter, swapWithTenth } from './fixtures/exchange'

const people = { me: 'GME', exchange: 'GEXCHANGE', friend: 'GFRIEND', other: 'GOTHER', issuer: 'GISSUER' }
const mine = new Set(['GME', 'CWALLET'])
const [swap, fee] = swapWithQuarter(people).operations
/** A payment in the transaction of the swap. */
const paid = (to: string, units: bigint, more: object = {}): PaymentOperation => ({ ...payment('GME', to, USDC, units), transaction_hash: swap.transaction_hash, ...more })
const feesOf = (...operations: PaymentOperation[]) => [...exchangeFees(operations, mine)]

describe('the fee of the exchange', () => {
  it('is the small payment beside a swap, and part of what was given', () => {
    expect(feesOf(swap, fee)).toEqual([[swap, fee]])
    expect(givenFor(swap, fee)).toBe('9.3735629')
    const [large, tenth] = swapWithTenth(people).operations
    expect(feesOf(large, tenth)).toEqual([[large, tenth]])
    expect(givenFor(large, tenth)).toBe('152277.8529544')
    expect(givenFor(swap)).toBe('9.3501290')
  })

  it.each([
    ['of another transaction', { ...fee, transaction_hash: 'another' }],
    ['from another account', { ...fee, from: 'CWALLET' }],
    ['to the person', { ...fee, to: 'CWALLET' }],
    ['to Veil', { ...fee, to: VEIL_FEE_ACCOUNT }],
    ['in another coin', paid('GEXCHANGE', 1n, { asset_type: 'native', asset_code: undefined, asset_issuer: undefined })],
    ['in a coin of the same name', { ...fee, asset_issuer: 'GISSUER' }],
    ['of more than half a percent of the whole', paid('GEXCHANGE', 469_856n)],
    ['by way of another coin', { ...fee, type: 'path_payment_strict_send' }],
  ])('is not a payment %s', (_, one) => {
    expect(feesOf(swap, one)).toEqual([])
    expect(feesOf(one, swap)).toEqual([])
  })

  it('goes up to half a percent of the whole', () => {
    expect(feesOf(swap, paid('GEXCHANGE', 469_855n))).toHaveLength(1)
  })

  it('is the nearest behind the swap, or else the nearest before it', () => {
    const friend = paid('GFRIEND', 1n)
    expect(feesOf(friend, swap, fee)).toEqual([[swap, fee]])
    expect(feesOf(swap, fee, friend)).toEqual([[swap, fee]])
    expect(feesOf(friend, fee, swap)).toEqual([[swap, fee]])
  })

  it('belongs to one swap', () => {
    const second = { ...swap }
    expect(feesOf(swap, second, fee)).toEqual([[swap, fee]])
    const its = { ...fee }
    expect(feesOf(swap, fee, second, its)).toEqual([[swap, fee], [second, its]])
  })

  it('is only beside a swap of the person: what goes to somebody else is no swap', () => {
    const [sent, received] = [{ ...swap, to: 'GFRIEND' }, { ...swap, from: 'GFRIEND' }]
    expect([swap, { ...swap, to: 'CWALLET' }, sent, received, fee].map((one) => isOwnSwap(one, mine))).toEqual([true, true, false, false, false])
    expect(feesOf(sent, fee)).toEqual([])
    expect(feesOf(received, fee)).toEqual([])
  })
})
