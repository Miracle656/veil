// @stellar/stellar-sdk needs TextEncoder at module load; jsdom omits it.
import { TextEncoder, TextDecoder } from 'util'
Object.assign(globalThis, { TextEncoder, TextDecoder })

import { describeAnswer } from '../payPerUseAnswer'

// What the demo address really sends back after a payment.
const DEMO = JSON.stringify({
  message: 'This answer was paid for with x402 on Stellar testnet.',
  servedAt: '2026-11-30T16:13:01.595Z',
  paid: {
    amountUnits: '10000',
    asset: 'USDC (testnet)',
    payTo: 'GBTB4CT7MFEEWZAEPFU7K7DA5W466HLE6BSRGPD6B4KMEBRIG5P4RZMV',
    payer: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
    transaction: '2dc56113696d0e9f9deb361dd3a783f0be62a5409985fffc2c492c7595beeee0',
  },
})

describe('describeAnswer', () => {
  it('turns the demo answer into a sentence and labelled rows', () => {
    const shown = describeAnswer(DEMO)
    expect(shown.message).toBe('This answer was paid for with x402 on Stellar testnet.')
    const byLabel = Object.fromEntries(shown.rows.map((r) => [r.label, r.value]))
    expect(byLabel['Paid']).toBe('0.001 USDC (testnet)')
    expect(byLabel['Paid to']).toBe('GBTB4CT7MFEEWZAEPFU7K7DA5W466HLE6BSRGPD6B4KMEBRIG5P4RZMV')
    expect(byLabel['Transaction']).toBe('2dc56113696d0e9f9deb361dd3a783f0be62a5409985fffc2c492c7595beeee0')
    expect(byLabel['Served']).toBeTruthy()
  })

  // Breaks: a refused payment only says it was not confirmed, and why, and that nothing was charged, is folded away.
  it('says why a payment was refused, as the demo does when testnet asks more than its payment service pays', () => {
    const why = 'The payment service pays at most 0.005 XLM in network fees, and the test network asks for more at the moment. Nothing was charged.'
    expect(describeAnswer(JSON.stringify({ error: why, code: 'payment_failed' }))).toMatchObject({ message: why, rows: [] })
  })

  it('never shortens an address or a transaction', () => {
    const shown = describeAnswer(DEMO)
    for (const r of shown.rows.filter((x) => x.mono)) expect(r.value).not.toMatch(/\u2026|\.\.\./)
  })

  it('always keeps the exact text available', () => {
    expect(describeAnswer(DEMO).raw).toBe(DEMO)
  })

  it.each([
    ['plain text', 'hello there'],
    ['a page of HTML', '<html><body>hi</body></html>'],
    ['nothing', ''],
    ['a JSON list', '[1,2,3]'],
    ['a JSON number', '42'],
  ])('shows %s as it came, with no invented rows', (_label, raw) => {
    expect(describeAnswer(raw)).toEqual({ message: null, rows: [], raw })
  })

  it('ignores fields of the wrong kind rather than printing nonsense', () => {
    const shown = describeAnswer(JSON.stringify({ message: 7, servedAt: 'not a date', paid: { amountUnits: '-5', payTo: {}, transaction: null } }))
    expect(shown.message).toBeNull()
    expect(shown.rows).toEqual([])
  })

  it('shows the rate a payment in euros was priced at', () => {
    const shown = describeAnswer(
      JSON.stringify({ paid: { amountUnits: '9346', asset: 'EURC (testnet)', rate: "1 EURC = 1.0700 USD, from Veil's price guard" } }),
    )
    expect(shown.rows).toEqual([
      { label: 'Paid', value: '0.0009346 EURC (testnet)' },
      { label: 'Rate', value: "1 EURC = 1.0700 USD, from Veil's price guard" },
    ])
  })

  it('caps a very long message from someone else\u2019s server', () => {
    const shown = describeAnswer(JSON.stringify({ message: 'x'.repeat(5000) }))
    expect(shown.message).toHaveLength(300)
  })
})
