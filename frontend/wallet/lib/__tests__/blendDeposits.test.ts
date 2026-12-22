/**
 * What went into a Blend position, kept on the device, and the interest it earned.
 */
import { depositedInto, forgetBlendDeposits, interestEarned, recordDeposit, recordWithdrawn, recordWithdrawnAll } from '../blendDeposits'

let mockNetwork = 'testnet'
jest.mock('../network', () => ({ getNetworkName: () => mockNetwork }))

beforeEach(() => {
  localStorage.clear()
  mockNetwork = 'testnet'
})

describe('what went into a Blend position', () => {
  it('adds up the deposits this device sent into a position it saw begin', () => {
    recordDeposit('GA', 'CPOOL', 'CUSDC', 100_000_000n, 0n)
    recordDeposit('GA', 'CPOOL', 'CUSDC', 50_000_000n, 100_000_400n)
    expect(depositedInto('GA', 'CPOOL', 'CUSDC')).toBe(150_000_000n)
  })

  it('does not know what went into a position that already held something it did not record', () => {
    recordDeposit('GA', 'CPOOL', 'CUSDC', 100_000_000n, 40_000_000n)
    expect(depositedInto('GA', 'CPOOL', 'CUSDC')).toBeNull()
    // Nor after a later deposit: the first amount is still missing.
    recordDeposit('GA', 'CPOOL', 'CUSDC', 100_000_000n, 140_000_000n)
    expect(depositedInto('GA', 'CPOOL', 'CUSDC')).toBeNull()
  })

  it('keeps each account, pool and asset apart', () => {
    recordDeposit('GA', 'CPOOL', 'CUSDC', 100n, 0n)
    recordDeposit('GB', 'CPOOL', 'CUSDC', 200n, 0n)
    recordDeposit('GA', 'COTHER', 'CUSDC', 300n, 0n)
    recordDeposit('GA', 'CPOOL', 'CXLM', 400n, 0n)
    expect(depositedInto('GA', 'CPOOL', 'CUSDC')).toBe(100n)
    expect(depositedInto('GB', 'CPOOL', 'CUSDC')).toBe(200n)
    expect(depositedInto('GA', 'COTHER', 'CUSDC')).toBe(300n)
    expect(depositedInto('GA', 'CPOOL', 'CXLM')).toBe(400n)
  })

  it('starts again once the position is withdrawn in full', () => {
    recordDeposit('GA', 'CPOOL', 'CUSDC', 100n, 40n)
    recordWithdrawnAll('GA', 'CPOOL', 'CUSDC')
    expect(depositedInto('GA', 'CPOOL', 'CUSDC')).toBeNull()
    recordDeposit('GA', 'CPOOL', 'CUSDC', 70n, 0n)
    expect(depositedInto('GA', 'CPOOL', 'CUSDC')).toBe(70n)
  })

  it('keeps each network apart, and forgets only the active one with its wallet', () => {
    recordDeposit('GA', 'CPOOL', 'CUSDC', 100n, 0n)
    mockNetwork = 'mainnet'
    expect(depositedInto('GA', 'CPOOL', 'CUSDC')).toBeNull()
    recordDeposit('GA', 'CPOOL', 'CUSDC', 500n, 0n)
    forgetBlendDeposits()
    expect(depositedInto('GA', 'CPOOL', 'CUSDC')).toBeNull()
    mockNetwork = 'testnet'
    expect(depositedInto('GA', 'CPOOL', 'CUSDC')).toBe(100n)
  })

  it('is less what came out when only a part did, so the interest stays right', () => {
    recordDeposit('GA', 'CPOOL', 'CUSDC', 100n, 0n)
    recordWithdrawn('GA', 'CPOOL', 'CUSDC', 30n)
    expect(depositedInto('GA', 'CPOOL', 'CUSDC')).toBe(70n)
    // Worth 108 before, 78 after: 8 of interest both times.
    expect(interestEarned(78n, depositedInto('GA', 'CPOOL', 'CUSDC'))).toBe(8n)
  })

  it('is not known once as much came out as went in, or when it was not known before', () => {
    recordDeposit('GA', 'CPOOL', 'CUSDC', 100n, 0n)
    recordWithdrawn('GA', 'CPOOL', 'CUSDC', 100n)
    expect(depositedInto('GA', 'CPOOL', 'CUSDC')).toBeNull()
    recordDeposit('GA', 'CPOOL', 'CUSDC', 50n, 8n)
    expect(depositedInto('GA', 'CPOOL', 'CUSDC')).toBeNull()
    recordWithdrawn('GA', 'COTHER', 'CUSDC', 1n)
    expect(depositedInto('GA', 'COTHER', 'CUSDC')).toBeNull()
  })

  it('is forgotten with the wallet', () => {
    recordDeposit('GA', 'CPOOL', 'CUSDC', 100n, 0n)
    forgetBlendDeposits()
    expect(depositedInto('GA', 'CPOOL', 'CUSDC')).toBeNull()
  })

  it('reads a damaged record as not known', () => {
    localStorage.setItem('veil_blend_deposits:testnet', '["not", "a record"]')
    expect(depositedInto('GA', 'CPOOL', 'CUSDC')).toBeNull()
  })
})

describe('the interest a position earned', () => {
  it('is what it is worth now, less what went in', () => {
    expect(interestEarned(107_973_558n, 100_000_000n)).toBe(7_973_558n)
  })

  it('is not shown when what went in is not known', () => {
    expect(interestEarned(107_973_558n, null)).toBeNull()
  })

  it('is none, not a loss, when the position is worth less than went in', () => {
    // A deposit's bTokens are rounded down, so right after it the position is worth a little less.
    expect(interestEarned(99_999_999n, 100_000_000n)).toBe(0n)
  })
})
