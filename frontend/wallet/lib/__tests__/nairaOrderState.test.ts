import { cashOutStand, hasUsdc, isCashOutOver, isPurchaseOver, orderSecondsLeft, plainOrderStatus, purchaseOutcome, purchaseStand } from '../nairaOrderState'

const at = (status: string) => cashOutStand(status)

describe('how a cash-out stands, from the word of the server', () => {
  it('only "settled" says that the naira are in the account', () => {
    expect(at('settled')).toBe('paid')
    expect(at('SETTLED')).toBe('paid')
    for (const word of ['disbursed', 'order.completed', 'completed', 'Settled in treasury', 'disbursed, settled']) expect(at(word)).toBe('sent')
  })

  it.each(['disbursed', 'completed', 'Settled in treasury'])('goes on asking after "%s"', (word) => {
    expect(isCashOutOver(at(word), true)).toBe(false)
    expect(isCashOutOver(at(word), false)).toBe(false)
  })

  it.each(['refund_pending', 'awaiting_refund', 'refund requested', 'refund initiated', 'reversal_pending', 'refunding'])('"%s" has only begun', (word) => {
    expect(at(word)).toBe('returning')
    expect(isCashOutOver(at(word), true)).toBe(false)
  })

  it.each(['cancel_requested', 'cancellation_pending', 'cancelling'])('"%s" has only begun', (word) => {
    expect(at(word)).toBe('cancelling')
    expect(isCashOutOver(at(word), false)).toBe(false)
  })

  it.each(['settlement_pending', 'disbursement_processing', 'not settled', 'failed: requested again', 'processing', 'order.processing', 'partially_refunded', 'not refunded'])('"%s" is no ending', (word) => {
    expect(at(word)).toBe('moving')
    expect(isCashOutOver(at(word), true)).toBe(false)
  })

  it.each(['nonrefundable', 'a new word', 'unsuccessful', ''])('"%s" is not known, so nothing is made of it', (word) => {
    expect(at(word)).toBe('unknown')
    expect(isCashOutOver(at(word), true)).toBe(false)
    expect(hasUsdc(at(word))).toBe(false)
  })

  it.each(['failed: account not found', 'refund_failed', 'refund rejected', 'failed: refund timeout', 'declined', 'payout error'])('"%s" failed, and nothing came back', (word) => {
    expect(at(word)).toBe('failed')
    expect(isCashOutOver(at(word), true)).toBe(false)
  })

  it('knows who has to act before the money is there', () => {
    for (const word of ['initiated', 'processing: wallet worker on it..', 'pending', 'awaiting_deposit', 'waiting for deposit', 'payment not received', 'created', 'unpaid']) expect(at(word)).toBe('waiting')
    expect(at('processing: in bank queue')).toBe('bank')
  })

  it('reads the endings, also with the word for older apps behind them', () => {
    expect(at('refunded')).toBe('returned')
    expect(at('refunded (failed)')).toBe('returned')
    expect(at('refund (failed)')).toBe('returned')
    expect(at('refund completed')).toBe('returned')
    expect(at('timed out')).toBe('expired')
    expect(at('expired (timeout)')).toBe('expired')
    expect(at('timeout: payout never completed')).toBe('expired')
    expect(at('cancelled (failed)')).toBe('cancelled')
    expect(at('reversed (failed)')).toBe('cancelled')
    expect(at('failed')).toBe('failed')
    expect(at('rejected')).toBe('failed')
  })

  it('an order that failed with the USDC in it is asked about until they are accounted for', () => {
    for (const word of ['failed', 'cancelled', 'expired']) {
      expect(isCashOutOver(at(word), true)).toBe(false)
      expect(isCashOutOver(at(word), false)).toBe(true)
    }
    expect(isCashOutOver(at('refunded'), true)).toBe(true)
    expect(isCashOutOver(at('settled'), true)).toBe(true)
  })

  it('knows from the word that the USDC came in', () => {
    for (const word of ['processing: in bank queue', 'disbursed', 'settled', 'refund_pending']) expect(hasUsdc(at(word))).toBe(true)
    for (const word of ['initiated', 'cancel_requested', 'failed']) expect(hasUsdc(at(word))).toBe(false)
  })
})

describe('how a purchase stands, by the word of the server', () => {
  it.each([
    ['Settled in treasury (completed)', 'done'],
    ['Settled in treasury', 'done'],
    ['settled', 'done'],
    ['disbursed (completed)', 'done'],
    ['completed', 'done'],
    ['success', 'done'],
    ['delivered', 'done'],
    ['refund_pending', 'returning'],
    ['refunding', 'returning'],
    ['reversal_pending', 'returning'],
    ['refunded (failed)', 'returned'],
    ['cancel_requested', 'cancelling'],
    ['cancelled (failed)', 'failed'],
    ['failed', 'failed'],
    ['failed: biller rejected the number', 'failed'],
    ['timeout', 'failed'],
    ['expired (timeout)', 'failed'],
    ['initiated', 'waiting'],
    ['pending', 'waiting'],
    ['settlement_pending', 'moving'],
    ['processing', 'moving'],
    ['incomplete', 'moving'],
    ['a word nobody knows', 'moving'],
    ['', 'moving'],
    ['refund completed', 'returned'],
    ['refund_failed', 'failed'],
    ['failed: number not found', 'failed'],
  ])('%s is %s', (status, stand) => {
    expect(purchaseStand(status)).toBe(stand)
  })

  it('is over when it was delivered or the money came back, and a failed one only when nothing was paid', () => {
    expect(isPurchaseOver('done', true)).toBe(true)
    expect(isPurchaseOver('returned', true)).toBe(true)
    expect(isPurchaseOver('failed', false)).toBe(true)
    expect(isPurchaseOver('failed', true)).toBe(false)
    for (const stand of ['waiting', 'moving', 'returning', 'cancelling'] as const) expect(isPurchaseOver(stand, false)).toBe(false)
  })
})

it('says the same in a word or two', () => {
  expect(plainOrderStatus('settled', 'cashout')).toEqual({ label: 'Completed', tone: 'done' })
  expect(plainOrderStatus('disbursed', 'cashout')).toEqual({ label: 'Sent to the bank', tone: 'pending' })
  for (const kind of ['bill', 'buy'] as const) {
    expect(plainOrderStatus('disbursed', kind).label).toBe('Completed')
    expect(plainOrderStatus('refund completed', kind).label).toBe('Refunded')
    expect(plainOrderStatus('refund_pending', kind)).toEqual({ label: 'Being sent back', tone: 'pending' })
    for (const word of ['initiated', 'processing', 'a word nobody knows', '']) expect(plainOrderStatus(word, kind).label).toBe('Pending')
  }
})

it('says whether a purchase goes on, was delivered, or ended without that', () => {
  expect(['refund_pending', 'cancel_requested', 'unsuccessful', 'on-hold'].map(purchaseOutcome)).toEqual(Array(4).fill('pending'))
  expect(['completed-api', 'settled (completed)'].map(purchaseOutcome)).toEqual(['done', 'done'])
  expect(['refund completed', 'timeout', 'rejected'].map(purchaseOutcome)).toEqual(Array(3).fill('failed'))
})

it('counts down from ten minutes and stops at zero', () => {
  expect(orderSecondsLeft(1_000_000, 1_090_000)).toBe(510)
  expect(orderSecondsLeft(1_000_000, 1_900_000)).toBe(0)
  expect(orderSecondsLeft(null)).toBeNull()
})
