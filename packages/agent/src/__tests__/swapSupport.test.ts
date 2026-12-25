import { readFileSync } from 'node:fs'
import { describe, expect, it } from '@jest/globals'
import { getSupportedSwapCodes, isSupportedSwapPair, SWAP_DEST_CODES } from '../agent.js'

const mobileSwapAssets = readFileSync(
  new URL('../../../../frontend/mobile/lib/swapAssets.ts', import.meta.url),
  'utf8',
)

function readMobileDestinationCodes(source: string): string[] {
  const match = source.match(/export const SWAP_DEST_CODES = \[([^\]]+)\] as const/)
  if (!match) throw new Error('Could not find SWAP_DEST_CODES in the mobile Swap screen source')
  return Array.from(match[1]!.matchAll(/'([^']+)'/g), (entry) => entry[1]!)
}

describe('agent swap support parity', () => {
  it('matches the mobile Swap screen destination codes', () => {
    expect([...SWAP_DEST_CODES]).toEqual(readMobileDestinationCodes(mobileSwapAssets))
  })

  it('offers every registered destination on mainnet, including USDY', () => {
    expect([...getSupportedSwapCodes('mainnet')]).toEqual([
      'XLM', 'USDC', 'USDT0', 'USDY', 'EURC', 'AQUA',
    ])
  })

  it('filters mainnet-only destinations on testnet', () => {
    expect([...getSupportedSwapCodes('testnet')]).toEqual(['XLM', 'USDC'])
    expect(isSupportedSwapPair('XLM', 'USDY', 'testnet')).toBe(false)
  })

  it('accepts supported distinct pairs and rejects unknown or identical codes', () => {
    expect(isSupportedSwapPair('XLM', 'USDT0', 'mainnet')).toBe(true)
    expect(isSupportedSwapPair('USDC', 'USDY', 'mainnet')).toBe(true)
    expect(isSupportedSwapPair('SCAM', 'USDC', 'mainnet')).toBe(false)
    expect(isSupportedSwapPair('XLM', 'XLM', 'mainnet')).toBe(false)
  })
})
