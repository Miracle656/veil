import { formatAbsoluteTimestamp } from '../vaultPresentation'

describe('vault timestamp presentation', () => {
  it('formats a maturity date with an explicit timezone', () => {
    const formatted = formatAbsoluteTimestamp(
      1_700_000_000,
      'en-US',
      'UTC',
    )
    expect(formatted).toContain('2023')
    expect(formatted).toMatch(/UTC|Coordinated Universal Time/)
  })
})
