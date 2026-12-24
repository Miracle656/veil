/** What stands around a page opened by a link: the mode switch and the network's name agree with it. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { fireEvent, render, screen } from '@testing-library/react'

const mockAt = { path: '/perps' }
const mockRouter = { push: jest.fn(), prefetch: jest.fn() }
jest.mock('next/navigation', () => ({ useRouter: () => mockRouter, usePathname: () => mockAt.path }))
const mockNetwork: { name: 'testnet' | 'mainnet' } = { name: 'mainnet' }
const mockSetNetwork = jest.fn()
jest.mock('../../lib/network', () => ({
  ...jest.requireActual('../../lib/network'),
  getNetworkName: () => mockNetwork.name,
  setActiveNetwork: (...args: unknown[]) => mockSetNetwork(...args),
}))
jest.mock('../../hooks/useMainnetReady', () => ({ useMainnetReady: () => true }))

import { ModeSwitch } from '../ModeSwitch'
import { NetworkSwitcher } from '../NetworkSwitcher'
import { TestnetMark } from '../TestnetMark'

const radio = (name: string) => screen.getByRole('radio', { name })
const pressed = () => screen.getAllByRole('button').filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent)

beforeEach(() => {
  jest.clearAllMocks()
  document.documentElement.removeAttribute('data-wallet-mode')
  Object.assign(mockNetwork, { name: 'mainnet' })
})

it.each([
  ['/perps', 'DeFi'],
  ['/agent-limits', 'DeFi'],
  ['/receive/other-chain', 'Basic'],
  ['/dashboard', 'Basic'],
])('on %s the switch is on %s', (path, mode) => {
  mockAt.path = path
  render(<ModeSwitch />)
  expect(pressed()).toEqual([mode])
})

// Breaks: Agent limits says "On testnet" while the switch beside it says Mainnet.
it('names testnet on a screen that is on testnet by itself, and Mainnet leads to where the wallet is', () => {
  mockAt.path = '/agent-limits'
  render(<><TestnetMark /><NetworkSwitcher /></>)
  expect(radio('Testnet').getAttribute('aria-checked')).toBe('true')
  screen.getByText('This page is always on testnet.')
  screen.getByText('Testnet', { selector: 'strong' })
  expect(screen.queryByText('Back to mainnet')).toBeNull()
  fireEvent.click(radio('Mainnet'))
  expect(mockRouter.push).toHaveBeenCalledWith('/dashboard')
  expect(mockSetNetwork).not.toHaveBeenCalled()
})

it('names the network the wallet is on everywhere else', () => {
  mockAt.path = '/perps'
  render(<><TestnetMark /><NetworkSwitcher /></>)
  expect(radio('Mainnet').getAttribute('aria-checked')).toBe('true')
  expect(document.querySelector('.veil-testnet')).toBeNull()
  fireEvent.click(radio('Testnet'))
  expect(mockSetNetwork).toHaveBeenCalledWith('testnet')
})
