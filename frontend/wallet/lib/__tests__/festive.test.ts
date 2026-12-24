import { AIRTIME_CAMPAIGN, MARK_SNOW, isAirtimeFeeFree, isFestiveSeason } from '../festive'

const on = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12, 0, 0)

describe('isFestiveSeason', () => {
  it('runs from 1 December to 6 January', () => {
    expect(isFestiveSeason(on(2026, 12, 1))).toBe(true)
    expect(isFestiveSeason(on(2027, 1, 6))).toBe(true)
    expect(isFestiveSeason(on(2026, 11, 30))).toBe(false)
    expect(isFestiveSeason(on(2027, 1, 7))).toBe(false)
    expect(isFestiveSeason(on(2027, 6, 15))).toBe(false)
  })
})

describe('isAirtimeFeeFree', () => {
  it('is December only, and ends by itself', () => {
    expect(isAirtimeFeeFree(on(2026, 12, 1))).toBe(true)
    expect(isAirtimeFeeFree(on(2026, 12, 31))).toBe(true)
    expect(isAirtimeFeeFree(on(2026, 11, 30))).toBe(false)
    expect(isAirtimeFeeFree(on(2027, 1, 1))).toBe(false)
  })
})

describe('the campaign words', () => {
  it('promise only what the campaign gives', () => {
    const words = Object.values(AIRTIME_CAMPAIGN).join(' ')
    expect(words).toMatch(/No Veil fee on airtime/)
    expect(words).toMatch(/first 100/)
    expect(words).not.toMatch(/cashback|win|prize|draw|raffle/i)
  })
})

describe('the snow on the mark', () => {
  it('is one closed shape per bar, with no broken numbers', () => {
    expect(MARK_SNOW).toHaveLength(3)
    for (const d of MARK_SNOW) {
      expect(d.startsWith('M ')).toBe(true)
      expect(d.endsWith(' Z')).toBe(true)
      expect(d).not.toMatch(/NaN|undefined|Infinity/)
    }
  })
})
