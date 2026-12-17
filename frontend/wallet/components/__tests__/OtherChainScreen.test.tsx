/**
 * "Bring in USDC" (app/receive/other-chain), with a stand-in for the EVM wallet
 * and for Veil's server.
 */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'

// One router for every render, as Next's own is: the page's effect depends on it.
jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn() }
  return { useRouter: () => router }
})

import OtherChainPage from '../../app/receive/other-chain/page'
import { BASE_SEPOLIA, SOURCE_CHAINS } from '../../lib/cctpChains'
import { keepUnfinished, unfinishedTransfers } from '../../lib/unfinishedTransfers'
import { clearActiveNetworkWallet, walletSession } from '../../lib/walletStorage'

const WALLET = 'CDS2E2O33WQ7I4OYOHEF3ZQQHQOW4YORDKPSY6JXVG3F75XMZ6QRQ4I5'
const SOMEONE_ELSE = 'GCMEXYK6J6PKCMTOPZ4E3T3W45CRVMZ3BTZXIJYH5D4HM5ADIONBPQNB'
const EVM = '0x2fd58815305aae7a561bcf01f9262972531f7b13'
const LINEA = SOURCE_CHAINS.find((c) => c.name === 'Linea Sepolia')!
const hashOf = (pair: string) => '0x' + pair.repeat(32)
const FROM_LINEA = { domain: LINEA.domain, hash: hashOf('aa') }
const FROM_BASE = { domain: BASE_SEPOLIA.domain, hash: hashOf('bb') }
const SENT_NOW = hashOf('cc')

/** What the server answers about each transfer, by its hash. Waiting, unless a test says otherwise. */
let answers: Record<string, object>
let asked: { sourceDomain: number; transactionHash: string }[]

const reply = (body: object, status = 200) => ({ ok: status < 400, status, json: async () => body })
const server = async (url: string, init?: RequestInit) => {
  if (!String(url).startsWith('/api/cctp/deliver')) return reply({}, 404) // Horizon: no spending account yet
  if (init?.method !== 'POST') {
    return reply({
      relayer: 'G',
      network: 'testnet',
      sources: SOURCE_CHAINS.map(({ name, domain, fast }) => ({ name, domain, fastFeeBps: fast ? 1.3 : null })),
    })
  }
  const body = JSON.parse(String(init.body))
  asked.push(body)
  const known = answers[body.transactionHash]
  return known ? reply(known) : reply({ status: 'waiting', detail: 'Circle has not seen it yet.' }, 202)
}

/** An EVM wallet with 5 USDC on every chain. `held` keeps its answer to a chain switch back until it is called. */
function evmWallet({ slowSwitch = false } = {}) {
  let chainId = BASE_SEPOLIA.chainId
  let held: (() => void) | undefined
  const request = async ({ method, params }: { method: string; params?: unknown }) => {
    if (method === 'eth_requestAccounts') return [EVM]
    if (method === 'eth_chainId') return '0x' + chainId.toString(16)
    if (method === 'eth_call') return '0x' + (5_000_000).toString(16).padStart(64, '0')
    if (method === 'eth_sendTransaction') return SENT_NOW
    if (method === 'eth_getTransactionReceipt') return { status: '0x1' }
    if (method === 'wallet_switchEthereumChain') {
      const next = Number((params as { chainId: string }[])[0].chainId)
      if (slowSwitch && next !== chainId) await new Promise<void>((resolve) => (held = resolve))
      chainId = next
      return null
    }
    throw new Error(`unexpected ${method}`)
  }
  Object.assign(window, { ethereum: { request } })
  return { release: () => held?.() }
}

beforeAll(() => {
  // jsdom has <dialog> but not its methods.
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open')
    this.dispatchEvent(new Event('close'))
  }
})
beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  walletSession.setItem('invisible_wallet_address', WALLET)
  answers = {}
  asked = []
  Object.assign(globalThis, { fetch: jest.fn(server) })
})
afterEach(() => {
  delete (window as { ethereum?: unknown }).ethereum
})

const ticket = () => within(screen.getByRole('region', { name: 'Your transfer' }))
const paste = () => within(screen.getByRole('region', { name: 'Already sent it?' }))
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const chainOnTicket = () => ticket().getByRole('button', { name: /^From/ }).textContent
const notes = () => screen.queryAllByText(/has not arrived yet/).map((p) => p.textContent)

/** The received amount is a status too, so look through them all. */
const said = (text: string) =>
  waitFor(() => expect(screen.getAllByRole('status').map((e) => e.textContent).join('\n')).toContain(text))

