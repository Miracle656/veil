/**
 * "Bring in USDC" (app/receive/other-chain) and the person's EVM wallet: which
 * one is asked, what is said while it waits for them, and how to stop.
 */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn() }
  return { useRouter: () => router }
})
jest.mock('../../lib/network', () => {
  const real = jest.requireActual('../../lib/network')
  const chosen: { name: 'testnet' | 'mainnet' } = { name: 'testnet' }
  const namespaceKey = (key: string, network = chosen.name) => real.namespaceKey(key, network)
  return {
    ...real,
    chosen,
    getNetwork: () => real.NETWORKS[chosen.name],
    getNetworkName: () => chosen.name,
    namespaceKey,
    namespacedStorageAdapter: {
      getItem: (key: string) => localStorage.getItem(namespaceKey(key)),
      setItem: (key: string, value: string) => localStorage.setItem(namespaceKey(key), value),
      removeItem: (key: string) => localStorage.removeItem(namespaceKey(key)),
    },
  }
})
jest.mock('../../lib/walletDeployment', () => ({ getDeploymentState: jest.fn() }))

import OtherChainPage from '../../app/receive/other-chain/page'
import { BASE_MAINNET, BASE_SEPOLIA, SOURCE_CHAINS } from '../../lib/cctpChains'
import { READ_MS } from '../../lib/evmWallets'
import { unfinishedTransfers } from '../../lib/unfinishedTransfers'
import { walletLocal, walletSession } from '../../lib/walletStorage'

const chosenNetwork = (jest.requireMock('../../lib/network') as { chosen: { name: 'testnet' | 'mainnet' } }).chosen

const WALLET = 'CDS2E2O33WQ7I4OYOHEF3ZQQHQOW4YORDKPSY6JXVG3F75XMZ6QRQ4I5'
const POINT = '04' + '1f'.repeat(64)
const EVM = '0x2fd58815305aae7a561bcf01f9262972531f7b13'
const SECOND_ACCOUNT = '0x5cfe73b6021e818b776b421b1c4db2474086a7e1'
const LINEA = SOURCE_CHAINS.find((c) => c.name === 'Linea Sepolia')!
const HASH = '0x' + 'cc'.repeat(32)
const ICON = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4='

type Held = { method: string; yes: (value: unknown) => void; no: (code: number, message?: string) => void }
type Listener = (value: never) => void

/**
 * An EVM wallet with 5 USDC, on Base Sepolia, that has let Circle take it all.
 * It answers at once, except `holds`, which wait in `held` for the test.
 */
function evmWallet(name: string, { holds = [] as string[] } = {}) {
  const asked: string[] = []
  const held: Held[] = []
  const listeners: [string, Listener][] = []
  const now = { chainId: BASE_SEPOLIA.chainId, account: EVM, balance: 5_000_000, holds }
  const answer = (method: string, params: unknown): unknown => {
    if (method === 'eth_requestAccounts') return [now.account]
    if (method === 'eth_chainId') return '0x' + now.chainId.toString(16)
    if (method === 'eth_call') return '0x' + now.balance.toString(16).padStart(64, '0')
    if (method === 'eth_getTransactionReceipt') return { status: '0x1' }
    if (method === 'eth_sendTransaction') return HASH
    if (method === 'wallet_switchEthereumChain') {
      now.chainId = Number((params as { chainId: string }[])[0].chainId)
      return null
    }
    throw new Error(`unexpected ${method}`)
  }
  const provider = {
    request: ({ method, params }: { method: string; params?: unknown }) => {
      asked.push(method)
      if (!now.holds.includes(method)) return Promise.resolve(answer(method, params))
      return new Promise((resolve, reject) => {
        held.push({
          method,
          yes: resolve,
          no: (code, message = 'User rejected the request.') => reject(Object.assign(new Error(message), { code })),
        })
      })
    },
    on: (event: string, listener: Listener) => void listeners.push([event, listener]),
    removeListener: (event: string, listener: Listener) => {
      const at = listeners.findIndex(([e, l]) => e === event && l === listener)
      if (at >= 0) listeners.splice(at, 1)
    },
  }
  const emit = (event: string, value: unknown) =>
    act(async () => {
      for (const [e, listener] of [...listeners]) if (e === event) listener(value as never)
    })
  const announce = () =>
    window.dispatchEvent(
      new CustomEvent('eip6963:announceProvider', {
        detail: { info: { uuid: name, name, icon: ICON, rdns: `test.${name.toLowerCase()}` }, provider },
      }),
    )
  window.addEventListener('eip6963:requestProvider', announce)
  uninstall.push(() => window.removeEventListener('eip6963:requestProvider', announce))
  return { name, provider, asked, held, listeners, now, emit, count: (method: string) => asked.filter((m) => m === method).length }
}
const uninstall: (() => void)[] = []

