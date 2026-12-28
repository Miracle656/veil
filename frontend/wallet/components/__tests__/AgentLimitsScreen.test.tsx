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

const mockNetwork: { name: 'testnet' | 'mainnet' } = { name: 'testnet' }
jest.mock('../../lib/network', () => ({ ...jest.requireActual('../../lib/network'), getNetworkName: () => mockNetwork.name }))
jest.mock('../../lib/testnetStorage', () => ({ storageIsDear: async () => false }))
jest.mock('../../lib/v2/passkey', () => ({
  walletPasskey: () => ({ credentialId: new Uint8Array(), publicKey: new Uint8Array(65), source: 'wallet' }),
  createTestPasskey: jest.fn(),
}))
const mockWallet = 'C'.padEnd(56, 'W')
const mockCreate = jest.fn()
jest.mock('../../lib/v2/test', () => ({
  FUND_XLM: 20,
  NoPrfError: class NoPrfError extends Error {},
  startSession: async (passkey: unknown) => ({
    passkey,
    main: { address: mockWallet },
    relay: {},
    deployment: { recipientAllowlistPolicy: 'CLIST', spendingLimitPolicy: 'CLIMIT' },
  }),
  createMainAccount: (...args: unknown[]) => mockCreate(...args),
}))
jest.mock('../../lib/v2/agentLimits', () => ({
  ...jest.requireActual('../../lib/v2/agentLimits'),
  makeShops: async () => mockShops,
  grantAgentKey: async () => mockReceipt,
  changeList: async () => mockReceipt,
  agentBuys: jest.fn(),
  agentAddsToList: jest.fn(),
  askAssistant: jest.fn(),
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

const made = { address: mockWallet, deploy: mockReceipt, keygenMs: 1 }
/** Up to the test wallet, on a server that runs the assistant or not. */
async function begin(ready = false) {
  Object.assign(globalThis, { fetch: async () => ({ json: async () => ({ ready }) }) })
  holds([cafe.address])
  render(<AgentLimits />)
  await press('Use my Veil passkey')
}
async function withKey(ready = false) {
  await begin(ready)
  await press('Create the test wallet')
  await press('Give the agent its key')
}
beforeEach(() => mockCreate.mockReset().mockResolvedValue(made))

describe('a button that failed', () => {
  // Breaks: a passkey without PRF is told that this browser has no passkeys, at the far end of the page.
  it('says beside it what the passkey lacks and what to use, and goes on with another one', async () => {
    const { NoPrfError } = jest.requireMock('../../lib/v2/test')
    await begin()
    mockCreate.mockRejectedValueOnce(new NoPrfError('This passkey cannot derive keys. What stores it does not support that yet.'))
    await press('Create the test wallet')
    const said = screen.getByRole('alert')
    expect(said.textContent).toMatch(/^This passkey cannot derive keys\. What stores it does not support that yet\. Use one kept in Google Password Manager/)
    expect(said.parentElement!.textContent).toContain('Create the test wallet')

    const another = { credentialId: new Uint8Array([2]), publicKey: new Uint8Array(65), source: 'test' }
    jest.requireMock('../../lib/v2/passkey').createTestPasskey.mockResolvedValueOnce(another)
    await press('Make another passkey')
    expect(screen.queryByRole('alert')).toBeNull()
    await press('Create the test wallet')
    expect(mockCreate.mock.calls[1][0].passkey).toBe(another)
    screen.getByText('Now give the agent its key')
  })

  it('says anything else beside it too, until the next press', async () => {
    await begin()
    mockCreate.mockRejectedValueOnce(new Error('The network did not accept the transaction.'))
    await press('Create the test wallet')
    expect(screen.getByRole('alert').textContent).toBe('The network did not accept the transaction.')
    await press('Create the test wallet')
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('with the assistant', () => {
  const says = (reply: string) => network.askAssistant.mockResolvedValueOnce(reply)
  const chips = () => Array.from(screen.getByTestId('assistant').querySelectorAll('.veil-chip'), (chip) => chip.textContent)

  it('puts it before the shops, and leads the third step to it', async () => {
    await withKey(true)
    const panel = screen.getByRole('region', { name: 'What the agent does' })
    expect(panel.querySelector('h2')!.textContent).toBe("Ask Veil's assistant to shop")
    expect(document.activeElement).toBe(panel.querySelector('h2'))
    const last = screen.getByRole('list', { name: 'Steps' }).lastElementChild!
    expect(last.getAttribute('aria-current')).toBe('step')
    expect(last.querySelector('a')!.getAttribute('href')).toBe(`#${panel.id}`)
  })

  it('keeps the sentences after an answer, with the one that fits once a refused shop is on the list', async () => {
    await withKey(true)
    expect(chips()).toEqual(['Get me lunch and something to read', 'Buy some fresh fruit'])
    network.agentBuys.mockResolvedValueOnce({ done: false, refusal: 'not-listed', code: 4203 })
    network.askAssistant.mockImplementationOnce(async (_question, buy) => {
      await buy('Bookshop')
      return 'The wallet refused the Bookshop.'
    })
    await press('Get me lunch and something to read')
    await press('Ask')
    screen.getByText('The wallet refused the Bookshop.')
    // The proof stands with the answer too, and only for what this question led to.
    const proofs = () => screen.getByTestId('assistant-answer').querySelectorAll('.veil-outcome__why')
    expect(proofs()).toHaveLength(1)
    network.agentBuys.mockResolvedValueOnce({ done: false, refusal: 'not-listed', code: 4203 })
    await press('Buy for 1 XLM from Bookshop')
    expect(proofs()).toHaveLength(1)
    expect(chips()).toEqual(['Get me lunch and something to read', 'Buy some fresh fruit'])

    holds([cafe.address, bookshop.address])
    await press('Add Bookshop')
    expect(chips()[0]).toBe('Now get me something to read')

    network.agentBuys.mockResolvedValueOnce({ done: true, item: 'A field guide', hash: 'cd'.repeat(32), feeXlm: 0.01 })
    await press('Buy for 1 XLM from Bookshop')
    expect(chips()).not.toContain('Now get me something to read')
    says('Bought.')
    await press('Buy some fresh fruit')
    await press('Ask')
    expect(proofs()).toHaveLength(0)
  })

  it('stands last, saying so, on a server that does not run it', async () => {
    await withKey()
    const panel = screen.getByRole('region', { name: 'What the agent does' })
    expect(panel.querySelector('h2')!.textContent).toBe('What the agent does')
    expect(panel.lastElementChild).toBe(screen.getByTestId('assistant'))
  })
})

// Breaks: a refusal reads as the page's own, as nothing on it can be checked.
describe('a refusal', () => {
  afterEach(() => void (mockNetwork.name = 'testnet'))
  const proofIn = (row: HTMLElement) => ({
    words: row.querySelector('small.veil-outcome__why')!.textContent,
    link: row.querySelector('small.veil-outcome__why a')!.getAttribute('href'),
  })
  const NOTHING = 'Nothing was sent, so there is nothing on chain.'

  it.each([
    ['not-listed', 4203, 'list contract', 'CLIST'],
    ['over-limit', 3221, 'daily limit contract', 'CLIMIT'],
  ] as const)('%s names the contract and its error, on the card and in the log', async (refusal, code, name, address) => {
    mockNetwork.name = 'mainnet'
    await withKey()
    network.agentBuys.mockResolvedValueOnce({ done: false, refusal, code })
    await press('Buy for 1 XLM from Bookshop')
    const proof = {
      words: `Its ${name} said no in a dry run, with error ${code}. ${NOTHING}`,
      // On testnet, whatever network the wallet is on.
      link: `https://stellar.expert/explorer/testnet/contract/${address}`,
    }
    expect(proofIn(card('Bookshop'))).toEqual(proof)
    expect(proofIn(screen.getAllByRole('listitem').filter((row) => row.closest('[data-testid="log"]'))[0])).toEqual(proof)
  })

  it('of its own list names the wallet', async () => {
    await withKey()
    network.agentAddsToList.mockResolvedValueOnce({ done: false, refusal: 'wrong-key', code: 3002 })
    await press('Try it: put Bookshop on its own list')
    expect(proofIn(screen.getByText('Its own list').closest('li')!)).toEqual({
      words: `Its contract said no in a dry run, with error 3002. ${NOTHING}`,
      link: `https://stellar.expert/explorer/testnet/contract/${mockWallet}`,
    })
  })
})

describe('Agent limits', () => {
  beforeEach(() => withKey())

  it('does not say a shop is off the list once it has been added', async () => {
    network.agentBuys.mockResolvedValueOnce({ done: false, refusal: 'not-listed', code: 4203 })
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
