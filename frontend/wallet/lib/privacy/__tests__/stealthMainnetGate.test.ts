/**
 * @jest-environment node
 */
import { assertStealthEnabled, isStealthEnabled, StealthFeatureDisabledError } from '../config'

describe('the stealth flag can never be on for mainnet', () => {
  const saved = process.env.NEXT_PUBLIC_STEALTH_FEATURE_FLAG

  afterEach(() => {
    if (saved === undefined) delete process.env.NEXT_PUBLIC_STEALTH_FEATURE_FLAG
    else process.env.NEXT_PUBLIC_STEALTH_FEATURE_FLAG = saved
  })

  it.each(['1', 'true'])('is off on mainnet even when the build sets the flag to %s', (value) => {
    process.env.NEXT_PUBLIC_STEALTH_FEATURE_FLAG = value
    expect(isStealthEnabled('mainnet')).toBe(false)
    // The same build does turn it on for testnet, so this is the network, not the flag.
    expect(isStealthEnabled('testnet')).toBe(true)
  })

  it('is off on both networks without the flag', () => {
    delete process.env.NEXT_PUBLIC_STEALTH_FEATURE_FLAG
    expect(isStealthEnabled('mainnet')).toBe(false)
    expect(isStealthEnabled('testnet')).toBe(false)
  })

  it.each(['0', 'false', 'yes', 'on', ''])('treats %p as off', (value) => {
    process.env.NEXT_PUBLIC_STEALTH_FEATURE_FLAG = value
    expect(isStealthEnabled('testnet')).toBe(false)
  })

  it('refuses a stealth operation when it is off', () => {
    delete process.env.NEXT_PUBLIC_STEALTH_FEATURE_FLAG
    expect(() => assertStealthEnabled('sending')).toThrow(StealthFeatureDisabledError)
  })
})
