import { formatHeld, formatTokenAmount, formatTxAmount } from '../formatTxAmount'

describe('formatTxAmount', () => {
  it('drops the trailing zeros Horizon adds', () => {
    expect(formatTxAmount('250.0000000')).toBe('250')
    expect(formatTxAmount('12.5000000')).toBe('12.5')
  })

  it('keeps every significant decimal', () => {
    expect(formatTxAmount('0.0000001')).toBe('0.0000001')
    expect(formatTxAmount('3.1415926')).toBe('3.1415926')
  })

  it('groups thousands without rounding a large amount', () => {
    expect(formatTxAmount('1000.0000000')).toBe('1,000')
    expect(formatTxAmount('922337203685.4775807')).toBe('922,337,203,685.4775807')
  })

  it('leaves anything that is not a plain decimal as it came', () => {
    expect(formatTxAmount('unknown')).toBe('unknown')
    expect(formatTxAmount('-40.0000000')).toBe('-40')
  })
})

describe('formatTokenAmount', () => {
  it('shows at most four decimals for a whole-unit balance, without trailing zeros', () => {
    expect(formatTokenAmount('1240.5000000')).toBe('1,240.5')
    expect(formatTokenAmount('182.4500000')).toBe('182.45')
    expect(formatTokenAmount('85')).toBe('85')
    expect(formatTokenAmount(1234567.123456)).toBe('1,234,567.1235')
  })

  it('keeps seven decimals below 1, so a real amount never reads as 0', () => {
    expect(formatTokenAmount('0.0000123')).toBe('0.0000123')
    expect(formatTokenAmount(0.5)).toBe('0.5')
    expect(formatTokenAmount('0')).toBe('0')
  })

  it('handles negatives and leaves non-numbers as they came', () => {
    expect(formatTokenAmount(-12.5)).toBe('-12.5')
    expect(formatTokenAmount('not a number')).toBe('not a number')
  })
})

describe('formatHeld', () => {
  it.each([
    ['64.2499999', '64.2499'],
    ['9998.4999800', '9,998.4999'],
    ['250.0000000', '250'],
    ['10.0000100', '10'],
    ['64', '64'],
    ['0.1234567', '0.1234567'],
    ['0.0000009', '0.0000009'],
    ['0.0000000', '0'],
  ])('says %s as %s, and never as more', (held, said) => {
    expect(formatHeld(held)).toBe(said)
    expect(Number(said.replace(/,/g, ''))).toBeLessThanOrEqual(Number(held))
  })
})