const press = async (name: string | RegExp) => {
  await waitFor(() => expect((button(name) as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(button(name))
}
const connect = async () => {
  await press('Connect your EVM wallet')
  await ticket().findByText('5 USDC')
}

it('offers every transfer that has not arrived, and finishing one leaves the ticket as it was', async () => {
  evmWallet()
  keepUnfinished(WALLET, FROM_LINEA)
  keepUnfinished(WALLET, FROM_BASE)
  render(<OtherChainPage />)
  expect(notes()).toEqual([
    'Your transfer from Base Sepolia has not arrived yet: 0xbbbb…bbbbbb',
    'Your transfer from Linea Sepolia has not arrived yet: 0xaaaa…aaaaaa',
  ])
  await connect()

  fireEvent.click(screen.getAllByRole('button', { name: 'Deliver it now' })[1])
  await ticket().findByText('Circle has not seen it yet.')
  expect(asked).toEqual([{ sourceDomain: LINEA.domain, transactionHash: FROM_LINEA.hash }])
  expect(ticket().getByText(/^Linea Sepolia transaction/)).not.toBeNull()
  // The ticket is still about the chain its balance was read on.
  expect(chainOnTicket()).toContain('Base Sepolia')
  expect(ticket().queryByText('5 USDC')).not.toBeNull()

  fireEvent.click(button('Stop waiting'))
  await waitFor(() => expect(notes()).toHaveLength(2))
  expect(screen.queryByRole('alert')).toBeNull()

  answers[FROM_LINEA.hash] = { status: 'delivered', hash: 'f'.repeat(64), recipient: WALLET, amount: '250', feeXlm: 0.05 }
  fireEvent.click(screen.getAllByRole('button', { name: 'Deliver it now' })[1])
  await said('Delivered 250 USDC to your wallet address.')
  expect(notes()).toEqual(['Your transfer from Base Sepolia has not arrived yet: 0xbbbb…bbbbbb'])
})

it('lets a wait on the wrong chain be stopped, and the chain be corrected', async () => {
  render(<OtherChainPage />)
  fireEvent.change(paste().getByRole('textbox'), { target: { value: hashOf('dd') } })
  await press('Deliver it')
  await paste().findByText('Circle has not seen it yet.')
  expect(asked[0].sourceDomain).toBe(BASE_SEPOLIA.domain)

  fireEvent.click(button('Stop waiting'))
  await paste().findByText('Circle has not seen it yet. Check the chain, or try again later.')
  fireEvent.click(paste().getByRole('button', { name: /^Sent from/ }))
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Linea Sepolia/ }))
  expect((paste().getByRole('textbox', { name: 'Linea Sepolia transaction hash' }) as HTMLInputElement).value).toBe(hashOf('dd'))

  answers[hashOf('dd')] = { status: 'already-delivered', recipient: SOMEONE_ELSE, amount: '15' }
  await press('Deliver it')
  await said('This transfer was already delivered: 15 USDC to GCMEXY…NBPQNB.')
  // It went to somebody else, so this wallet's Home has nothing to show.
  expect(screen.queryByRole('link', { name: 'See it on Home' })).toBeNull()
})

it('remembers a transfer it sent, without putting it in the box for pasting', async () => {
  evmWallet()
  render(<OtherChainPage />)
  await connect()
  await press(/^Send 1 USDC/)
  await press('Stop waiting')
  await waitFor(() => expect(notes()).toEqual(['Your transfer from Base Sepolia has not arrived yet: 0xcccc…cccccc']))
  expect((paste().getByRole('textbox') as HTMLInputElement).value).toBe('')

  fireEvent.click(button('Forget it'))
  expect(notes()).toEqual([])
  expect(unfinishedTransfers(WALLET)).toEqual([])
})

it('forgets them with the wallet, so the next wallet here is not shown them', () => {
  keepUnfinished(WALLET, FROM_LINEA)
  clearActiveNetworkWallet()
  walletSession.setItem('invisible_wallet_address', WALLET)
  render(<OtherChainPage />)
  expect(notes()).toEqual([])
})

it('says when a Standard transfer can outlast the screen', async () => {
  render(<OtherChainPage />)
  const comeBack = /If it takes longer, come back here/
  for (const [name, speed, said] of [
    ['Linea Sepolia', /^Standard/, true],
    ['Linea Sepolia', /^Fast/, false],
    ['Arbitrum Sepolia', /^Standard/, false],
  ] as const) {
    fireEvent.click(ticket().getByRole('button', { name: /^From/ }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: new RegExp(`^${name}`) }))
    await waitFor(() => expect((screen.getByRole('radio', { name: /^Fast/ }) as HTMLInputElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('radio', { name: speed }))
    expect(screen.queryByText(comeBack) !== null).toBe(said)
  }
})

it('keeps the focus on the button that opened the picker while the EVM wallet switches', async () => {
  const wallet = evmWallet({ slowSwitch: true })
  render(<OtherChainPage />)
  await connect()
  const from = ticket().getByRole('button', { name: /^From/ })
  from.focus()
  fireEvent.click(from)
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Linea Sepolia/ }))
  from.focus() // A browser gives it back when the dialog closes; jsdom does not.
  await waitFor(() => expect(from.getAttribute('aria-disabled')).toBe('true'))
  expect(document.activeElement).toBe(from)

  fireEvent.click(from)
  expect(screen.queryByRole('dialog')).toBeNull()
  wallet.release()
  await waitFor(() => expect(from.getAttribute('aria-disabled')).toBeNull())
})
