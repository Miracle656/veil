// @stellar/stellar-sdk needs TextEncoder at module load; jsdom omits it.
import { TextEncoder, TextDecoder } from 'util'
Object.assign(globalThis, { TextEncoder, TextDecoder })

import * as React from 'react'
Object.assign(globalThis, { React })

import { render, screen } from '@testing-library/react'
import { useRouter } from 'next/navigation'
import { getSoroswapClient } from '@/lib/soroswap'
import SoroswapLiquidityPage from '../page'

jest.mock('next/navigation')
jest.mock('@/hooks/useInactivityLock')
jest.mock('@/lib/soroswap', () => ({
  getSoroswapClient: jest.fn(),
  getSoroswapNetwork: jest.fn(() => 'testnet'),
}))

const client = {
  getPoolByTokens: jest.fn(),
  getUserPositions: jest.fn(),
  addLiquidity: jest.fn(),
  removeLiquidity: jest.fn(),
}
const replace = jest.fn()

describe('SoroswapLiquidityPage flag gate', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    // The page resolves the flag once per build, at import time; with neither
    // variable set here it is off, which is the shipping default.
    delete process.env.NEXT_PUBLIC_SOROSWAP_LIQUIDITY_ENABLED
    delete process.env.NEXT_PUBLIC_SOROSWAP_LIQUIDITY_MAINNET
    ;(useRouter as jest.Mock).mockReturnValue({ push: jest.fn(), replace })
    ;(getSoroswapClient as jest.Mock).mockReturnValue(client)
  })

  it('renders only the unavailable notice when the flag is off', () => {
    render(<SoroswapLiquidityPage />)

    expect(screen.getByText('Soroswap liquidity is not available yet')).not.toBeNull()
    expect(screen.queryByText('Add liquidity')).toBeNull()

    // No pool or position request, no router redirect to the unlock screen,
    // and therefore no wallet prompt.
    expect(getSoroswapClient).not.toHaveBeenCalled()
    expect(client.getPoolByTokens).not.toHaveBeenCalled()
    expect(client.getUserPositions).not.toHaveBeenCalled()
    expect(client.addLiquidity).not.toHaveBeenCalled()
    expect(replace).not.toHaveBeenCalled()
  })
})
