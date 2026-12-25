import { TextDecoder, TextEncoder } from 'util'

// The Stellar SDK, which the chart's data module loads, needs these.
Object.assign(globalThis, { TextDecoder, TextEncoder })

import { nameLines, type ChartLine } from '@/components/perps/PriceChart'

/** One pixel is 0.0001 of price, higher prices nearer the top. */
const y = (price: number) => Math.round((0.13 - price) * 10_000)

const guard: ChartLine = { price: 0.12, label: 'Guard price', tone: 'gold' }
const entry = (price: number): ChartLine => ({ price, label: 'Entry #12', tone: 'dim' })
const show = (price: number) => price.toFixed(5)
const texts = (lines: ChartLine[]) => nameLines(lines, y, show).rows.map((row) => row.names.map((n) => n.text))

describe("the names of the chart's lines", () => {
  it('names each line on its own row, with its price on the axis, when they are apart', () => {
    const lines = [entry(0.115), guard]
    expect(texts(lines)).toEqual([['Guard price'], ['Entry #12']])
    expect(nameLines(lines, y, show).chips).toEqual(lines)
  })

  it('shows both names for an order that has just opened at the guard price', () => {
    const lines = [entry(0.12), guard]
    expect(texts(lines)).toEqual([['Entry #12 0.12000', 'Guard price']])
    expect(nameLines(lines, y, show).chips).toEqual([guard])
  })

  it('puts the higher price first where two lines share a row', () => {
    expect(texts([entry(0.1193), guard])).toEqual([['Guard price', 'Entry #12 0.11930']])
    expect(texts([entry(0.1207), guard])).toEqual([['Entry #12 0.12070', 'Guard price']])
  })

  it('never draws two names or two prices over each other', () => {
    const lines = [entry(0.1215), { ...entry(0.1206), label: 'Entry #13' }, { ...entry(0.1188), label: 'Entry #14' }, guard]
    const { rows, chips } = nameLines(lines, y, show)
    expect(rows.flatMap((row) => row.names)).toHaveLength(lines.length)
    rows.slice(1).forEach((row, i) => expect(row.y - rows[i].y).toBeGreaterThanOrEqual(20))
    const ys = chips.map((l) => y(l.price)).sort((a, b) => a - b)
    ys.slice(1).forEach((at, i) => expect(at - ys[i]).toBeGreaterThanOrEqual(22))
  })
})