const reply = (body: object, status = 200) => ({ ok: status < 400, status, json: async () => body })
const server = async (url: string, init?: RequestInit) => {
  if (!String(url).startsWith('/api/cctp/deliver')) return reply({}, 404)
  const network = String(url).includes('mainnet') ? 'mainnet' : 'testnet'
  if (init?.method !== 'POST') {
    const chains = network === 'mainnet' ? [BASE_MAINNET] : SOURCE_CHAINS
    return reply({ relayer: 'G', network, sources: chains.map(({ name, domain }) => ({ name, domain, fastFeeBps: 1.3 })) })
  }
  const body = JSON.parse(String(init.body))
  if (body.action) return reply({ network, recipient: { address: body.recipient, ok: true } })
  return reply({ status: 'waiting', detail: 'Circle has not seen it yet.' }, 202)
}

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open')
    this.dispatchEvent(new Event('close'))
  }
})
beforeEach(() => {
  jest.useFakeTimers()
  chosenNetwork.name = 'testnet'
  localStorage.clear()
  sessionStorage.clear()
  walletSession.setItem('invisible_wallet_address', WALLET)
  walletLocal.setItem('invisible_wallet_public_key', POINT)
  Object.assign(globalThis, { fetch: jest.fn(server) })
})
afterEach(() => {
  jest.useRealTimers()
  uninstall.splice(0).forEach((remove) => remove())
  delete (window as { ethereum?: unknown }).ethereum
})

const onMainnet = () => {
  chosenNetwork.name = 'mainnet'
  walletSession.setItem('invisible_wallet_address', WALLET)
  walletLocal.setItem('invisible_wallet_public_key', POINT)
}
const ticket = () => within(screen.getByRole('region', { name: 'Your transfer' }))
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement
const press = async (name: string | RegExp) => {
  await waitFor(() => expect(button(name).disabled).toBe(false))
  await act(async () => void fireEvent.click(button(name)))
}
const pass = (ms: number) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)))
const settle = () => pass(0)
const stopButton = () => screen.queryByRole('button', { name: 'Stop waiting' })
const picker = () => within(screen.getByRole('dialog', { name: 'Which wallet?' }))
const notes = () => screen.queryAllByText(/has not arrived yet/).map((p) => p.textContent)
const IF_NOTHING = "If you see nothing, click its icon in your browser's toolbar."
const APPROVE = `Open MetaMask and approve the connection. Unlock it first if it is locked. ${IF_NOTHING}`
const IN_WALLET =
  'Stopping here does not cancel the transfer. It is still in MetaMask: refuse it there. If you confirmed it, keep this page open, and Veil will list it here as not arrived.'

describe('which wallet is asked', () => {
  // Breaks: another extension took window.ethereum, and Veil waits for one the person is not looking at.
  it('is the one that says who it is, not the one that took window.ethereum', async () => {
    const other = { request: jest.fn() }
    Object.assign(window, { ethereum: other })
    const metamask = evmWallet('MetaMask')
    render(<OtherChainPage />)
    await press('Connect MetaMask')
    await ticket().findByText('5 USDC')
    expect(metamask.count('eth_requestAccounts')).toBe(1)
    expect(other.request).not.toHaveBeenCalled()
  })

  it('is chosen when there are several, asked everything from then on, and remembered for the visit', async () => {
    const metamask = evmWallet('MetaMask')
    const rabby = evmWallet('Rabby')
    const page = render(<OtherChainPage />)
    await press('Connect your EVM wallet')
    expect(metamask.asked.concat(rabby.asked)).toEqual([])
    expect(picker().getAllByRole('listitem').map((item) => item.textContent)).toEqual(['MetaMask', 'Rabby'])
    expect(Array.from(document.querySelectorAll('dialog img'), (img) => img.getAttribute('src'))).toEqual([ICON, ICON])

    fireEvent.click(picker().getByRole('button', { name: 'Rabby' }))
    await ticket().findByText('5 USDC')
    await press(/^Send 1 USDC/)
    await ticket().findByText('Circle has not seen it yet.')
    expect(rabby.count('eth_sendTransaction')).toBe(1)
    expect(metamask.asked).toEqual([])

    page.unmount()
    render(<OtherChainPage />)
    await press('Connect Rabby')
    await ticket().findByText('5 USDC')
    expect(metamask.asked).toEqual([])
    // And it can be changed.
    await press('Use another wallet')
    fireEvent.click(picker().getByRole('button', { name: 'MetaMask' }))
    await settle()
    expect(metamask.count('eth_requestAccounts')).toBe(1)
  })
})

