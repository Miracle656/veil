import { readFileSync } from 'fs'
import { join } from 'path'
import { NIGERIAN_BANKS } from '../nigerianBanks'
import { BANK_MARK_CODES, POPULAR_BANKS, bankInitials, bankMark, highlight } from '../bankMarks'

const PUBLIC_DIR = join(__dirname, '..', '..', 'public')
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

describe('bank marks', () => {
  it('are keyed only by payout codes the bank table has', () => {
    const codes = new Set(NIGERIAN_BANKS.map((bank) => bank.code))
    for (const code of BANK_MARK_CODES) expect(codes.has(code)).toBe(true)
  })

  it('give every bank in the table a logo', () => {
    for (const bank of NIGERIAN_BANKS) expect(bankMark(bank.code).logo).not.toBeNull()
  })

  it('point at PNG files that ship with the wallet', () => {
    for (const code of BANK_MARK_CODES) {
      const logo = bankMark(code).logo!
      expect(logo).toMatch(/^\/banks\/[a-z0-9-]+\.png$/)
      const bytes = readFileSync(join(PUBLIC_DIR, logo))
      expect(bytes.subarray(0, 8).equals(PNG_MAGIC)).toBe(true)
    }
  })

  it('draw an unknown code as letters, never as another bank', () => {
    expect(bankMark('999999')).toEqual({ logo: null })
    expect(bankMark('constructor')).toEqual({ logo: null })
    expect(bankMark('toString')).toEqual({ logo: null })
  })

  it('offer the six popular banks as chips, in table order', () => {
    expect(POPULAR_BANKS.map((bank) => bankMark(bank.code).short)).toEqual([
      'Access', 'GTBank', 'Kuda', 'OPay', 'PalmPay', 'Moniepoint',
    ])
  })
})

describe('bankInitials', () => {
  it('reads two words as two letters and one word as one', () => {
    expect(bankInitials('First Bank')).toBe('FB')
    expect(bankInitials('UBA')).toBe('U')
  })

  it('uses the short name and the badge when there is one', () => {
    expect(bankInitials('Kuda Microfinance Bank', bankMark('090267'))).toBe('K')
    expect(bankInitials('GTBank', bankMark('058'))).toBe('GT')
  })

  it('never returns an empty disc', () => {
    expect(bankInitials('   ')).toBe('?')
  })
})

describe('highlight', () => {
  it('splits around the match and keeps the bank’s own casing', () => {
    expect(highlight('First Bank', 'fir')).toEqual([
      { text: 'Fir', hit: true },
      { text: 'st Bank', hit: false },
    ])
  })

  it('returns the whole name when nothing matches or nothing was typed', () => {
    expect(highlight('Wema Bank', 'zz')).toEqual([{ text: 'Wema Bank', hit: false }])
    expect(highlight('Wema Bank', '')).toEqual([{ text: 'Wema Bank', hit: false }])
  })
})
