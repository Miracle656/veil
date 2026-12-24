/** The Agent limits screen from start to finish, with a stand-in for the network. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
// @stellar/stellar-sdk needs these at module load; jsdom omits them.
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, fireEvent, render, screen } from '@testing-library/react'

import { AgentLimits } from '../../app/agent-limits/AgentLimits'
import * as agentLimits from '../../lib/v2/agentLimits'

const mockShops = ['Cafe', 'Bookshop', 'Market'].map((name) => ({ name, address: `G${name.toUpperCase()}`.padEnd(56, 'A') }))
const [cafe, bookshop] = mockShops
const mockReceipt = { hash: 'ab'.repeat(32), feeXlm: 0.01, instructions: 0, txBytes: 0 }

jest.mock('../../lib/testnetStorage', () => ({ storageIsDear: async () => false }))
jest.mock('../../lib/v2/passkey', () => ({
  walletPasskey: () => ({ credentialId: new Uint8Array(), publicKey: new Uint8Array(65), source: 'wallet' }),
  createTestPasskey: jest.fn(),
}))
jest.mock('../../lib/v2/test', () => ({
  FUND_XLM: 20,
  startSession: async () => ({ main: {}, relay: {}, deployment: { recipientAllowlistPolicy: 'C' } }),
  createMainAccount: async () => ({ address: 'C'.padEnd(56, 'W'), deploy: mockReceipt, keygenMs: 1 }),
}))
jest.mock('../../lib/v2/agentLimits', () => ({
  ...jest.requireActual('../../lib/v2/agentLimits'),
  makeShops: async () => mockShops,
  grantAgentKey: async () => mockReceipt,
  changeList: async () => mockReceipt,
  agentBuys: jest.fn(),
  snapshot: jest.fn(),
}))
const network = jest.mocked(agentLimits)

/** What the network holds: the list, and what each shop has had. */
function holds(list: string[], received: Record<string, number> = {}) {
  const none = Object.fromEntries(mockShops.map(({ address }) => [address, 0]))
  network.snapshot.mockResolvedValue({ walletXlm: 20, list, received: { ...none, ...received } })
}

const press = (name: string) => act(async () => void fireEvent.click(screen.getByRole('button', { name })))
const card = (name: string) => screen.getByText(name, { selector: '.veil-shop__name' }).closest('li')!
const figure = (label: string) => screen.getByText(label, { selector: 'p, span, dt' }).nextElementSibling!.textContent

beforeEach(async () => {
  Object.assign(globalThis, { fetch: async () => ({ json: async () => ({ ready: false }) }) })
  holds([cafe.address])
  render(<AgentLimits />)
  await press('Use my Veil passkey')
  await press('Create the test wallet')
  await press('Give the agent its key')
})

describe('Agent limits', () => {
  it('does not say a shop is off the list once it has been added', async () => {
    network.agentBuys.mockResolvedValueOnce({ done: false, refusal: 'not-listed' })
    await press('Buy for 1 XLM from Bookshop')
    expect(card('Bookshop').textContent).toContain('Not on your list')
    expect(card('Bookshop').textContent).toContain('Refused by the wallet.')

    holds([cafe.address, bookshop.address])
    await press('Add Bookshop')
    expect(card('Bookshop').textContent).toContain('On your list')
    expect(card('Bookshop').textContent).toContain('Bookshop was not on the list.')
    expect(card('Bookshop').textContent).not.toContain('is not on the list')
  })

  it('claims no amounts when the read after a purchase fails, and reads again when asked', async () => {
    expect(figure('Spent by the agent')).toBe('0 XLM')
    network.agentBuys.mockResolvedValueOnce({ done: true, item: 'A coffee', hash: 'cd'.repeat(32), feeXlm: 0.01 })
    network.snapshot.mockRejectedValueOnce(new Error('timeout'))
    await press('Buy for 1 XLM from Cafe')
    expect(card('Cafe').textContent).toContain('Bought from Cafe over x402 for 1 XLM')
    expect(figure('Spent by the agent')).toBe('—')
    expect(figure('Balance')).toBe('—')
    expect(document.body.textContent).toContain('— of 5 XLM spent')

    holds([cafe.address], { [cafe.address]: 1 })
    await press('Try again')
    expect(figure('Spent by the agent')).toBe('1 XLM')
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })

  it('claims no total when one shop could not be read', async () => {
    network.agentBuys.mockResolvedValueOnce({ done: true, item: 'A coffee', hash: 'cd'.repeat(32), feeXlm: 0.01 })
    network.snapshot.mockResolvedValueOnce({ walletXlm: 19, list: [cafe.address], received: { [bookshop.address]: 0 } })
    await press('Buy for 1 XLM from Cafe')
    expect(figure('Balance')).toBe('19 XLM')
    expect(figure('Spent by the agent')).toBe('—')
    screen.getByRole('button', { name: 'Try again' })
  })
})