describe('while the wallet waits for the person', () => {
  // Breaks: "Connecting…" for ten minutes, with nothing said and nothing to do.
  it('says which wallet and what to do, after a moment, and stops when told to, leaving the page as it was', async () => {
    const metamask = evmWallet('MetaMask', { holds: ['eth_requestAccounts'] })
    render(<OtherChainPage />)
    await ticket().findByText('Up to 0.000131 USDC')
    const asItIs = () => screen.getByRole('region', { name: 'Your transfer' }).textContent
    const before = asItIs()
    await press('Connect MetaMask')
    await pass(1_400)
    expect(stopButton()).toBeNull()
    expect(screen.queryByText(APPROVE)).toBeNull()
    await pass(200)
    expect(ticket().getByText(APPROVE)).not.toBeNull()
    expect(button('Connecting…').disabled).toBe(true)

    await press('Stop waiting')
    expect(asItIs()).toBe(before)
    expect(button('Connect MetaMask').disabled).toBe(false)

    // The answer that comes later connects nothing, and asks nothing.
    const asked = metamask.asked.length
    await act(async () => metamask.held[0].yes([EVM]))
    await pass(2_000)
    expect(asItIs()).toBe(before)
    expect(metamask.asked).toHaveLength(asked)
  })

  it.each([
    ['has a request waiting already', -32002, 'Already processing eth_requestAccounts.', `MetaMask is already waiting for you. ${APPROVE} Then try again here.`],
    ['is refused', 4001, undefined, 'You refused it in MetaMask, or closed its window. Try again when you are ready.'],
    ['is closed', 4001, 'User closed modal', 'The window of MetaMask was closed before you answered. Try again when you are ready.'],
    ['is locked', 4100, 'Unauthorized', 'MetaMask is locked, or no longer connected to Veil. Open it, unlock it and try again.'],
  ])('says so plainly when it %s, and can be tried again', async (_case, code, message, words) => {
    const metamask = evmWallet('MetaMask', { holds: ['eth_requestAccounts'] })
    render(<OtherChainPage />)
    await press('Connect MetaMask')
    await act(async () => metamask.held[0].no(code, message))
    expect(ticket().getByRole('alert').textContent).toBe(words)
    // It was asked once: only the person asks again.
    await pass(60_000)
    expect(metamask.count('eth_requestAccounts')).toBe(1)
    metamask.now.holds = []
    await press('Connect MetaMask')
    await ticket().findByText('5 USDC')
  })

  it('goes back to the chain before when a change of chain is stopped', async () => {
    const metamask = evmWallet('MetaMask')
    render(<OtherChainPage />)
    await press('Connect MetaMask')
    await ticket().findByText('5 USDC')
    metamask.now.holds = ['wallet_switchEthereumChain']
    fireEvent.click(ticket().getByRole('button', { name: /^From/ }))
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Where is your USDC?' })).getByRole('button', { name: /^Linea Sepolia/ }))
    await pass(1_600)
    expect(ticket().getByText(`Open MetaMask and approve the switch to ${LINEA.name}. ${IF_NOTHING}`)).not.toBeNull()
    await press('Stop waiting')
    expect(ticket().getByRole('button', { name: /^From/ }).textContent).toContain('Base Sepolia')
    await ticket().findByText('5 USDC')
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('what needs nobody', () => {
  it('has a time limit: a balance that never comes is said not to be read, and the page goes on', async () => {
    evmWallet('MetaMask', { holds: ['eth_call'] })
    render(<OtherChainPage />)
    await press('Connect MetaMask')
    await pass(READ_MS - 100)
    expect(ticket().queryByText('Balance not read')).toBeNull()
    await pass(200)
    expect(ticket().getByText('Balance not read')).not.toBeNull()
    expect(button(/^Send 1 USDC/).disabled).toBe(false)
  })

  it('is read again when the wallet changes account or chain, until the page goes', async () => {
    const metamask = evmWallet('MetaMask')
    const page = render(<OtherChainPage />)
    await press('Connect MetaMask')
    await ticket().findByText('5 USDC')

    metamask.now.balance = 7_250_000
    await metamask.emit('accountsChanged', [SECOND_ACCOUNT])
    expect(ticket().getByText('7.25 USDC')).not.toBeNull()
    expect(ticket().getByText('0x5cfe…86a7e1')).not.toBeNull()

    metamask.now.chainId = 1
    await metamask.emit('chainChanged', '0x1')
    expect(ticket().getByText('On another chain')).not.toBeNull()
    expect(ticket().queryByText('7.25 USDC')).toBeNull()

    metamask.now.chainId = BASE_SEPOLIA.chainId
    await metamask.emit('chainChanged', '0x14a34')
    expect(ticket().getByText('7.25 USDC')).not.toBeNull()
    expect(metamask.listeners.map(([event]) => event).sort()).toEqual(['accountsChanged', 'chainChanged'])

    // It has let go of Veil.
    await metamask.emit('accountsChanged', [])
    expect(button('Connect MetaMask').disabled).toBe(false)
    expect(metamask.listeners).toEqual([])

    await press('Connect MetaMask')
    await ticket().findByText('7.25 USDC')
    page.unmount()
    expect(metamask.listeners).toEqual([])
  })
})

describe.each(['testnet', 'mainnet'] as const)('stopping while the wallet has a transfer, on %s', (network) => {
  const chain = network === 'mainnet' ? BASE_MAINNET : BASE_SEPOLIA
  /** Connect, send 1 USDC, and stop once the wallet waits for `words`. */
  const sendAndStop = async (words: string, balance = 5_000_000) => {
    if (network === 'mainnet') onMainnet()
    const metamask = evmWallet('MetaMask', { holds: ['eth_sendTransaction'] })
    metamask.now.balance = balance
    render(<OtherChainPage />)
    await press('Connect MetaMask')
    await ticket().findByText(`${balance / 1e6} USDC`)
    await press(/^Send 1 USDC/)
    if (network === 'mainnet') await press('Confirm & send')
    await pass(1_600)
    expect(ticket().getByText(`Open MetaMask and ${words}. ${IF_NOTHING}`)).not.toBeNull()
    await press('Stop waiting')
    return metamask
  }

  // Breaks: the person thinks it is cancelled, confirms or sends it again, and pays twice.
  it('says it is still there, sends no other, and lists it when it is confirmed there', async () => {
    const metamask = await sendAndStop('confirm the transfer')
    expect(ticket().getByText(IN_WALLET)).not.toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(button(/^Send 1 USDC/).disabled).toBe(true)
    await pass(60_000)
    expect(metamask.count('eth_sendTransaction')).toBe(1)
    expect(notes()).toEqual([])

    await act(async () => metamask.held[0].yes(HASH))
    await settle()
    expect(notes()).toEqual([`Your transfer from ${chain.name} has not arrived yet: 0xcccc…cccccc`])
    expect(unfinishedTransfers(WALLET)).toEqual([{ domain: chain.domain, hash: HASH }])
    expect(ticket().queryByText(IN_WALLET)).toBeNull()
    expect(metamask.count('eth_sendTransaction')).toBe(1)
  })

  it('lets another be sent once it is refused there', async () => {
    const metamask = await sendAndStop('confirm the transfer')
    await act(async () => metamask.held[0].no(4001))
    expect(ticket().queryByText(IN_WALLET)).toBeNull()
    expect(button(/^Send 1 USDC/).disabled).toBe(false)
    expect(notes()).toEqual([])
  })
})

it('says of an approval left in the wallet that no USDC has gone, and asks nothing more when it is confirmed', async () => {
  const metamask = evmWallet('MetaMask', { holds: ['eth_sendTransaction'] })
  // The same number answers for what it holds and what Circle may take, so Circle's is made too small.
  const real = metamask.provider.request
  metamask.provider.request = (args) => {
    const data = (args.params as { data?: string }[] | undefined)?.[0]?.data
    return data?.startsWith('0xdd62ed3e') ? Promise.resolve('0x0') : real(args)
  }
  render(<OtherChainPage />)
  await press('Connect MetaMask')
  await ticket().findByText('5 USDC')
  await press(/^Send 1 USDC/)
  await pass(1_600)
  expect(ticket().getByText(`Open MetaMask and allow Circle to take the USDC. ${IF_NOTHING}`)).not.toBeNull()
  await press('Stop waiting')
  expect(
    ticket().getByText(
      'Stopping here does not cancel the approval. It is still in MetaMask: refuse it there. If you confirmed it, no USDC has left. It only lets Circle take the USDC once you send it.',
    ),
  ).not.toBeNull()
  await act(async () => metamask.held[0].yes(HASH))
  await pass(60_000)
  expect(metamask.count('eth_sendTransaction')).toBe(1)
  expect(notes()).toEqual([])
  expect(button(/^Send 1 USDC/).disabled).toBe(false)
})
