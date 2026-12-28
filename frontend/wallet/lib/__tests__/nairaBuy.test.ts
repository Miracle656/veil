import { parseSwapPrefill } from '../../app/swap/direction'
import { DELIVERED_COIN, convertPath, convertibleXlm, parseBuyWant, onrampStage } from '../nairaBuy'

describe('buying USDC with naira', () => {
  it('always orders XLM, the only coin the naira service delivers', () => {
    expect(DELIVERED_COIN).toBe('xlm')
  })

  it('reads a stored choice, falling back to USDC', () => {
    expect(parseBuyWant('xlm')).toBe('xlm')
    expect(parseBuyWant('usdc')).toBe('usdc')
    expect(parseBuyWant(null)).toBe('usdc')
    expect(parseBuyWant('btc')).toBe('usdc')
  })

  it('keeps 2 XLM back when converting', () => {
    expect(convertibleXlm(25.3337914)).toBe('23.33')
    expect(convertibleXlm(2)).toBeNull()
    expect(convertibleXlm(1.2)).toBeNull()
    expect(convertibleXlm(NaN)).toBeNull()
  })

  it('opens Swap on XLM to USDC with the amount the Swap screen can read', () => {
    const path = convertPath(25.3337914)
    const prefill = parseSwapPrefill(path.slice(path.indexOf('?')))
    expect(prefill.from).toBe('XLM')
    expect(prefill.to).toBe('USDC')
    expect(prefill.amount).toBe('23.33')
  })

  it('names no amount when too little arrived to convert', () => {
    expect(convertPath(1.5)).toBe('/swap?from=XLM&to=USDC')
  })
})

describe('onrampStage', () => {
  it.each([
    ['pending', 600, 'waiting'],
    ['initiated', 600, 'waiting'],
    ['unpaid', 600, 'waiting'],
    ['pending', 0, 'expired'],
    ['pending', -5, 'expired'],
    ['', 600, 'unclear'],
    ['transmitting', 600, 'unclear'],
    ['incomplete', 0, 'unclear'],
    ['unsuccessful', 600, 'unclear'],
    ['expired (timeout)', 600, 'expired'],
    ['processing', 600, 'moving'],
    // What moves is not over with its time.
    ['processing', 0, 'moving'],
    ['not settled', 600, 'moving'],
    ['refund_pending', 0, 'returning'],
    ['cancel_requested', 600, 'cancelling'],
    ['refunded', 600, 'returned'],
    ['refund completed', 600, 'returned'],
    ['failed', 600, 'failed'],
    ['refund_failed', 600, 'failed'],
    ['completed', 600, 'done'],
    ['SUCCESS', 600, 'done'],
    ['disbursed', 600, 'done'],
    ['settled', 0, 'done'],
  ])('"%s" with %s seconds left is %s', (word, left, stage) => {
    expect(onrampStage(word, left)).toBe(stage)
  })
})

describe('usdcBuyLine', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { usdcBuyLine } = require('../nairaBuy') as typeof import('../nairaBuy')

  it('says the USDC amount once the market has answered', () => {
    expect(usdcBuyLine({ boughtXlm: 37.1156, usdcQuote: 6.5234, quoting: false })).toBe('You get about 6.52 USDC')
  })

  it('never shows an XLM figure as the answer for someone buying USDC', () => {
    for (const quoting of [true, false]) {
      for (const usdcQuote of [null, 6.5]) {
        expect(usdcBuyLine({ boughtXlm: 37.1156, usdcQuote, quoting })).not.toMatch(/37\.1/)
      }
    }
  })

  it('says it is working while the price is fetched', () => {
    expect(usdcBuyLine({ boughtXlm: 37.1156, usdcQuote: null, quoting: true })).toMatch(/Working out/)
  })

  it('says so when there is no price, and that they can still continue', () => {
    const line = usdcBuyLine({ boughtXlm: 37.1156, usdcQuote: null, quoting: false })
    expect(line).toMatch(/Could not get a USDC price/)
    expect(line).toMatch(/still continue/)
  })

  it('warns when the amount is too small to leave anything to swap', () => {
    expect(usdcBuyLine({ boughtXlm: 1.5, usdcQuote: null, quoting: false })).toMatch(/Too little to swap/)
    expect(usdcBuyLine({ boughtXlm: 2, usdcQuote: null, quoting: true })).toMatch(/Too little to swap/)
  })

  it('asks for an amount when there is none', () => {
    expect(usdcBuyLine({ boughtXlm: null, usdcQuote: null, quoting: false })).toMatch(/Enter an amount/)
    expect(usdcBuyLine({ boughtXlm: 0, usdcQuote: null, quoting: false })).toMatch(/Enter an amount/)
  })

  it('does not present a zero or broken quote as an amount', () => {
    expect(usdcBuyLine({ boughtXlm: 37, usdcQuote: 0, quoting: false })).not.toMatch(/You get about/)
    expect(usdcBuyLine({ boughtXlm: 37, usdcQuote: NaN, quoting: false })).not.toMatch(/You get about/)
  })
})
