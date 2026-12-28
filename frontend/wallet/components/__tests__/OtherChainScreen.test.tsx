/**
 * "Bring in USDC" (app/receive/other-chain), with a stand-in for the EVM wallet
 * and for Veil's server.
 */
import * as React from 'react'
import { webcrypto } from 'crypto'
import { TextDecoder, TextEncoder } from 'util'
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Keypair } from '@stellar/stellar-sdk'

// One router for every render, as Next's own is: the page's effect depends on it.
jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn() }
  return { useRouter: () => router }
})
// The wallet's network, which a test can turn to mainnet, with the storage slots that go with it.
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

// Only the words of lib/platformLimitation are used here, not what it reads of the wallet.
const mockSetup = { is: 'this-website' }
jest.mock('../../lib/walletDeployment', () => ({ getDeploymentState: jest.fn(), getWalletSetup: async () => mockSetup.is }))
jest.mock('../../lib/testnetStorage', () => ({ storageIsDear: async () => false }))

import OtherChainPage from '../../app/receive/other-chain/page'
import { USDC_MAINNET_ISSUER, USDC_TESTNET_ISSUER } from '../../lib/assets'
import {
  CCTP_STELLAR,
  CCTP_STELLAR_MAINNET,
  STELLAR_DOMAIN,
  bytesToHex,
  contractBytes32,
  decodeDepositForBurnWithHook,
  forwarderHookData,
  parseForwardRecipient,
  type RecipientCheck,
} from '../../lib/cctp'
import { BASE_MAINNET, BASE_SEPOLIA, MAINNET_SOURCE_CHAINS, SOURCE_CHAINS } from '../../lib/cctpChains'
import { resetFeePayer } from '../../lib/feePayer'
import { BURN_EVENT, type BurnLog } from '../../lib/findTransfers'
import { timeLabel } from '../../lib/timeLabel'
import { keepUnfinished, unfinishedTransfers } from '../../lib/unfinishedTransfers'
import { clearActiveNetworkWallet, walletLocal, walletSession } from '../../lib/walletStorage'

const chosenNetwork = (jest.requireMock('../../lib/network') as { chosen: { name: 'testnet' | 'mainnet' } }).chosen

const WALLET = 'CDS2E2O33WQ7I4OYOHEF3ZQQHQOW4YORDKPSY6JXVG3F75XMZ6QRQ4I5'
const SOMEONE_ELSE = 'GCMEXYK6J6PKCMTOPZ4E3T3W45CRVMZ3BTZXIJYH5D4HM5ADIONBPQNB'
/** The wallet's passkey as the wallet keeps it: 65 bytes as hex. Veil's server is a stand-in, so any will do. */
const POINT = '04' + '1f'.repeat(64)
/** And the one kept for testnet, which mainnet must never use. */
const TESTNET_POINT = '04' + '2e'.repeat(64)
const EVM = '0x2fd58815305aae7a561bcf01f9262972531f7b13'
const LINEA = SOURCE_CHAINS.find((c) => c.name === 'Linea Sepolia')!
const hashOf = (pair: string) => '0x' + pair.repeat(32)
const FROM_LINEA = { domain: LINEA.domain, hash: hashOf('aa') }
const FROM_BASE = { domain: BASE_SEPOLIA.domain, hash: hashOf('bb') }
const SENT_NOW = hashOf('cc')
/** A Stellar address as the page shortens it: a word joiner keeps it on one line. */
const shortStellar = (address: string) => `${address.slice(0, 4)}…\u2060${address.slice(-4)}`

/** jsdom may have none: a test that needs one brings its own. */
const realResponse = (globalThis as { Response?: unknown }).Response
const reply = (body: object, status = 200) => ({ ok: status < 400, status, json: async () => body })

/** What the server answers about each transfer, by its hash. Waiting, unless a test says otherwise. */
let answers: Record<string, ReturnType<typeof reply>>
/** Every delivery asked for, as it was asked. */
let asked: { sourceDomain: number; transactionHash: string; walletKey?: string; wallet?: string }[]
/** How Veil's server answers a delivery before looking at `answers`, when a test gives it a way. */
let delivering: (() => ReturnType<typeof reply>) | null
/** Every other question to Veil's server on mainnet, as it was asked: about an address, or to set the wallet up. */
type Action = { action: string; recipient?: string; wallet?: string; walletKey?: string; sourceDomain?: number }
let actions: Action[]
/** How Veil's server answers a question about an address: yes, no and why, an error, or not at all. */
type Check = RecipientCheck | { status: number; error: string } | 'offline'
type Answer = ReturnType<typeof reply> | 'offline'
/**
 * Veil's server on mainnet: whether it delivers there and from where,
 * answering only once `ready`, what it says of an address, and what comes of
 * setting the wallet up. Open for Base, and yes to any address, unless a test
 * says otherwise.
 */
let mainnet: {
  info: () => Answer
  ready: Promise<void>
  check: (question: Action) => Check | Promise<Check>
  setUp: () => Answer | Promise<Answer>
}
/** What Horizon says of each account, by its address. One it does not know is a 404. */
let accounts: Record<string, object>
/** Every request the page made, to Veil's server or to Horizon. */
let requests: jest.Mock
/** What the EVM wallet was asked to send, in order. */
let sent: { to: string; data: string }[]

const MAINNET_INFO = { relayer: 'G', network: 'mainnet', sources: [{ name: 'Base', domain: 6, fastFeeBps: 1.3 }] }
const CLOSED = reply(
  { error: 'Veil is not delivering cross-chain USDC to Stellar mainnet on this server.', network: 'mainnet', code: 'closed' },
  503,
)
const orDrop = (answer: Answer) => {
  if (answer === 'offline') throw new TypeError('Failed to fetch')
  return answer
}

const server = async (url: string, init?: RequestInit) => {
  if (!String(url).startsWith('/api/cctp/deliver')) {
    const account = accounts[String(url).split('/accounts/')[1] ?? '']
    return account ? reply(account) : reply({}, 404)
  }
  const onMainnet = new URLSearchParams(String(url).split('?')[1] ?? '').get('network') === 'mainnet'
  if (init?.method !== 'POST') {
    if (onMainnet) {
      await mainnet.ready
      return orDrop(mainnet.info())
    }
    return reply({
      relayer: 'G',
      network: 'testnet',
      sources: SOURCE_CHAINS.map(({ name, domain, fast }) => ({ name, domain, fastFeeBps: fast ? 1.3 : null })),
    })
  }
  const body = JSON.parse(String(init.body))
  if (body.action) {
    actions.push(body)
    if (body.action === 'set-up-wallet') return orDrop(await mainnet.setUp())
    const check = await mainnet.check(body)
    if (check === 'offline') return orDrop(check)
    if ('status' in check) return reply({ error: check.error }, check.status)
    return reply({ network: 'mainnet', recipient: { address: body.recipient, ...check } })
  }
  asked.push(body)
  if (delivering) return delivering()
  return answers[body.transactionHash] ?? reply({ status: 'waiting', detail: 'Circle has not seen it yet.' }, 202)
}
/** Where the page sent each question to Veil's server. */
const posted = () => requests.mock.calls.filter(([, init]) => init?.method === 'POST').map(([url]) => url)

/**
 * An EVM wallet holding `balance` units of USDC, 5 USDC unless said, on every
 * chain. `held` keeps its answer to a chain switch back until it is called.
 * `methods` is everything it was asked, in order, `sentOn` the chain each
 * transaction was asked for on, and `moveTo` moves it as the person may.
 */
function evmWallet({ slowSwitch = false, balance = 5_000_000 } = {}) {
  let chainId = BASE_SEPOLIA.chainId
  let held: (() => void) | undefined
  const methods: string[] = []
  const sentOn: number[] = []
  const request = async ({ method, params }: { method: string; params?: unknown }) => {
    methods.push(method)
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [EVM]
    if (method === 'eth_chainId') return '0x' + chainId.toString(16)
    if (method === 'eth_call') return '0x' + balance.toString(16).padStart(64, '0')
    if (method === 'eth_sendTransaction') {
      sent.push((params as { to: string; data: string }[])[0])
      sentOn.push(chainId)
      return SENT_NOW
    }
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
  const moveTo = (chain: { chainId: number }) => {
    chainId = chain.chainId
  }
  return { methods, sentOn, moveTo, release: () => held?.() }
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
/** Open the wallet on the chosen network. Every wallet keeps its passkey's public key, and only mainnet sends it. */
const openWallet = (passkey: string) => {
  walletSession.setItem('invisible_wallet_address', WALLET)
  walletLocal.setItem('invisible_wallet_public_key', passkey)
}
beforeEach(() => {
  chosenNetwork.name = 'testnet'
  localStorage.clear()
  sessionStorage.clear()
  openWallet(TESTNET_POINT)
  answers = {}
  asked = []
  delivering = null
  actions = []
  mainnet = {
    info: () => reply(MAINNET_INFO),
    ready: Promise.resolve(),
    check: () => ({ ok: true }),
    setUp: () => reply({ error: 'Not expected here.' }, 500),
  }
  accounts = {}
  sent = []
  requests = jest.fn(server)
  Object.assign(globalThis, { fetch: requests })
})
afterEach(() => {
  delete (window as { ethereum?: unknown }).ethereum
  delete (window as { PublicKeyCredential?: unknown }).PublicKeyCredential
  Reflect.deleteProperty(navigator, 'credentials')
  // The key is kept in memory as well as in the session.
  resetFeePayer()
  Object.assign(globalThis, { Response: realResponse })
})

const ticket = () => within(screen.getByRole('region', { name: 'Your transfer' }))
const elsewhere = () => within(screen.getByRole('region', { name: 'Sent it, but it isn’t here?' }))
/** The same part, with the way to paste a transaction unfolded. */
const paste = () => {
  const fold = elsewhere().getByRole('button', { name: 'I have the transaction instead' })
  if (fold.getAttribute('aria-expanded') !== 'true') fireEvent.click(fold)
  return elsewhere()
}
/** On mainnet, the place above the form for a transfer that has not arrived. */
const earlier = () => within(screen.getByRole('region', { name: /^Your earlier transfers?$/ }))
const button = (name: string | RegExp) => screen.getByRole('button', { name })
/** The mainnet chains in the dialog that are not open, while these are. */
const soon = (...open: string[]) =>
  MAINNET_SOURCE_CHAINS.filter(({ name }) => !open.includes(name)).map(({ name }) => `${name}Soon, not available yet`)
const chainOnTicket = () => ticket().getByRole('button', { name: /^From/ }).textContent
const notes = () => screen.queryAllByText(/has not arrived yet/).map((p) => p.textContent)
/** A spending account (G…) that already trusts the USDC of `issuer`. */
const trustingSpendingAccount = (issuer: string) => {
  const address = Keypair.random().publicKey()
  walletLocal.setItem('veil_signer_public_key', address)
  accounts[address] = { balances: [{ asset_code: 'USDC', asset_issuer: issuer, balance: '0.0000000' }] }
  return address
}

/** What Horizon says of an account that can hold as much USDC of `issuer` as it likes. */
const usdcLine = (issuer = USDC_MAINNET_ISSUER, more: object = {}) => ({
  asset_code: 'USDC', asset_issuer: issuer, balance: '0.0000000', limit: '922337203685.4775807', is_authorized: true, ...more,
})
/**
 * This wallet's spending account (G…), on Stellar and holding `balances`, with
 * its key in this browser. The key is one the passkey makes, unless `mode` says
 * it is another kind, and is kept with how it was made (lib/feePayer.ts).
 */
const spendingAccountWith = (balances: object[] | null, mode = 'prf-raw') => {
  const key = Keypair.random()
  walletLocal.setItem('invisible_wallet_key_id', 'QUJDRA')
  localStorage.setItem('veil_feepayer_mode', mode)
  walletSession.setItem('veil_signer_secret', key.secret())
  const slot = chosenNetwork.name === 'mainnet' ? 'veil_signer_secret_mainnet' : 'veil_signer_secret'
  sessionStorage.setItem(`${slot}_mode`, `${mode} ${key.publicKey()}`)
  if (mode === 'random' || mode === 'legacy') walletLocal.setItem('veil_signer_secret', key.secret())
  if (balances) accounts[key.publicKey()] = { balances: [{ asset_type: 'native', balance: '5.0000000' }, ...balances] }
  return key.publicKey()
}

/** What the passkey gives for the spending key, and the account that is. */
const PRF_OUTPUT = Buffer.alloc(32, 7)
/**
 * A wallet whose spending key the passkey makes, before the passkey was used in
 * this session: the page cannot know the account yet. `asked` counts the times
 * the passkey was asked for, and `says` is what the person does then.
 */
const spendingAccountLocked = (balances: object[] = [usdcLine()]) => {
  const account = Keypair.fromRawEd25519Seed(PRF_OUTPUT).publicKey()
  walletLocal.setItem('invisible_wallet_key_id', 'QUJDRA')
  localStorage.setItem('veil_feepayer_mode', 'prf-raw')
  accounts[account] = { balances: [{ asset_type: 'native', balance: '5.0000000' }, ...balances] }
  const passkey = { account, asked: 0, says: 'yes' as 'yes' | 'no' | Promise<void> }
  const get = async () => {
    passkey.asked += 1
    if (passkey.says === 'no') throw Object.assign(new Error('Not allowed.'), { name: 'NotAllowedError' })
    await passkey.says
    return { getClientExtensionResults: () => ({ prf: { results: { first: new Uint8Array(PRF_OUTPUT).buffer } } }) }
  }
  Object.defineProperty(navigator, 'credentials', { value: { get }, configurable: true })
  Object.assign(window, { PublicKeyCredential: class {} })
  return passkey
}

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

  answers[FROM_LINEA.hash] = reply({ status: 'delivered', hash: 'f'.repeat(64), recipient: WALLET, amount: '250', feeXlm: 0.05 })
  fireEvent.click(screen.getAllByRole('button', { name: 'Deliver it now' })[1])
  await said('Delivered 250 USDC to your wallet address.')
  expect(notes()).toEqual(['Your transfer from Base Sepolia has not arrived yet: 0xbbbb…bbbbbb'])
})

it('lets a wait on the wrong chain be stopped, and the chain be corrected', async () => {
  render(<OtherChainPage />)
  fireEvent.change(paste().getByRole('textbox'), { target: { value: hashOf('dd') } })
  await press('Bring it in')
  await paste().findByText('Circle has not seen it yet.')
  expect(asked[0].sourceDomain).toBe(BASE_SEPOLIA.domain)

  fireEvent.click(button('Stop waiting'))
  await paste().findByText('Circle has not seen it yet. Check the chain, or try again later.')
  fireEvent.click(paste().getByRole('button', { name: /^It left from/ }))
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Linea Sepolia/ }))
  expect((paste().getByRole('textbox', { name: 'Linea Sepolia transaction hash' }) as HTMLInputElement).value).toBe(hashOf('dd'))

  answers[hashOf('dd')] = reply({ status: 'already-delivered', recipient: SOMEONE_ELSE, amount: '15' })
  await press('Bring it in')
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

it('sends at once on testnet, without asking Veil about the address or sending it the passkey', async () => {
  evmWallet()
  render(<OtherChainPage />)
  expect(paste().getByText(/^It has to be/).textContent).toBe(
    'It has to be from Base Sepolia. Veil delivers it to the Stellar address it names.',
  )
  await connect()
  await press(/^Send 1 USDC/)
  await press('Stop waiting')
  await waitFor(() => expect(notes()).toHaveLength(1))
  expect(sent).toHaveLength(1)
  expect(screen.queryByRole('region', { name: 'Check it, then send' })).toBeNull()
  expect(actions).toEqual([])
  expect(posted()).toEqual(['/api/cctp/deliver'])
  expect(asked).toEqual([{ sourceDomain: BASE_SEPOLIA.domain, transactionHash: SENT_NOW }])
})

// Breaks: on a laptop all the page says is under the window's edge, and Send stands there as if nothing had happened.
it('puts what it says of a transfer in the place of the speeds and fees, above the button, and leaves the result there', async () => {
  evmWallet()
  render(<OtherChainPage />)
  await connect()
  const details = () => [ticket().queryByText('You receive at least'), ticket().queryByRole('group', { name: 'How fast' }), ticket().queryByText('Stellar fee')]
  const above = (words: HTMLElement, name: string) =>
    Boolean(words.compareDocumentPosition(ticket().getByRole('button', { name })) & Node.DOCUMENT_POSITION_FOLLOWING)
  expect(details()).not.toContain(null)

  await press(/^Send 1 USDC/)
  const last = await ticket().findByText(/^Circle confirms it, and Veil delivers it on Stellar/)
  expect(above(last, 'Sending…')).toBe(true)
  expect(details()).toEqual([null, null, null])
  answers[SENT_NOW] = reply({ status: 'delivered', hash: 'f'.repeat(64), recipient: WALLET, amount: '0.999869', feeXlm: 0.02 })
  await press('Stop waiting')
  await press('Deliver it now')
  const arrived = await ticket().findByText(/^Delivered 0\.999869 USDC/)
  expect(details()).toEqual([null, null, null])
  expect(ticket().queryByRole('button', { name: /^Send/ })).toBeNull()
  expect(above(arrived, 'Bring in more')).toBe(true)

  await press('Bring in more')
  expect(details()).not.toContain(null)
  expect(ticket().queryByText(/^Delivered/)).toBeNull()
  button(/^Send 1 USDC/)
})

describe('without an EVM wallet', () => {
  beforeEach(() => void delete (window as { ethereum?: unknown }).ethereum)
  const link = (name: RegExp) => ticket().getByRole('link', { name }).getAttribute('href')

  // Breaks: whoever has no MetaMask can read about it and see nothing of it.
  it('shows one that arrived, on both explorers, and where test money comes from', async () => {
    render(<OtherChainPage />)
    await ticket().findByText(/^Sending starts in an EVM wallet/)
    expect(link(/^1 USDC leaves Base Sepolia/)).toMatch(/^https:\/\/sepolia\.basescan\.org\/tx\/0x[0-9a-f]{64}$/)
    expect(link(/^0\.99987 USDC arrives on Stellar/)).toMatch(/^https:\/\/stellar\.expert\/explorer\/testnet\/tx\/[0-9a-f]{64}$/)
    expect(link(/^Circle’s faucet$/)).toBe('https://faucet.circle.com')
    expect(link(/^one of these faucets$/)).toBe(BASE_SEPOLIA.gasFaucets)
  })

  it('has nothing of the test networks on mainnet', async () => {
    chosenNetwork.name = 'mainnet'
    openWallet(POINT)
    render(<OtherChainPage />)
    await ticket().findByText(/^Sending starts in an EVM wallet/)
    expect(ticket().queryAllByRole('link', { name: /faucet|Base Sepolia/ })).toEqual([])
  })
})

it('aims at the spending account on testnet when it trusts test USDC', async () => {
  const spending = trustingSpendingAccount(USDC_TESTNET_ISSUER)
  render(<OtherChainPage />)
  expect((await ticket().findByText(/^In your spending account/)).textContent).toContain(shortStellar(spending))
})

// Breaks: test USDC is burned for a wallet address that this website cannot move it out of.
it('sends nothing on testnet to a wallet address that this website cannot move money out of', async () => {
  mockSetup.is = 'android-app'
  try {
    const { methods } = evmWallet()
    render(<OtherChainPage />)
    expect((await ticket().findByText(/^Nothing yet\. It would land in your wallet address/)).textContent).toContain('this website cannot move money out of that')
    expect(ticket().getByRole('link', { name: 'Turn USDC on in Assets' }).getAttribute('href')).toBe('/assets?add=USDC')
    await press('Connect your EVM wallet')
    await ticket().findByText('5 USDC')
    fireEvent.click(ticket().getByRole('button', { name: 'Max' }))
    await waitFor(() => expect((button(/^Send 5 USDC/) as HTMLButtonElement).disabled).toBe(false))
    await press(/^Send 5 USDC/)
    await screen.findByText(/so nothing was sent\. Turn USDC on in Assets first/)
    expect(methods).not.toContain('eth_sendTransaction')
  } finally {
    mockSetup.is = 'this-website'
  }
})

it('takes any amount of test USDC on testnet, all of it with Max', async () => {
  evmWallet({ balance: 250_000_000 })
  render(<OtherChainPage />)
  expect(screen.getByText('Test USDC, which has no value')).not.toBeNull()
  expect(ticket().getByText('Test ETH, from your EVM wallet')).not.toBeNull()
  await press('Connect your EVM wallet')
  await ticket().findByText('250 USDC')
  fireEvent.click(ticket().getByRole('button', { name: 'Max' }))
  expect((ticket().getByRole('textbox', { name: /^You send/ }) as HTMLInputElement).value).toBe('250')
  await waitFor(() => expect((button(/^Send 250 USDC/) as HTMLButtonElement).disabled).toBe(false))
})

it("links a testnet delivery on testnet's explorer", async () => {
  const delivery = 'f'.repeat(64)
  answers[hashOf('dd')] = reply({ status: 'delivered', hash: delivery, recipient: WALLET, amount: '5', feeXlm: 0.0092853 })
  render(<OtherChainPage />)
  fireEvent.change(paste().getByRole('textbox'), { target: { value: hashOf('dd') } })
  await press('Bring it in')
  await said('Delivered 5 USDC to your wallet address.')
  expect(screen.getByRole('link', { name: /^The delivery on Stellar Expert/ }).getAttribute('href')).toBe(
    `https://stellar.expert/explorer/testnet/tx/${delivery}`,
  )
})

describe('on mainnet', () => {
  beforeEach(() => {
    chosenNetwork.name = 'mainnet'
    openWallet(POINT)
  })

  const amountField = () => ticket().getByRole('textbox', { name: /^You send/ }) as HTMLInputElement
  const toCheck = () => screen.queryByRole('region', { name: 'Check it, then send' })
  /** The question about the wallet's address, as the page asks it: with the wallet's passkey and the chain. */
  const ASKING = { action: 'check-recipient', recipient: WALLET, walletKey: POINT, sourceDomain: BASE_MAINNET.domain }
  /** The same, whatever the chain. */
  const ASKING_ANY = { action: 'check-recipient', recipient: WALLET, walletKey: POINT }
  const SETTING_UP = { action: 'set-up-wallet', walletKey: POINT }
  const NOT_THERE: Check = { ok: false, reason: 'This wallet is not set up on Stellar mainnet yet.', setup: true }
  const ODD_SETTINGS = 'This wallet has settings Veil cannot sign for, so money sent to it could not be moved.'
  const MADE_IN_THE_APP = 'This wallet was set up by the Veil app on Android, so its USDC is spent from the app, not from this website.'
  /** What setting the wallet up does, in the words the wallet uses for a first spend. */
  const LINKS_IT =
    'This permanently links your wallet to this website. You will not be able to sign transactions for this wallet from the mobile app.'
  const WARNING = `Do not send money to ${shortStellar(WALLET)}, from here or from anywhere else.`
  const SET_UP = { status: 'ready', address: WALLET, created: true, hash: '9'.repeat(64), feeXlm: 0.0756815 }
  /** A wallet that is not on Stellar until Veil has set it up. */
  const notThereYet = () => {
    let there = false
    mainnet.check = () => (there ? { ok: true } : NOT_THERE)
    mainnet.setUp = () => {
      there = true
      return reply(SET_UP)
    }
  }
  /** The check's rows, by what each is. */
  const rows = (shown: HTMLElement) =>
    Object.fromEntries(
      Array.from(shown.querySelectorAll('dl > div'), (row) => [
        row.querySelector('dt')?.textContent,
        row.querySelector('dd')?.textContent,
      ]),
    )
  const checked = () => screen.findByRole('region', { name: 'Check it, then send' })
  const confirm = async () => {
    fireEvent.click(within(await checked()).getByRole('button', { name: 'Confirm & send' }))
  }
  const pasteIn = async (hash: string) => {
    fireEvent.change(paste().getByRole('textbox'), { target: { value: hash } })
    await press('Bring it in')
  }

  it('is closed when Veil says so, and still lists what has not arrived', async () => {
    mainnet.info = () => CLOSED
    keepUnfinished(WALLET, FROM_BASE)
    evmWallet()
    render(<OtherChainPage />)
    await screen.findByRole('heading', { name: 'Closed on mainnet' })
    expect(requests).toHaveBeenCalledWith('/api/cctp/deliver?network=mainnet', { cache: 'no-store' })
    expect(screen.queryByRole('region', { name: 'Your transfer' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Sent it, but it isn’t here?' })).toBeNull()
    // The page's tour says so too. There is nothing else to press.
    expect(screen.queryAllByRole('button').map((button) => button.textContent)).toEqual(['Show me around'])
    // Nor how it would go, as if it were open.
    expect(screen.queryByRole('list', { name: 'The way in' })).toBeNull()
    expect(screen.queryByText(/^Real USDC|You need no XLM/)).toBeNull()
    expect(notes()).toEqual(['Your transfer from Base has not arrived yet: 0xbbbb…bbbbbb'])
  })

  it.each([
    ['cannot be reached', () => 'offline' as const],
    ['cannot read Stellar', () => reply({ error: 'The network could not be reached. Try again.' }, 502)],
  ])('is not called closed when Veil %s: it says so, and asks again until it knows', async (_case, noAnswer) => {
    mainnet.info = noAnswer
    keepUnfinished(WALLET, FROM_BASE)
    evmWallet()
    jest.useFakeTimers()
    try {
      render(<OtherChainPage />)
      await ticket().findByText('Veil could not reach its server, so nothing can be sent or delivered yet. It will ask again.')
      expect(screen.queryByRole('heading', { name: 'Closed on mainnet' })).toBeNull()
      expect(notes()).toEqual(['Your transfer from Base has not arrived yet: 0xbbbb…bbbbbb'])
      expect((button('Deliver it now') as HTMLButtonElement).disabled).toBe(true)

      mainnet.info = () => reply(MAINNET_INFO)
      await act(async () => {
        jest.advanceTimersByTime(5_000)
      })
      await waitFor(() => expect((button('Deliver it now') as HTMLButtonElement).disabled).toBe(false))
      expect((button('Connect your EVM wallet') as HTMLButtonElement).disabled).toBe(false)
      expect(ticket().queryByText(/could not reach its server/)).toBeNull()
    } finally {
      jest.useRealTimers()
    }
  })

  it('offers nothing to send or deliver until Veil has said it delivers there', async () => {
    let answer!: () => void
    mainnet.ready = new Promise<void>((resolve) => (answer = resolve))
    evmWallet()
    render(<OtherChainPage />)
    fireEvent.change(paste().getByRole('textbox'), { target: { value: hashOf('dd') } })
    // Still asking: neither open nor closed, and nothing can start.
    expect(screen.queryByRole('heading', { name: 'Closed on mainnet' })).toBeNull()
    expect((button('Connect your EVM wallet') as HTMLButtonElement).disabled).toBe(true)
    expect((button('Bring it in') as HTMLButtonElement).disabled).toBe(true)
    expect(ticket().queryByText(/^Up to/)).toBeNull()

    answer()
    // Circle's 1.3 bps on 1 USDC, rounded up, and a unit more.
    await ticket().findByText('Up to 0.000131 USDC')
    expect((button('Connect your EVM wallet') as HTMLButtonElement).disabled).toBe(false)
    expect((button('Bring it in') as HTMLButtonElement).disabled).toBe(false)
    expect(actions).toEqual([])
    expect(asked).toEqual([])
  })

  it('offers Base alone, as real USDC, while Veil lists only that, and shows the other eight as coming', async () => {
    const { methods } = evmWallet()
    render(<OtherChainPage />)
    await connect()
    expect(chainOnTicket()).toContain('Base')
    expect(chainOnTicket()).not.toContain('Sepolia')
    expect(screen.getByText('Real USDC, 1 to 100 at a time')).not.toBeNull()
    expect(screen.queryByText('Test USDC, which has no value')).toBeNull()
    expect(ticket().getByText('ETH, from your EVM wallet')).not.toBeNull()

    fireEvent.click(ticket().getByRole('button', { name: /^From/ }))
    const picker = within(screen.getByRole('dialog'))
    expect(picker.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Base0.013% fee', ...soon('Base')])
    expect(picker.queryByRole('link')).toBeNull()

    // Pressing one does nothing: the ticket stays on Base, and the EVM wallet is not asked to move.
    const before = [...methods]
    fireEvent.click(picker.getByText('Ethereum'))
    expect(screen.queryByRole('dialog')).not.toBeNull()
    expect(chainOnTicket()).toContain('Base')
    expect(methods).toEqual(before)
  })

  it('offers exactly the chains Veil lists, starting on one of them', async () => {
    const [arbitrum, polygon] = ['Arbitrum', 'Polygon'].map((name) => MAINNET_SOURCE_CHAINS.find((c) => c.name === name)!)
    mainnet.info = () =>
      reply({
        ...MAINNET_INFO,
        sources: [
          { name: 'Arbitrum', domain: arbitrum.domain, fastFeeBps: 1.4 },
          { name: 'Polygon', domain: polygon.domain, fastFeeBps: null },
        ],
      })
    // One from Base, which Veil has closed since.
    keepUnfinished(WALLET, FROM_BASE)
    render(<OtherChainPage />)
    await waitFor(() => expect(chainOnTicket()).toContain('Arbitrum'))
    fireEvent.click(ticket().getByRole('button', { name: /^From/ }))
    const picker = within(screen.getByRole('dialog'))
    expect(picker.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Arbitrum0.014% fee', 'PolygonNo fee', ...soon('Arbitrum', 'Polygon')])
    fireEvent.click(picker.getByRole('button', { name: /^Polygon/ }))
    expect(chainOnTicket()).toContain('Polygon')

    // It is still shown, and cannot be asked for now.
    expect(notes()).toEqual(['Your transfer from Base has not arrived yet: 0xbbbb…bbbbbb'])
    expect(earlier().getByText('Veil is not delivering from Base right now. You can deliver it from here once it does.')).not.toBeNull()
    expect((button('Deliver it now') as HTMLButtonElement).disabled).toBe(true)
  })

  it('holds a transfer to between 1 and 100 USDC, and Max to 100', async () => {
    evmWallet({ balance: 250_000_000 })
    render(<OtherChainPage />)
    await press('Connect your EVM wallet')
    await ticket().findByText('250 USDC')

    fireEvent.change(amountField(), { target: { value: '0.5' } })
    expect(ticket().getByText('Send at least 1 USDC.')).not.toBeNull()
    expect((button(/^Send 0.5 USDC/) as HTMLButtonElement).disabled).toBe(true)

    // Ten characters, which the full size would cut off.
    fireEvent.change(amountField(), { target: { value: '250' } })
    expect(ticket().getByText('249.967499')).not.toBeNull()
    expect(screen.getByRole('region', { name: 'Your transfer' }).hasAttribute('data-long')).toBe(true)

    fireEvent.change(amountField(), { target: { value: '100.5' } })
    expect(ticket().getByText('Send at most 100 USDC at a time.')).not.toBeNull()
    expect((button(/^Send 100.5 USDC/) as HTMLButtonElement).disabled).toBe(true)

    fireEvent.click(ticket().getByRole('button', { name: 'Max' }))
    expect(amountField().value).toBe('100')
    expect(ticket().queryByText(/^Send at (least|most)/)).toBeNull()
    await waitFor(() => expect((button(/^Send 100 USDC/) as HTMLButtonElement).disabled).toBe(false))
  })

  it('asks Veil about the address with its passkey, then shows the whole transfer to check before the EVM wallet is asked', async () => {
    evmWallet()
    render(<OtherChainPage />)
    await connect()
    fireEvent.change(amountField(), { target: { value: '5' } })
    await press(/^Send 5 USDC/)

    const shown = await checked()
    expect(actions).toEqual([ASKING])
    expect(sent).toEqual([])
    // Nothing is set up, so nothing is said of it.
    expect(within(shown).queryByRole('note')).toBeNull()
    // Circle's 1.3 bps on 5 USDC, rounded up, and a unit more: 651 units at most.
    expect(shown.querySelector('.veil-form__said')?.textContent).toBe('5 USDC')
    expect(rows(shown)).toEqual({
      From: 'BaseYour EVM wallet 0x2fd5…1f7b13',
      Speed: 'FastUsually under a minute',
      "Circle's fee": 'Up to 0.000651 USDC',
      'You receive': 'At least 4.999349 USDC',
      To: `Your wallet address${WALLET}`,
    })

    fireEvent.click(within(shown).getByRole('button', { name: 'Back' }))
    expect(toCheck()).toBeNull()
    expect(amountField().value).toBe('5')
    expect(sent).toEqual([])

    await press(/^Send 5 USDC/)
    await confirm()
    await ticket().findByText('Circle has not seen it yet.')
    // Asked on each Send, and once more just before the burn: each time with the passkey. Nothing is set up.
    expect(actions).toEqual([ASKING, ASKING, ASKING])
    expect(sent).toHaveLength(1)
    expect(sent[0].to).toBe(BASE_MAINNET.tokenMessenger)
    // The burn is the transfer that was checked: its amount, the fee shown, and Veil's mainnet forwarder.
    const burn = decodeDepositForBurnWithHook(sent[0].data)
    const forwarder = contractBytes32(CCTP_STELLAR_MAINNET.forwarder)
    expect([burn.amount, burn.maxFee, burn.mintRecipient, burn.destinationCaller]).toEqual([
      5_000_000n,
      651n,
      forwarder,
      forwarder,
    ])
    expect(parseForwardRecipient(burn.hookData)).toBe(WALLET)
    expect(asked).toEqual([{ sourceDomain: BASE_MAINNET.domain, transactionHash: SENT_NOW, wallet: WALLET, walletKey: POINT }])
    // The passkey goes in the body, never in an address.
    expect(posted()).toEqual(Array(4).fill('/api/cctp/deliver?network=mainnet'))

    await press('Stop waiting')
    await waitFor(() => expect(notes()).toEqual(['Your transfer from Base has not arrived yet: 0xcccc…cccccc']))
  })

  it('says it is checking while Veil is asked about the address', async () => {
    let answer!: () => void
    const held = new Promise<void>((resolve) => (answer = resolve))
    mainnet.check = async () => {
      await held
      return { ok: true }
    }
    evmWallet()
    render(<OtherChainPage />)
    await connect()
    await press(/^Send 1 USDC/)
    expect((button('Checking…') as HTMLButtonElement).disabled).toBe(true)
    expect(toCheck()).toBeNull()
    answer()
    await checked()
  })

  it('sends once when Confirm is pressed twice', async () => {
    evmWallet()
    render(<OtherChainPage />)
    await connect()
    await press(/^Send 1 USDC/)
    const go = within(await checked()).getByRole('button', { name: 'Confirm & send' })
    fireEvent.click(go)
    fireEvent.click(go)
    await ticket().findByText('Circle has not seen it yet.')
    expect(sent).toHaveLength(1)
  })

  describe('the spending account', () => {
    const OFF_WORDS = 'This spending account does not take USDC. Turn USDC on in Assets: 0.5 XLM is set aside for it.'
    const OFF: Check = { ok: false, reason: OFF_WORDS, code: 'usdc-off' }
    const IN_APP: Check = { ok: false, reason: MADE_IN_THE_APP, code: 'android-wallet' }
    const USED_HERE = 'You can use it here as soon as it arrives: Send, Swap and Pay spend from this account.'
    const ON_PHONE = 'If Receive in the Veil app on your phone shows this same address, you can use it there too.'
    const asking = (account: string) => ({ ...ASKING, recipient: account, wallet: WALLET })
    /** Veil's server, which says `ofAccount` of the spending account and `ofWallet` of the wallet itself. */
    const serverSays = (ofAccount: Check, ofWallet: Check = { ok: true }) => {
      mainnet.check = ({ recipient }) => (recipient === WALLET ? ofWallet : ofAccount)
    }
    const toTheCheck = async () => {
      const wallet = evmWallet()
      render(<OtherChainPage />)
      await connect()
      await press(/^Send 1 USDC/)
      return { shown: await checked(), wallet }
    }
    const burnedFor = () => parseForwardRecipient(decodeDepositForBurnWithHook(sent[0].data).hookData)

    // Breaks: the deposit waits in the wallet contract, though the account Send, Swap and Pay use could have taken it.
    it('is where the USDC lands when it takes USDC, named in full on the check, with nothing to move afterwards', async () => {
      const account = spendingAccountWith([usdcLine()])
      serverSays({ ok: true })
      answers[SENT_NOW] = reply({ status: 'delivered', hash: 'f'.repeat(64), recipient: account, amount: '0.999869', feeXlm: 0.0253765 })
      const { shown } = await toTheCheck()
      expect(rows(shown).To).toBe(`Your spending account${account}`)
      expect(within(shown).getByText(USED_HERE)).not.toBeNull()
      expect(shown.textContent).not.toContain(ON_PHONE)
      expect(within(shown).queryByRole('radio')).toBeNull()
      expect(actions).toEqual([asking(account)])

      await confirm()
      await said('Delivered 0.999869 USDC to your spending account.')
      expect(actions).toEqual([asking(account), asking(account)])
      expect(burnedFor()).toBe(account)
      expect(asked).toEqual([{ sourceDomain: BASE_MAINNET.domain, transactionHash: SENT_NOW, wallet: WALLET, walletKey: POINT }])
      expect(ticket().getByText('Send, Swap and Pay can use it now.')).not.toBeNull()
      expect(document.body.textContent).not.toMatch(/Home (shows|then)/)
      await press('Bring in more')
      expect(ticket().getByText(/^In your spending account/).textContent).toContain(shortStellar(account))
    })

    // Breaks: somebody whose wallet the Android app set up cannot use their own deposit on the website they made it on.
    it('is where it lands for a wallet made in the Android app too, without the question about the phone', async () => {
      const account = spendingAccountWith([usdcLine()])
      serverSays({ ok: true, android: true }, IN_APP)
      answers[SENT_NOW] = reply({ status: 'delivered', hash: 'f'.repeat(64), recipient: account, amount: '0.999869', feeXlm: 0.0253765 })
      const { shown } = await toTheCheck()
      expect(rows(shown).To).toBe(`Your spending account${account}`)
      expect(within(shown).queryByRole('radio')).toBeNull()
      expect(within(shown).queryByRole('note')).toBeNull()
      // The app may use another spending account, so it is said with an if.
      expect(shown.textContent).toContain(`${USED_HERE} ${ON_PHONE}`)
      await confirm()
      await said('Delivered 0.999869 USDC to your spending account.')
      expect(burnedFor()).toBe(account)
      expect(ticket().getByText(/^Send, Swap and Pay can use it now\./).textContent).toBe(
        `Send, Swap and Pay can use it now. So can the Veil app on your phone, if Receive there shows ${shortStellar(account)}.`,
      )
      expect(document.body.textContent).not.toMatch(/Home (shows|then)|Open the Veil app/)
    })

    // Breaks: real money goes to an account whose only key is in this browser, or that another one does not open.
    it.each(['random', 'legacy', 'prf-hkdf'])('is never used when its key is of the kind "%s": the wallet address is, as before', async (mode) => {
      const account = spendingAccountWith([usdcLine()], mode)
      serverSays({ ok: true }, IN_APP)
      const { shown } = await toTheCheck()
      expect(rows(shown).To).toBe(`Your wallet address${WALLET}`)
      expect(actions).toEqual([ASKING])
      expect(within(shown).getAllByRole('radio')).toHaveLength(2)
      expect(shown.textContent).not.toContain(account)
      // Turning USDC on would not change where the next one lands, so that is not said.
      expect(within(shown).queryByRole('link', { name: 'Open Assets' })).toBeNull()
    })

    it('says, where the wallet address is, that turning USDC on makes the next deposit land there', async () => {
      const account = spendingAccountWith([])
      serverSays(OFF)
      const { shown } = await toTheCheck()
      const line = 'Turn USDC on in Assets (0.5 XLM is set aside for it), and your next deposit lands in your spending account, ready to use here.'
      expect(rows(shown).To).toBe(`Your wallet address${WALLET}`)
      expect(shown.textContent).toContain(line)
      expect(within(shown).getByRole('link', { name: 'Assets' }).getAttribute('href')).toBe('/assets')
      expect(actions).toEqual([asking(account), ASKING])
      fireEvent.click(button('Back'))
      const lands = ticket().getByText(/^In your wallet address/)
      expect(lands.textContent).toContain(line)
      // One lands there today, and Home moves it.
      expect(lands.textContent).toContain('Home then offers to move it to your spending account.')
    })

    it('is offered to a wallet made in the Android app before the question about the phone, and again after a no', async () => {
      spendingAccountWith([])
      serverSays(OFF, IN_APP)
      const { shown } = await toTheCheck()
      const offer = within(shown).getByText('To use it on this website, turn USDC on in Assets first. 0.5 XLM is set aside for it. Your next deposit then lands in your spending account.')
      const link = within(shown).getByRole('link', { name: 'Open Assets' })
      expect(link.getAttribute('href')).toBe('/assets')
      const question = within(shown).getByRole('group')
      for (const before of [offer, link]) expect(before.compareDocumentPosition(question)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
      expect((button('Confirm & send') as HTMLButtonElement).disabled).toBe(true)

      fireEvent.click(screen.getByRole('radio', { name: /^No/ }))
      const no = screen.getByRole('region', { name: 'Do not send it here' })
      expect(no.textContent).toContain('Only the Android app that holds this wallet can spend USDC sent to that address. Turn USDC on in Assets instead, then press Send again.')
      expect(no.textContent).not.toContain('press Create wallet')
    })

    it.each([
      ['is not on Stellar', null, 'no-account', 'Your spending account is not on Stellar yet. Send it about 2 XLM and turn USDC on in Assets, and your next deposit lands there, ready to use here.'],
      ['is full', [usdcLine(USDC_MAINNET_ISSUER, { limit: '50' })], 'usdc-full', 'Your spending account takes USDC, but the limit set on it leaves no room for 100 more.'],
      ['is not authorised', [usdcLine(USDC_MAINNET_ISSUER, { is_authorized: false })], 'usdc-blocked', 'Your spending account may not receive USDC now: Circle, which issues it, has not authorised it.'],
    ] as [string, object[] | null, 'no-account' | 'usdc-full' | 'usdc-blocked', string][])('says why it is not the place when it %s', async (_case, balances, code, words) => {
      spendingAccountWith(balances)
      serverSays({ ok: false, reason: 'No.', code })
      const { shown } = await toTheCheck()
      expect(rows(shown).To).toBe(`Your wallet address${WALLET}`)
      expect(shown.textContent).toContain(words)
    })

    // Breaks: they turn USDC on in another tab, as the page told them to, and the deposit still goes to the wallet address.
    it('is asked about again on every Send, whatever the form said', async () => {
      const account = spendingAccountWith([])
      serverSays(OFF)
      const { shown } = await toTheCheck()
      expect(rows(shown).To).toBe(`Your wallet address${WALLET}`)
      fireEvent.click(button('Back'))
      serverSays({ ok: true })
      await press(/^Send 1 USDC/)
      expect(rows(await checked()).To).toBe(`Your spending account${account}`)
    })

    it('is sent nothing when it can no longer take it on Confirm, and the next Send goes to the wallet address', async () => {
      spendingAccountWith([usdcLine()])
      serverSays({ ok: true })
      await toTheCheck()
      serverSays(OFF)
      await confirm()
      expect((await ticket().findByRole('alert')).textContent).toBe(`${OFF_WORDS} No USDC was sent. Press Send to check it again.`)
      expect(sent).toEqual([])
      expect(ticket().getByText(/^In your wallet address/)).not.toBeNull()
      await press(/^Send 1 USDC/)
      expect(rows(await checked()).To).toBe(`Your wallet address${WALLET}`)
    })

    // Breaks: the server answers for the wallet that is open now, and the USDC goes to the account of the one before.
    it.each([
      ['another wallet has been opened here', () => walletSession.setItem('invisible_wallet_address', 'CB2HMWD2GRCOFKZ6ETPACWPO4GE4C4BQUEDEYSLLFNUHZLZWT4EDSNBB')],
      ['its key has changed', () => walletSession.setItem('veil_signer_secret', Keypair.random().secret())],
      ['this browser no longer has its key', () => walletSession.removeItem('veil_signer_secret')],
    ])('is sent nothing when %s since the check', async (_case, change) => {
      spendingAccountWith([usdcLine()])
      serverSays({ ok: true })
      const { wallet } = await toTheCheck()
      const before = wallet.methods.length
      change()
      await confirm()
      expect((await ticket().findByRole('alert')).textContent).toBe(
        'The wallet open here has changed since the check, so no USDC was sent. Press Send to check it again.',
      )
      expect(actions).toHaveLength(1)
      expect(wallet.methods.length).toBe(before)
      expect(sent).toEqual([])
    })

    it('has its wallet set up first when that is not on Stellar yet', async () => {
      const account = spendingAccountWith([usdcLine()])
      let there = false
      mainnet.check = () => (there ? { ok: true } : NOT_THERE)
      mainnet.setUp = () => {
        there = true
        return reply(SET_UP)
      }
      const { shown } = await toTheCheck()
      expect(rows(shown)['Before that']).toMatch(/^Veil sets your wallet up/)
      expect(rows(shown).To).toBe(`Your spending account${account}`)
      await confirm()
      await ticket().findByText('Circle has not seen it yet.')
      expect(actions).toContainEqual(SETTING_UP)
      expect(burnedFor()).toBe(account)
    })

    it('keeps a transfer it could not take, says what to turn on, and brings it in after that', async () => {
      const account = spendingAccountWith([usdcLine()])
      serverSays({ ok: true })
      const kept = `${OFF_WORDS} Nothing is lost: Circle keeps your transfer, and Veil can deliver it once the account can take it.`
      answers[SENT_NOW] = reply({ error: kept, code: 'usdc-off', recipient: account }, 422)
      await toTheCheck()
      await confirm()
      expect((await screen.findByRole('alert')).textContent).toBe(kept)
      expect(earlier().getByRole('alert').textContent).toBe(kept)
      expect(notes()).toEqual(['Your transfer from Base has not arrived yet: 0xcccc…cccccc'])
      answers[SENT_NOW] = reply({ status: 'delivered', hash: 'f'.repeat(64), recipient: account, amount: '0.999869', feeXlm: 0.02 })
      await press('Deliver it now')
      await said('Delivered 0.999869 USDC to your spending account.')
      expect(unfinishedTransfers(WALLET)).toEqual([])
    })

    /** Veil's server, which delivers to a spending account only when its wallet is named. */
    const ALONE = 'On mainnet Veil delivers to a spending account (G…) only when the Veil wallet it goes with asks for it.'
    const namedOnly = (account: string, then: () => ReturnType<typeof reply>) => {
      delivering = () => (asked[asked.length - 1].walletKey ? then() : reply({ error: ALONE, code: 'recipient-refused', recipient: account }, 422))
    }
    const PASTED = { sourceDomain: BASE_MAINNET.domain, transactionHash: hashOf('dd') }

    it('is brought a pasted transfer of its own, named only once the server has said it is for it', async () => {
      const account = spendingAccountWith([usdcLine()])
      namedOnly(account, () => reply({ status: 'delivered', hash: 'f'.repeat(64), recipient: account, amount: '5', feeXlm: 0.02 }))
      render(<OtherChainPage />)
      await pasteIn(hashOf('dd'))
      await said('Delivered 5 USDC to your spending account.')
      expect(asked).toEqual([PASTED, { ...PASTED, wallet: WALLET, walletKey: POINT }])
    })

    it('has a pasted transfer of its own kept while it cannot take it', async () => {
      const account = spendingAccountWith([])
      namedOnly(account, () => reply({ error: OFF_WORDS, code: 'usdc-off', recipient: account }, 422))
      render(<OtherChainPage />)
      await pasteIn(hashOf('dd'))
      expect((await paste().findByRole('alert')).textContent).toBe(OFF_WORDS)
      expect(notes()).toEqual(['Your transfer from Base has not arrived yet: 0xdddd…dddddd'])
    })

    // Breaks: it is told to paste again a transfer that is in the list above.
    it('has one kept whose delivery failed over that, with when Veil tries again', async () => {
      const account = spendingAccountWith([])
      const retryAt = '2026-12-22T15:00:00.000Z'
      namedOnly(account, () => reply({ error: OFF_WORDS, code: 'usdc-off', recipient: account, retryAt }, 422))
      render(<OtherChainPage />)
      await pasteIn(hashOf('dd'))
      expect((await paste().findByRole('alert')).textContent).toBe(`${OFF_WORDS} Veil can try it again from ${timeLabel(Date.parse(retryAt))}.`)
      await waitFor(() => expect(notes()).toHaveLength(1))
    })

    describe('when the passkey has not been used in this session', () => {
      const WHY = 'To see whether that is your spending account, Veil needs your passkey.'
      const COULD_NOT = `The transfer is for ACCOUNT. Veil could not check whether that is your spending account, as your passkey was not used or Stellar did not answer.`
      const couldNot = (account: string) => COULD_NOT.replace('ACCOUNT', shortStellar(account))
      const arrives = (account: string) => reply({ status: 'delivered', hash: 'f'.repeat(64), recipient: account, amount: '5', feeXlm: 0.02 })

      // Breaks: the person is told that their own transfer belongs to somebody else.
      it('has the passkey asked for before a pasted transfer to a G address is called somebody else’s', async () => {
        const passkey = spendingAccountLocked()
        namedOnly(passkey.account, () => arrives(passkey.account))
        render(<OtherChainPage />)
        await pasteIn(hashOf('dd'))
        expect((await paste().findByText(new RegExp(WHY))).textContent).toBe(`This transfer is for ${shortStellar(passkey.account)}. ${WHY}`)
        // Only on a tap of its own, as a phone may refuse it otherwise.
        expect(passkey.asked).toBe(0)
        await press('Use your passkey')
        await said('Delivered 5 USDC to your spending account.')
        expect(passkey.asked).toBe(1)
        expect(asked).toEqual([PASTED, { ...PASTED, wallet: WALLET, walletKey: POINT }])
      })

      it.each([
        ['would rather not', 'Not now', 0],
        ['closes the passkey', 'Use your passkey', 1],
      ])('says plainly what it could not look at when the person %s', async (_case, name, times) => {
        const passkey = spendingAccountLocked()
        passkey.says = 'no'
        namedOnly(passkey.account, () => arrives(passkey.account))
        render(<OtherChainPage />)
        await pasteIn(hashOf('dd'))
        await press(name)
        expect((await paste().findByRole('alert')).textContent).toBe(`${ALONE} ${couldNot(passkey.account)}`)
        expect(passkey.asked).toBe(times)
        expect(asked).toEqual([PASTED])
        // No other key was made in its place.
        expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toContain('veil_signer_secret')
      })

      it('still says whose a pasted transfer is when it turns out to be somebody else’s', async () => {
        spendingAccountLocked()
        namedOnly(SOMEONE_ELSE, () => reply({ error: 'Not expected here.' }, 500))
        render(<OtherChainPage />)
        await pasteIn(hashOf('dd'))
        await press('Use your passkey')
        expect((await paste().findByRole('alert')).textContent).toBe(`${ALONE} The transfer is for ${shortStellar(SOMEONE_ELSE)}.`)
        expect(asked).toEqual([PASTED])
      })

      it('is not asked for over a pasted transfer to the wallet address', async () => {
        const passkey = spendingAccountLocked()
        answers[hashOf('dd')] = reply({ status: 'already-delivered', recipient: WALLET, amount: '5' })
        render(<OtherChainPage />)
        await pasteIn(hashOf('dd'))
        await said('This transfer was already delivered: 5 USDC to your wallet address.')
        expect(passkey.asked).toBe(0)
      })

      it('has the passkey asked for first for a listed transfer, on that tap', async () => {
        const passkey = spendingAccountLocked()
        let use = () => {}
        passkey.says = new Promise<void>((resolve) => (use = resolve))
        keepUnfinished(WALLET, FROM_BASE)
        answers[FROM_BASE.hash] = arrives(passkey.account)
        render(<OtherChainPage />)
        await press('Deliver it now')
        expect(passkey.asked).toBe(1)
        expect(earlier().getByText('Veil asks for your passkey first, to know which spending account is yours.')).not.toBeNull()
        expect(asked).toEqual([])
        use()
        await said('Delivered 5 USDC to your spending account.')
      })

      it('goes on with a listed transfer without it, and says what it could not check if that is refused', async () => {
        const passkey = spendingAccountLocked()
        passkey.says = 'no'
        keepUnfinished(WALLET, FROM_BASE)
        answers[FROM_BASE.hash] = reply({ error: 'No.', code: 'recipient-refused', recipient: passkey.account }, 422)
        render(<OtherChainPage />)
        await press('Deliver it now')
        expect((await earlier().findByRole('alert')).textContent).toBe(`No. ${couldNot(passkey.account)}`)
        expect(passkey.asked).toBe(1)
        answers[FROM_BASE.hash] = arrives(passkey.account)
        await press('Deliver it now')
        await said(`Delivered 5 USDC to ${passkey.account.slice(0, 6)}`)
      })

      it('aims the next deposit at the account once the passkey was used', async () => {
        const passkey = spendingAccountLocked()
        namedOnly(passkey.account, () => arrives(passkey.account))
        render(<OtherChainPage />)
        await ticket().findByText(/^In your wallet address/)
        await pasteIn(hashOf('dd'))
        await press('Use your passkey')
        expect((await ticket().findByText(/^In your spending account/)).textContent).toContain(shortStellar(passkey.account))
      })
    })

    it('is not promised the next deposit when that cannot land there, as its key is only in this browser', async () => {
      const account = spendingAccountWith([], 'random')
      namedOnly(account, () => reply({ error: OFF_WORDS, code: 'usdc-off', recipient: account }, 422))
      render(<OtherChainPage />)
      await pasteIn(hashOf('dd'))
      await paste().findByRole('alert')
      expect(ticket().getByText(/^In your wallet address/).textContent).not.toContain('your next deposit')
    })

    // Breaks: this wallet's passkey is sent along to have somebody else's transfer delivered at Veil's cost.
    it('is told apart from somebody else’s, whose pasted transfer is not brought in from here', async () => {
      spendingAccountWith([usdcLine()])
      namedOnly(SOMEONE_ELSE, () => reply({ error: 'Not expected here.' }, 500))
      render(<OtherChainPage />)
      await pasteIn(hashOf('dd'))
      expect((await paste().findByRole('alert')).textContent).toBe(`${ALONE} The transfer is for ${shortStellar(SOMEONE_ELSE)}.`)
      expect(asked).toEqual([PASTED])
      expect(notes()).toEqual([])
    })
  })

  it('confirms a Standard transfer: no fee to Circle, about 20 minutes, and the whole amount arrives', async () => {
    evmWallet()
    render(<OtherChainPage />)
    await connect()
    fireEvent.change(amountField(), { target: { value: '5' } })
    fireEvent.click(screen.getByRole('radio', { name: /^Standard/ }))
    await press(/^Send 5 USDC/)

    expect(rows(await checked())).toEqual({
      From: 'BaseYour EVM wallet 0x2fd5…1f7b13',
      Speed: 'StandardAbout 20 minutes',
      "Circle's fee": 'None',
      'You receive': '5 USDC',
      To: `Your wallet address${WALLET}`,
    })
    await confirm()
    await ticket().findByText('Circle has not seen it yet.')
    const burn = decodeDepositForBurnWithHook(sent[0].data)
    expect([burn.amount, burn.maxFee, burn.minFinalityThreshold]).toEqual([5_000_000n, 0n, 2000])
  })

  describe('a wallet that is not on Stellar yet', () => {
    it('is set up on Confirm, which the check says, and only then is anything sent', async () => {
      notThereYet()
      let sentBefore = -1
      let ready!: () => void
      const held = new Promise<void>((resolve) => (ready = resolve))
      const setUpNow = mainnet.setUp
      mainnet.setUp = async () => {
        sentBefore = sent.length
        await held
        return setUpNow()
      }
      evmWallet()
      render(<OtherChainPage />)
      await connect()
      await press(/^Send 1 USDC/)

      const shown = await checked()
      expect(rows(shown)['Before that']).toBe('Veil sets your wallet upVeil pays for itIt can take half a minute')
      expect(within(shown).getByRole('note').textContent).toBe(LINKS_IT)
      // Not before the person has said yes.
      expect(actions).toEqual([ASKING])

      await confirm()
      await ticket().findByText('Veil sets your wallet up on Stellar…')
      expect(sentBefore).toBe(0)
      expect(sent).toEqual([])
      // Nothing is being sent yet, and the button does not say so.
      expect(button('Setting up…')).not.toBeNull()
      expect(screen.queryByRole('button', { name: 'Sending…' })).toBeNull()
      ready()

      await ticket().findByText('Circle has not seen it yet.')
      expect(ticket().getByText('Veil sets your wallet up on Stellar: done')).not.toBeNull()
      // Set up, seen there, and asked about once more just before the burn.
      expect(actions).toEqual([ASKING, SETTING_UP, ASKING_ANY, ASKING])
      expect(sent).toHaveLength(1)
      expect(parseForwardRecipient(decodeDepositForBurnWithHook(sent[0].data).hookData)).toBe(WALLET)
    })

    // Breaks: the burn is asked for on whatever chain the EVM wallet was moved to meanwhile.
    it('has the EVM wallet moved back to its chain, if it was moved while the wallet was set up', async () => {
      notThereYet()
      const wallet = evmWallet()
      const setUpNow = mainnet.setUp
      mainnet.setUp = () => {
        wallet.moveTo({ chainId: 1 })
        return setUpNow()
      }
      render(<OtherChainPage />)
      await connect()
      await press(/^Send 1 USDC/)
      await confirm()
      await ticket().findByText('Circle has not seen it yet.')
      expect(wallet.sentOn).toEqual([BASE_MAINNET.chainId])
    })

    const notSetUp: [string, () => Answer, string][] = [
      [
        'Veil is not setting wallets up',
        () => reply({ error: 'Veil is not setting up new wallets on Stellar mainnet right now. Try again later.', code: 'setup-closed' }, 503),
        'Veil is not setting up new wallets on Stellar mainnet right now. Try again later. Nothing was sent from Base.',
      ],
      [
        'it fails',
        () => reply({ error: 'Veil could not set your wallet up on Stellar. Try again in a few minutes.', code: 'setup-failed' }, 502),
        'Veil could not set your wallet up on Stellar. Try again in a few minutes. Nothing was sent from Base.',
      ],
      [
        'Veil is busy',
        () => reply({ error: 'Veil is busy just now. Try again in a few seconds.', code: 'busy' }, 503),
        'Veil is busy just now. Try again in a few seconds. Nothing was sent from Base.',
      ],
      [
        'Veil cannot be reached',
        () => 'offline',
        'Veil could not set your wallet up. Check your connection and try again. Nothing was sent from Base.',
      ],
      [
        'it turns out to have settings Veil cannot sign for',
        () => reply({ error: ODD_SETTINGS, code: 'recipient-refused', recipient: WALLET }, 422),
        `${ODD_SETTINGS} ${WARNING} Nothing was sent from Base.`,
      ],
      [
        'it turns out to be there, made in the Android app',
        () => reply({ error: MADE_IN_THE_APP, code: 'android-wallet', recipient: WALLET }, 422),
        `${MADE_IN_THE_APP} Nothing was sent from Base.`,
      ],
      [
        'Veil says it did, and it cannot be seen there',
        () => reply(SET_UP),
        'Veil set your wallet up, but cannot see it on Stellar yet. Try again in a few seconds. Nothing was sent from Base.',
      ],
    ]
    it.each(notSetUp)('is sent nothing when %s', async (_case, setUp, words) => {
      mainnet.check = () => NOT_THERE
      mainnet.setUp = setUp
      evmWallet()
      render(<OtherChainPage />)
      await connect()
      await press(/^Send 1 USDC/)
      await confirm()
      expect((await ticket().findByRole('alert')).textContent).toBe(words)
      expect(actions).toContainEqual(SETTING_UP)
      expect(sent).toEqual([])
      expect(asked).toEqual([])
      expect(notes()).toEqual([])
      // And it can be tried again.
      expect((button(/^Send 1 USDC/) as HTMLButtonElement).disabled).toBe(false)
    })

    // Breaks: it is told that Veil cannot see the wallet yet, and tries again for ever.
    it('is sent nothing when, once set up, it turns out to be one made in the Android app', async () => {
      let there = false
      mainnet.check = () => (there ? { ok: false, reason: MADE_IN_THE_APP, code: 'android-wallet' } : NOT_THERE)
      mainnet.setUp = () => {
        there = true
        return reply(SET_UP)
      }
      evmWallet()
      render(<OtherChainPage />)
      await connect()
      await press(/^Send 1 USDC/)
      await confirm()
      expect((await ticket().findByRole('alert')).textContent).toBe(`${MADE_IN_THE_APP} Nothing was sent from Base.`)
      expect(sent).toEqual([])
      expect(notes()).toEqual([])
    })

    it('is sent nothing when, once set up, Veil finds settings it cannot sign for', async () => {
      let there = false
      mainnet.check = () => (there ? { ok: false, reason: ODD_SETTINGS } : NOT_THERE)
      mainnet.setUp = () => {
        there = true
        return reply(SET_UP)
      }
      evmWallet()
      render(<OtherChainPage />)
      await connect()
      await press(/^Send 1 USDC/)
      await confirm()
      expect((await ticket().findByRole('alert')).textContent).toBe(`${ODD_SETTINGS} ${WARNING} Nothing was sent from Base.`)
      expect(sent).toEqual([])
    })

    it('is not set up for a transfer the EVM wallet cannot pay for', async () => {
      notThereYet()
      evmWallet({ balance: 1_000_000 })
      render(<OtherChainPage />)
      await press('Connect your EVM wallet')
      await ticket().findByText('1 USDC')
      fireEvent.change(amountField(), { target: { value: '2' } })
      await press(/^Send 2 USDC/)
      await confirm()
      expect((await ticket().findByRole('alert')).textContent).toBe('Your EVM wallet holds 1 USDC on Base, less than 2.')
      expect(actions).toEqual([ASKING])
    })

    /** Veil will not deliver `hash` to this wallet until it has been set up. */
    const deliveredOnceSetUp = (hash: string) => {
      notThereYet()
      answers[hash] = reply(
        { error: 'There is no Veil wallet at this address on Stellar mainnet yet.', code: 'recipient-refused', recipient: WALLET },
        422,
      )
      const setUpNow = mainnet.setUp
      mainnet.setUp = () => {
        answers[hash] = reply({ status: 'delivered', hash: 'f'.repeat(64), recipient: WALLET, amount: '5', feeXlm: 0.0253765 })
        return setUpNow()
      }
    }
    const FROM_BEFORE = hashOf('bb')
    const leftBefore: [string, () => Promise<void>][] = [
      ['a pasted transfer', () => pasteIn(FROM_BEFORE)],
      ['one that had not arrived', () => press('Deliver it now')],
    ]

    // Breaks: the wallet is linked to this website without the person being asked.
    it.each(leftBefore)('is set up for %s once the person agrees, and it is then delivered', async (which, start) => {
      deliveredOnceSetUp(FROM_BEFORE)
      if (which !== 'a pasted transfer') keepUnfinished(WALLET, FROM_BASE)
      render(<OtherChainPage />)
      await start()
      expect((await screen.findByRole('note')).textContent).toBe(LINKS_IT)
      expect(actions).toEqual([ASKING_ANY])
      expect(asked).toHaveLength(1)
      // While the person is asked, nothing is being delivered.
      expect(screen.queryByRole('button', { name: 'Bringing it in…' })).toBeNull()

      await press('Set it up & deliver')
      await said('Delivered 5 USDC to your wallet address.')
      expect(actions).toEqual([ASKING_ANY, SETTING_UP, ASKING_ANY])
      expect(asked).toHaveLength(2)
      expect(screen.queryByRole('note')).toBeNull()
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it.each(leftBefore)('is left as it is for %s when the person would rather not', async (which, start) => {
      deliveredOnceSetUp(FROM_BEFORE)
      if (which !== 'a pasted transfer') keepUnfinished(WALLET, FROM_BASE)
      render(<OtherChainPage />)
      await start()
      await press('Not now')
      await waitFor(() => expect(screen.queryByRole('note')).toBeNull())
      expect(actions).toEqual([ASKING_ANY])
      expect(asked).toHaveLength(1)
      expect(screen.queryByRole('alert')).toBeNull()
      // It can be asked for again.
      if (which === 'a pasted transfer') await waitFor(() => expect((button('Bring it in') as HTMLButtonElement).disabled).toBe(false))
      else await waitFor(() => expect(notes()).toEqual(['Your transfer from Base has not arrived yet: 0xbbbb…bbbbbb']))
    })

    it.each([
      [
        'Veil cannot set it up now',
        NOT_THERE,
        'Veil could not set your wallet up on Stellar. Try again in a few minutes. Your transfer has not been delivered yet.',
      ],
      ['Veil cannot sign for it', { ok: false, reason: ODD_SETTINGS }, `${ODD_SETTINGS} ${WARNING}`],
    ] as const)('keeps a pasted transfer to it waiting when %s', async (_case, check, words) => {
      mainnet.check = () => check
      mainnet.setUp = () => reply({ error: 'Veil could not set your wallet up on Stellar. Try again in a few minutes.', code: 'setup-failed' }, 502)
      answers[hashOf('dd')] = reply({ error: 'Refused.', code: 'recipient-refused', recipient: WALLET }, 422)
      render(<OtherChainPage />)
      await pasteIn(hashOf('dd'))
      if (check === NOT_THERE) {
        await screen.findByRole('note')
        await press('Set it up & deliver')
      }
      expect((await paste().findByRole('alert')).textContent).toBe(words)
      expect(asked).toHaveLength(1)
    })
  })

  it('sends nothing to a wallet Veil cannot sign for, and warns against sending it money', async () => {
    mainnet.check = () => ({ ok: false, reason: ODD_SETTINGS })
    const wallet = evmWallet()
    render(<OtherChainPage />)
    await connect()
    const before = wallet.methods.length
    expect(ticket().getByText(/^In your wallet address/).textContent).toContain('Home then offers to move it')
    await press(/^Send 1 USDC/)
    expect((await ticket().findByRole('alert')).textContent).toBe(`${ODD_SETTINGS} ${WARNING}`)
    // It cannot be moved, so nothing says that Home would.
    expect(ticket().getByText(/^In your wallet address/).textContent).not.toContain('Home then')
    expect(toCheck()).toBeNull()
    expect(actions.filter(({ action }) => action === 'set-up-wallet')).toEqual([])
    expect(wallet.methods.slice(before)).toEqual([])
  })

  describe('a wallet made in the Android app', () => {
    const IN_APP: Check = { ok: false, reason: MADE_IN_THE_APP, code: 'android-wallet' }
    const NOTICE =
      'This wallet was set up by the Veil app on Android. The USDC will arrive in it, and you spend it from the app, not from this website.'
    /** With the address as the app's Receive screen writes it, to be compared. */
    const QUESTION = `Open Receive in the Veil app on your Android phone, on Mainnet. Is this its Contract address? ${WALLET.slice(0, 6)}…${WALLET.slice(-6)}`
    const NOT_THEIRS = 'This wallet does not answer to the passkey sent with it, so money sent to it could not be moved from here.'
    const radio = (name: RegExp) => screen.getByRole('radio', { name }) as HTMLInputElement
    const go = () => screen.queryByRole('button', { name: 'Confirm & send' }) as HTMLButtonElement | null
    /** Connect, and press Send. */
    const toTheCheck = async () => {
      const wallet = evmWallet()
      render(<OtherChainPage />)
      await connect()
      const before = wallet.methods.length
      await press(/^Send 1 USDC/)
      return { shown: await checked(), since: () => wallet.methods.slice(before) }
    }
    beforeEach(() => {
      mainnet.check = () => IN_APP
    })

    // Breaks: USDC is sent before the person has said they can use it there.
    it('says where it is spent before anything else, and waits for an answer before it can be sent', async () => {
      const { shown, since } = await toTheCheck()
      expect(actions).toEqual([ASKING])
      expect(within(shown).getByRole('note').textContent).toBe(NOTICE)
      // Straight after the heading, ahead of the question and the transfer.
      expect(shown.children[1].textContent).toBe(NOTICE)
      expect(within(shown).getByRole('group', { name: QUESTION })).toBe(shown.children[2])
      expect([radio(/^Yes/).checked, radio(/^No/).checked]).toEqual([false, false])
      expect(rows(shown).To).toBe(`Your wallet address${WALLET}`)

      expect(go()?.disabled).toBe(true)
      expect(shown.textContent).toContain('First say, above, whether the app shows this address.')
      fireEvent.click(go()!)
      expect(toCheck()).not.toBeNull()
      expect(since()).toEqual([])
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it('is sent the USDC once they say yes, and the page then sends them to the app, not to Home', async () => {
      answers[SENT_NOW] = reply({ status: 'delivered', hash: 'f'.repeat(64), recipient: WALLET, amount: '0.999869', feeXlm: 0.0253765, android: true })
      await toTheCheck()
      fireEvent.click(radio(/^Yes/))
      // What using it there takes, before it is sent and not after.
      expect(
        screen.getByText(
          'Receiving it needs no XLM. Using it does: have about 2 XLM in the app. If USDC is not listed there, open Receive and tap Enable USDC.',
        ),
      ).not.toBeNull()
      expect(go()?.disabled).toBe(false)
      fireEvent.click(go()!)

      await said('Delivered 0.999869 USDC to your wallet address.')
      expect(sent).toHaveLength(1)
      expect(sent[0].to).toBe(BASE_MAINNET.tokenMessenger)
      const burn = decodeDepositForBurnWithHook(sent[0].data)
      expect([burn.amount, parseForwardRecipient(burn.hookData)]).toEqual([1_000_000n, WALLET])
      expect(actions).toEqual([ASKING, ASKING])
      expect(asked).toEqual([{ sourceDomain: BASE_MAINNET.domain, transactionHash: SENT_NOW, wallet: WALLET, walletKey: POINT }])

      expect(ticket().getByText('Open the Veil app on your Android phone to use it.')).not.toBeNull()
      expect(ticket().getByText(/tap Enable USDC/)).not.toBeNull()
      expect(document.body.textContent).not.toMatch(/Home (shows|then)/)
      expect(screen.queryByRole('link', { name: 'See it on Home' })).toBeNull()
      await press('Bring in more')
      expect(ticket().getByText(/^In your wallet address/).textContent).toContain('You spend it from the Veil app on your Android phone.')
    })

    it('says the same when the server delivered it but could not read the wallet again', async () => {
      answers[SENT_NOW] = reply({ status: 'already-delivered', recipient: WALLET, amount: '0.999869' })
      await toTheCheck()
      fireEvent.click(radio(/^Yes/))
      fireEvent.click(go()!)
      await said('This transfer was already delivered: 0.999869 USDC to your wallet address.')
      expect(ticket().getByText('Open the Veil app on your Android phone to use it.')).not.toBeNull()
      expect(document.body.textContent).not.toMatch(/Home (shows|then)/)
    })

    it('is sent nothing when they say no, and they are told what to do instead', async () => {
      const { since } = await toTheCheck()
      fireEvent.click(radio(/^No/))
      const shown = screen.getByRole('region', { name: 'Do not send it here' })
      expect(shown.textContent).toContain(
        'Only the Android app that holds this wallet can spend the USDC. The iPhone app cannot. Make a wallet on this website instead, and bring your USDC to that one.',
      )
      expect(shown.textContent).toContain('Open app.useveilapp.xyz there, press Create wallet, and check that it is on Mainnet.')
      expect(go()).toBeNull()
      // It can be put right, or left.
      fireEvent.click(radio(/^Yes/))
      expect(go()?.disabled).toBe(false)
      fireEvent.click(radio(/^No/))
      fireEvent.click(button('Back'))
      expect(ticket().getByRole('textbox', { name: /^You send/ })).not.toBeNull()
      expect(since()).toEqual([])
    })

    // Breaks: a yes from before is taken for a yes now.
    it('asks every time, with nothing chosen, and keeps no answer', async () => {
      const wallet = evmWallet()
      const page = render(<OtherChainPage />)
      await connect()
      const kept = () => JSON.stringify([{ ...localStorage }, { ...sessionStorage }])
      const before = kept()
      await press(/^Send 1 USDC/)
      await checked()
      fireEvent.click(radio(/^Yes/))
      expect(kept()).toBe(before)
      fireEvent.click(button('Back'))
      const notAnswered = async () => {
        await press(/^Send 1 USDC/)
        await checked()
        expect([radio(/^Yes/).checked, radio(/^No/).checked, go()?.disabled]).toEqual([false, false, true])
      }
      await notAnswered()

      // After one that was sent, too, and on another visit.
      answers[SENT_NOW] = reply({ status: 'delivered', hash: 'f'.repeat(64), recipient: WALLET, amount: '0.999869', feeXlm: 0.02, android: true })
      fireEvent.click(radio(/^Yes/))
      fireEvent.click(go()!)
      await said('Delivered 0.999869 USDC')
      await press('Bring in more')
      await notAnswered()
      page.unmount()
      render(<OtherChainPage />)
      await connect()
      await notAnswered()
      expect(wallet.methods.filter((method) => method === 'eth_sendTransaction')).toHaveLength(1)
    })

    // Breaks: they said yes to one thing, and USDC is burned for another.
    it.each([
      ['is another passkey’s', { ok: false, reason: NOT_THEIRS }, NOT_THEIRS],
      ['has settings Veil cannot sign for', { ok: false, reason: ODD_SETTINGS }, ODD_SETTINGS],
      ['is one for this website after all', { ok: true }, 'What Veil found about this wallet has changed, so no USDC was sent. Press Send to check it again.'],
    ] as [string, Check, string][])('is sent nothing when Veil says after the yes that it %s', async (_case, then, words) => {
      let times = 0
      mainnet.check = () => (++times === 1 ? IN_APP : then)
      await toTheCheck()
      fireEvent.click(radio(/^Yes/))
      fireEvent.click(go()!)
      expect((await ticket().findByRole('alert')).textContent).toBe(words)
      expect(actions).toEqual([ASKING, ASKING])
      expect(sent).toEqual([])
      expect(notes()).toEqual([])
    })

    it('is sent nothing when another wallet has been opened here since the yes', async () => {
      const OTHER_POINT = '04' + '3d'.repeat(64)
      mainnet.check = ({ walletKey }) => (walletKey === POINT ? IN_APP : { ok: false, reason: NOT_THEIRS })
      await toTheCheck()
      fireEvent.click(radio(/^Yes/))
      walletSession.setItem('invisible_wallet_address', 'CB2HMWD2GRCOFKZ6ETPACWPO4GE4C4BQUEDEYSLLFNUHZLZWT4EDSNBB')
      walletLocal.setItem('invisible_wallet_public_key', OTHER_POINT)
      fireEvent.click(go()!)
      expect((await ticket().findByRole('alert')).textContent).toBe(NOT_THEIRS)
      expect(actions[1]).toEqual({ ...ASKING, walletKey: OTHER_POINT })
      expect(sent).toEqual([])
    })

    it('is asked about on the check when the answer was yes for this website before', async () => {
      let times = 0
      mainnet.check = () => (++times === 1 ? { ok: true } : IN_APP)
      const { shown } = await toTheCheck()
      expect(within(shown).queryByRole('radio')).toBeNull()
      await confirm()
      expect((await ticket().findByRole('alert')).textContent).toBe(`${MADE_IN_THE_APP} No USDC was sent. Press Send to check it again.`)
      expect(sent).toEqual([])
      await press(/^Send 1 USDC/)
      await checked()
      expect(go()?.disabled).toBe(true)
    })

    it('has a transfer already on its way delivered when it was made there meanwhile', async () => {
      keepUnfinished(WALLET, FROM_BASE)
      let times = 0
      delivering = () =>
        ++times === 1
          ? reply({ error: 'This wallet is not set up on Stellar mainnet yet.', code: 'recipient-refused', recipient: WALLET, setup: true }, 422)
          : reply({ status: 'delivered', hash: 'f'.repeat(64), recipient: WALLET, amount: '5', feeXlm: 0.02, android: true })
      render(<OtherChainPage />)
      await press('Deliver it now')
      await said('Delivered 5 USDC to your wallet address.')
      expect(actions).toEqual([ASKING_ANY])
    })
  })

  it('still brings in a transfer already on its way to a wallet made in the Android app, and says where to move it', async () => {
    keepUnfinished(WALLET, FROM_BASE)
    answers[FROM_BASE.hash] = reply({
      status: 'delivered', hash: 'f'.repeat(64), recipient: WALLET, amount: '5', feeXlm: 0.0253765, android: true,
    })
    render(<OtherChainPage />)
    await press('Deliver it now')
    await said('Delivered 5 USDC to your wallet address.')
    expect(earlier().getByText('Open the Veil app on your Android phone to use it.')).not.toBeNull()
    expect(screen.queryByText(/^Home shows it/)).toBeNull()
  })

  // Breaks: the result of one transfer is read as the result of the one in the form.
  it('finishes an earlier transfer in a place of its own above the form, never in it', async () => {
    evmWallet()
    keepUnfinished(WALLET, { domain: 0, hash: hashOf('aa') })
    keepUnfinished(WALLET, FROM_BASE)
    render(<OtherChainPage />)
    await connect()
    const place = screen.getByRole('region', { name: 'Your earlier transfers' })
    const form = screen.getByRole('region', { name: 'Your transfer' })
    expect(place.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(notes()).toHaveLength(2)
    expect(ticket().queryByRole('button', { name: 'Deliver it now' })).toBeNull()

    fireEvent.click(earlier().getAllByRole('button', { name: 'Deliver it now' })[0])
    await earlier().findByText('Circle has not seen it yet.')
    // One link to each transfer, and the other one waits its turn.
    expect(earlier().getAllByRole('link')).toHaveLength(2)
    expect((earlier().getByRole('button', { name: 'Deliver it now' }) as HTMLButtonElement).disabled).toBe(true)
    expect(ticket().queryByText(/Circle has not seen it/)).toBeNull()
    fireEvent.click(button('Stop waiting'))
    await waitFor(() => expect(earlier().getAllByRole('button', { name: 'Deliver it now' })).toHaveLength(2))
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Your earlier transfers' }))

    answers[FROM_BASE.hash] = reply({ status: 'delivered', hash: 'f'.repeat(64), recipient: WALLET, amount: '25', feeXlm: 0.05 })
    fireEvent.click(earlier().getAllByRole('button', { name: 'Deliver it now' })[0])
    await earlier().findByText(/^Delivered 25 USDC to your wallet address\./)
    expect(earlier().getByText(/^Base transaction/)).not.toBeNull()
    expect(form.textContent).not.toMatch(/Delivered|25 USDC/)
    expect(notes()).toHaveLength(1)
  })

  it('puts a transfer sent from here above the form when Veil fails to deliver it, with the way to ask again', async () => {
    answers[SENT_NOW] = reply({ error: 'It failed on Stellar.', code: 'delivery-failed-twice', hash: 'e'.repeat(64) }, 409)
    evmWallet()
    render(<OtherChainPage />)
    await connect()
    await press(/^Send 1 USDC/)
    await confirm()
    await screen.findByRole('region', { name: 'Your earlier transfer' })
    expect((await earlier().findByRole('alert')).textContent).toBe('It failed on Stellar.')
    expect(ticket().queryByRole('alert')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Your earlier transfer' }))
    expect(earlier().getAllByRole('link')).toHaveLength(1)
    expect((button('Deliver it now') as HTMLButtonElement).disabled).toBe(false)
  })

  it('says it is the chain, and nothing against the wallet, when the chain is refused, without asking further', async () => {
    const reason = 'Veil is not taking deposits from that chain right now.'
    mainnet.check = () => ({ ok: false, reason, code: 'chain-closed' })
    evmWallet()
    render(<OtherChainPage />)
    await connect()
    await press(/^Send 1 USDC/)
    expect((await ticket().findByRole('alert')).textContent).toBe(reason)
    expect(actions).toEqual([ASKING])
    expect(sent).toEqual([])
  })

  it.each([
    ['cannot read Stellar', { status: 502, error: 'The network could not be reached. Try again.' }, 'The network could not be reached. Try again.'],
    ['cannot be reached', 'offline', 'Veil could not check where it delivers. Check your connection and try again.'],
  ] as const)('shows why, and asks the EVM wallet nothing, when Veil %s', async (_case, check, words) => {
    mainnet.check = () => check
    const wallet = evmWallet()
    render(<OtherChainPage />)
    await connect()
    const before = wallet.methods.length
    await press(/^Send 1 USDC/)
    expect((await ticket().findByRole('alert')).textContent).toBe(words)
    expect(toCheck()).toBeNull()
    expect(wallet.methods.slice(before)).toEqual([])
    expect(sent).toEqual([])
  })

  it('asks again on Confirm, and burns nothing when the answer has changed', async () => {
    let times = 0
    mainnet.check = () => (++times === 1 ? { ok: true } : { ok: false, reason: ODD_SETTINGS })
    evmWallet()
    render(<OtherChainPage />)
    await connect()
    await press(/^Send 1 USDC/)
    await confirm()

    expect((await ticket().findByRole('alert')).textContent).toBe(ODD_SETTINGS)
    expect(ticket().getByText(/^In your wallet address/).textContent).not.toContain('Home then')
    expect(actions).toEqual([ASKING, ASKING])
    expect(sent).toEqual([])
    expect(asked).toEqual([])
    expect(notes()).toEqual([])
  })

  // Breaks: a browser that has lost the wallet's passkey burns USDC it could not move afterwards.
  it('sends nothing from a browser without the passkey of the wallet, and does not blame the address', async () => {
    walletLocal.removeItem('invisible_wallet_public_key')
    const reason = 'This browser has no passkey for this wallet. Recover the wallet here first, then try again.'
    mainnet.check = () => ({ ok: false, reason, code: 'no-passkey' })
    evmWallet()
    render(<OtherChainPage />)
    await connect()
    await press(/^Send 1 USDC/)
    expect((await ticket().findByRole('alert')).textContent).toBe(reason)
    expect(sent).toEqual([])
    expect(asked).toEqual([])
  })

  describe("the wallet's passkey", () => {
    /** What the page asks of Veil about the address, with `stored` kept as the passkey. */
    const askedWith = async (stored: string | null) => {
      if (stored === null) walletLocal.removeItem('invisible_wallet_public_key')
      else walletLocal.setItem('invisible_wallet_public_key', stored)
      evmWallet()
      render(<OtherChainPage />)
      await connect()
      await press(/^Send 1 USDC/)
      await waitFor(() => expect(actions.length).toBeGreaterThan(0))
      return actions[0]
    }

    it('is sent as hex, also when an older version kept it as base64url', async () => {
      // Bytes whose base64 has both characters base64url writes another way.
      const point = '04' + 'fbff'.repeat(32)
      const bytes = (point.match(/../g) ?? []).map((pair) => parseInt(pair, 16))
      const base64 = btoa(String.fromCharCode(...bytes))
      expect(base64).toMatch(/\+/)
      expect(base64).toMatch(/\//)
      const stored = base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
      expect(await askedWith(stored)).toEqual({ ...ASKING, walletKey: point })
      await checked()
    })

    it("is mainnet's own, not the one kept for testnet", async () => {
      expect(localStorage.getItem('invisible_wallet_public_key')).toBe(TESTNET_POINT)
      expect(localStorage.getItem('invisible_wallet_public_key_mainnet')).toBe(POINT)
      expect(await askedWith(POINT)).toEqual(ASKING)
      await checked()
    })

    it('is left out when there is none, and a wallet that is not there is then sent nothing', async () => {
      const reason = 'There is no Veil wallet at this address on Stellar mainnet yet.'
      mainnet.check = () => ({ ok: false, reason })
      expect(await askedWith(null)).toEqual({
        action: 'check-recipient',
        recipient: WALLET,
        sourceDomain: BASE_MAINNET.domain,
      })
      expect((await ticket().findByRole('alert')).textContent).toBe(`${reason} ${WARNING}`)
      expect(sent).toEqual([])
      expect(actions.filter(({ action }) => action === 'set-up-wallet')).toEqual([])
    })
  })

  it("delivers a pasted transfer, without this wallet's passkey, and links the delivery on mainnet's explorer", async () => {
    render(<OtherChainPage />)
    expect(paste().getByText(/^It has to be/).textContent).toBe(
      'It has to be from Base, of 1 USDC or more, and to this wallet, its spending account or another Veil wallet already set up on Stellar.',
    )
    const delivery = 'f'.repeat(64)
    answers[hashOf('dd')] = reply({ status: 'delivered', hash: delivery, recipient: WALLET, amount: '5', feeXlm: 0.0253765 })
    await pasteIn(hashOf('dd'))

    await said('Delivered 5 USDC to your wallet address. Veil paid the Stellar fee of 0.0253765 XLM.')
    expect(screen.getByRole('link', { name: /^The delivery on Stellar Expert/ }).getAttribute('href')).toBe(
      `https://stellar.expert/explorer/public/tx/${delivery}`,
    )
    expect(asked).toEqual([{ sourceDomain: BASE_MAINNET.domain, transactionHash: hashOf('dd') }])
    expect(posted()).toEqual(['/api/cctp/deliver?network=mainnet'])
  })

  it('says whose a pasted transfer is when Veil will not deliver to that wallet, and leaves this one alone', async () => {
    spendingAccountWith(null)
    const error = 'There is no Veil wallet at this address on Stellar mainnet yet.'
    answers[hashOf('dd')] = reply({ error, code: 'recipient-refused', recipient: SOMEONE_ELSE }, 422)
    render(<OtherChainPage />)
    await pasteIn(hashOf('dd'))
    expect((await paste().findByRole('alert')).textContent).toBe(`${error} The transfer is for ${shortStellar(SOMEONE_ELSE)}.`)
    expect(actions).toEqual([])
  })

  it.each([
    ['answers that it cannot', () => reply({ error: 'The network could not be reached. Try again.' }, 502)],
    [
      'cannot be reached',
      () => {
        throw new TypeError('Failed to fetch')
      },
    ],
  ])('keeps waiting when Veil %s for a moment', async (_case, noAnswer) => {
    keepUnfinished(WALLET, FROM_BASE)
    // jsdom has no Response. The page makes one for a connection that dropped.
    const Reply = function (this: object, _body: null, { status }: { status: number }) {
      return reply({}, status)
    }
    Object.assign(globalThis, { Response: Reply })
    delivering = noAnswer
    render(<OtherChainPage />)
    await press('Deliver it now')

    await earlier().findByText('Veil could not get an answer just now. It will ask again in 5 seconds.')
    expect(screen.queryByRole('alert')).toBeNull()
    await press('Stop waiting')
    await waitFor(() => expect(notes()).toEqual(['Your transfer from Base has not arrived yet: 0xbbbb…bbbbbb']))
  })

  // Breaks: a person whose USDC has left is shown an error, because its chain was closed meanwhile.
  it('keeps waiting, calmly, for a transfer whose chain is closed while it is on the way', async () => {
    const error = 'Veil is not delivering from Base right now. Nothing is lost: Circle keeps your transfer, and Veil can deliver it once Base is open again.'
    keepUnfinished(WALLET, FROM_BASE)
    answers[FROM_BASE.hash] = reply({ error, code: 'chain-closed' }, 503)
    render(<OtherChainPage />)
    await press('Deliver it now')
    await earlier().findByText(`${error} It will ask again in 5 seconds.`)
    expect(screen.queryByRole('alert')).toBeNull()
    await press('Stop waiting')
    await waitFor(() => expect(notes()).toEqual(['Your transfer from Base has not arrived yet: 0xbbbb…bbbbbb']))
  })

  describe('a delivery that failed on Stellar', () => {
    const ONCE = 'Veil tried to deliver this transfer and it failed on Stellar.'
    const TWICE = 'Veil tried twice to deliver this transfer and it failed on Stellar both times, so Veil will not try it again by itself.'
    const failedOnce = (retryAt: string) => reply({ error: ONCE, code: 'delivery-failed', hash: 'e'.repeat(64), retryAt }, 409)

    it('says when Veil can try it again, and keeps one sent from here', async () => {
      const retryAt = '2026-12-19T15:00:00.000Z'
      keepUnfinished(WALLET, FROM_BASE)
      answers[FROM_BASE.hash] = failedOnce(retryAt)
      render(<OtherChainPage />)
      await press('Deliver it now')

      const alert = await earlier().findByRole('alert')
      const time = alert.querySelector('time')
      expect(time?.dateTime).toBe(retryAt)
      expect(time?.textContent).toBe(timeLabel(Date.parse(retryAt)))
      expect(alert.textContent).toBe(`${ONCE} Veil can try it again from ${timeLabel(Date.parse(retryAt))}.`)
      expect(asked).toHaveLength(1)
      expect(notes()).toEqual(['Your transfer from Base has not arrived yet: 0xbbbb…bbbbbb'])

      // The time goes with the error it belongs to.
      answers[FROM_BASE.hash] = reply({ error: TWICE, code: 'delivery-failed-twice', hash: 'e'.repeat(64) }, 409)
      await press('Deliver it now')
      await waitFor(() => expect(earlier().getByRole('alert').textContent).toBe(TWICE))
      expect(notes()).toEqual(['Your transfer from Base has not arrived yet: 0xbbbb…bbbbbb'])
    })

    it('asks for a pasted one to be pasted again then, as it is not kept', async () => {
      const retryAt = '2026-12-19T15:00:00.000Z'
      answers[hashOf('dd')] = failedOnce(retryAt)
      render(<OtherChainPage />)
      await pasteIn(hashOf('dd'))
      expect((await paste().findByRole('alert')).textContent).toBe(
        `${ONCE} Veil can try it again from ${timeLabel(Date.parse(retryAt))}. Paste it again then.`,
      )
      expect(notes()).toEqual([])
    })
  })
})

describe('a transfer sent from somewhere else', () => {
  const HEAD = 1_000_000
  const NOW = Date.UTC(2026, 11, 22, 6, 0, 0)
  const DELIVERY = 'f'.repeat(64)
  const word = (value: string | number | bigint) =>
    (typeof value === 'string' ? value.replace(/^0x/, '').toLowerCase() : value.toString(16)).padStart(64, '0')
  const hex = (n: number) => `0x${n.toString(16)}`

  /** A burn of `usdc` whole USDC to this wallet, `ago` blocks back, as TokenMessengerV2 logs it. */
  const burn = (hash: string, usdc: number, ago: number, recipient = WALLET): BurnLog => {
    const onMainnet = chosenNetwork.name === 'mainnet'
    const chain = onMainnet ? BASE_MAINNET : BASE_SEPOLIA
    const circle = CCTP_STELLAR[chosenNetwork.name]
    const forwarder = contractBytes32(circle.forwarder)
    const hook = bytesToHex(forwarderHookData(recipient)).slice(2)
    return {
      address: chain.tokenMessenger,
      topics: [BURN_EVENT, `0x${word(chain.usdc)}`, `0x${word(EVM)}`, `0x${word(1000)}`],
      data:
        '0x' + word(usdc * 1_000_000) + word(forwarder) + word(STELLAR_DOMAIN) + word(contractBytes32(circle.minter)) +
        word(forwarder) + word(0) + word(224) + word(hook.length / 2) + hook.padEnd(Math.ceil(hook.length / 64) * 64, '0'),
      blockNumber: hex(HEAD - ago),
      logIndex: '0x0',
      transactionHash: hash,
    }
  }
  /** The EVM wallet above, whose provider can also be asked for logs, with `refuses` for one that answers none. */
  const evmWith = (logs: BurnLog[], { refuses = false, hold }: { refuses?: boolean; hold?: Promise<void> } = {}) => {
    const wallet = evmWallet()
    const { ethereum } = window as unknown as { ethereum: { request: (q: { method: string; params?: unknown }) => Promise<unknown> } }
    const real = ethereum.request
    ethereum.request = async (question) => {
      const { method, params } = question
      if (method === 'eth_getBlockByNumber') {
        const [tag] = params as [string]
        const number = tag === 'latest' ? HEAD : Number(tag)
        return { number: hex(number), timestamp: hex((NOW - (HEAD - number) * 2000) / 1000) }
      }
      if (method === 'eth_getLogs') {
        wallet.methods.push(method)
        await hold
        if (refuses) throw Object.assign(new Error('request limit reached'), { code: -32011 })
        const [{ fromBlock, toBlock }] = params as [{ fromBlock: string; toBlock: string }]
        return logs.filter(({ blockNumber }) => Number(blockNumber) >= Number(fromBlock) && Number(blockNumber) <= Number(toBlock))
      }
      return real(question)
    }
    return wallet
  }
  const rows = () => elsewhere().queryAllByRole('listitem').map((row) => row.textContent)
  const lookedBack = (words: string) =>
    waitFor(() => expect(elsewhere().getByText(/^Veil looked through/).textContent).toMatch(words))

  // Breaks: the person has to know what a transaction hash is, and find it, to have their USDC brought in.
  it('is found and brought in with one press, connecting first, and only what has not arrived is delivered', async () => {
    chosenNetwork.name = 'mainnet'
    openWallet(POINT)
    const wallet = evmWith([burn(hashOf('a1'), 3, 100), burn(hashOf('a2'), 25, 50_000), burn(hashOf('a3'), 9, 10, SOMEONE_ELSE)])
    answers[hashOf('a1')] = reply({ status: 'delivered', hash: DELIVERY, recipient: WALLET, amount: '2.99', feeXlm: 0.0253765 })
    answers[hashOf('a2')] = reply({ status: 'already-delivered', recipient: WALLET, amount: '25' })
    render(<OtherChainPage />)
    await press('Find my transfer')

    await waitFor(() => expect(rows()).toHaveLength(2))
    await elsewhere().findByText('Here already')
    expect(rows()[0]).toMatch(/^3 USDCLeft Base .*Brought in now2\.99 USDC arrived in your wallet address\. See the delivery$/)
    expect(rows()[1]).toMatch(/^25 USDCLeft Base .*Here already25 USDC arrived in your wallet address\.$/)
    await lookedBack('0x2fd5…1f7b13 on Base, back to ')
    expect(elsewhere().getByRole('link', { name: 'See the delivery' }).getAttribute('href')).toBe(
      `https://stellar.expert/explorer/public/tx/${DELIVERY}`,
    )
    expect(elsewhere().getByRole('link', { name: 'See it on Home' })).not.toBeNull()
    // Asked as a pasted one is, each once, and the EVM wallet is only read.
    expect(asked).toEqual([hashOf('a1'), hashOf('a2')].map((transactionHash) => ({ sourceDomain: 6, transactionHash })))
    expect(sent).toEqual([])
    expect(new Set(wallet.methods)).toEqual(
      new Set(['eth_requestAccounts', 'wallet_switchEthereumChain', 'eth_chainId', 'eth_accounts', 'eth_call', 'eth_getLogs']),
    )
    expect(unfinishedTransfers(WALLET)).toEqual([])
    await waitFor(() => expect((button('Find my transfer') as HTMLButtonElement).disabled).toBe(false))
  })

  it('is brought in to the spending account too, naming the wallet it goes with, and kept when that cannot take it', async () => {
    chosenNetwork.name = 'mainnet'
    openWallet(POINT)
    const account = spendingAccountWith([usdcLine()])
    evmWith([burn(hashOf('a1'), 3, 100, account), burn(hashOf('a2'), 25, 50_000, account), burn(hashOf('a3'), 2, 60_000)])
    answers[hashOf('a1')] = reply({ status: 'delivered', hash: DELIVERY, recipient: account, amount: '2.99', feeXlm: 0.0253765 })
    answers[hashOf('a2')] = reply({ error: 'It has no room.', code: 'usdc-full', recipient: account }, 422)
    answers[hashOf('a3')] = reply({ status: 'already-delivered', recipient: WALLET, amount: '2' })
    render(<OtherChainPage />)
    await press('Find my transfer')
    await elsewhere().findByText('Here already')
    expect(rows()[0]).toMatch(/Brought in now2\.99 USDC arrived in your spending account\. See the delivery$/)
    expect(rows()[1]).toMatch(/Not brought inIt has no room\.$/)
    const own = { wallet: WALLET, walletKey: POINT }
    expect(asked).toEqual([
      { sourceDomain: 6, transactionHash: hashOf('a1'), ...own },
      { sourceDomain: 6, transactionHash: hashOf('a2'), ...own },
      { sourceDomain: 6, transactionHash: hashOf('a3') },
    ])
    expect(unfinishedTransfers(WALLET)).toEqual([{ domain: 6, hash: hashOf('a2') }])
    await waitFor(() => expect(notes()).toHaveLength(1))
  })

  it('waits for one to the spending account with the others, naming its wallet each time', async () => {
    chosenNetwork.name = 'mainnet'
    openWallet(POINT)
    const account = spendingAccountWith([usdcLine()])
    evmWith([burn(hashOf('a1'), 3, 100, account)])
    render(<OtherChainPage />)
    await press('Find my transfer')
    await elsewhere().findByRole('button', { name: 'Stop waiting' })
    answers[hashOf('a1')] = reply({ status: 'delivered', hash: DELIVERY, recipient: account, amount: '2.99', feeXlm: 0.02 })
    await waitFor(() => expect(rows()[0]).toMatch(/arrived in your spending account/), { timeout: 8_000 })
    expect(asked).toHaveLength(2)
    for (const question of asked) expect(question).toMatchObject({ wallet: WALLET, walletKey: POINT })
  }, 15_000)

  // Breaks: Veil delivers the other of the two, and refuses it for want of the wallet it goes with.
  it('names the wallet for a transaction that also pays the spending account', async () => {
    chosenNetwork.name = 'mainnet'
    openWallet(POINT)
    const account = spendingAccountWith([usdcLine()])
    evmWith([{ ...burn(hashOf('a1'), 3, 100, account), logIndex: '0x1' }, { ...burn(hashOf('a1'), 2, 100), logIndex: '0x9' }])
    answers[hashOf('a1')] = reply({ status: 'delivered', hash: DELIVERY, recipient: account, amount: '3', feeXlm: 0.02 })
    render(<OtherChainPage />)
    await press('Find my transfer')
    await elsewhere().findByText('Brought in now')
    expect(asked).toEqual([{ sourceDomain: 6, transactionHash: hashOf('a1'), wallet: WALLET, walletKey: POINT }])
  })

  // Breaks: the person's own spending account is not known here, no passkey would bring it back, and they are told that there is no transfer.
  it('says what it did not look at when this browser does not have the spending key, and how to bring it back', async () => {
    chosenNetwork.name = 'mainnet'
    openWallet(POINT)
    walletLocal.setItem('invisible_wallet_key_id', 'QUJDRA')
    // How the key was made is one setting for both networks: the wallet on the other one was opened from its phrase.
    localStorage.setItem('veil_feepayer_mode', 'phrase')
    const own = Keypair.random().publicKey()
    evmWith([burn(hashOf('a1'), 3, 100, own)])
    render(<OtherChainPage />)
    await press('Find my transfer')
    await elsewhere().findByRole('heading', { name: 'No transfer to your wallet address found' })
    const note = await elsewhere().findByText(/^Veil did not look for transfers to your spending account/)
    expect(note.textContent).toBe(
      'Veil did not look for transfers to your spending account, as this browser does not have its key. Recover the wallet here to bring it back.',
    )
    expect(within(note).getByRole('link', { name: 'Recover the wallet here' }).getAttribute('href')).toBe('/recover')

    answers[hashOf('dd')] = reply({ error: 'Only for the wallet it goes with.', code: 'recipient-refused', recipient: own }, 422)
    fireEvent.change(paste().getByRole('textbox'), { target: { value: hashOf('dd') } })
    await press('Bring it in')
    expect((await paste().findByRole('alert')).textContent).toBe(
      `Only for the wallet it goes with. The transfer is for ${shortStellar(own)}. Veil could not check whether that is your spending account, as this browser does not have its key.`,
    )
  })

  describe('when the passkey has not been used in this session', () => {
    const NOT_LOOKED = 'Veil did not look for transfers to your spending account, as your passkey was not used or Stellar did not answer. Press Find my transfer to try again.'

    // Breaks: a transfer to the person's own spending account is not found, and they are told that another account sent it.
    it('asks for the passkey on that tap, saying why, and then finds one to the spending account', async () => {
      chosenNetwork.name = 'mainnet'
      openWallet(POINT)
      const passkey = spendingAccountLocked()
      let use = () => {}
      passkey.says = new Promise<void>((resolve) => (use = resolve))
      const wallet = evmWith([burn(hashOf('a1'), 3, 100, passkey.account)])
      answers[hashOf('a1')] = reply({ status: 'delivered', hash: DELIVERY, recipient: passkey.account, amount: '2.99', feeXlm: 0.02 })
      render(<OtherChainPage />)
      expect(elsewhere().getByText(/^Connect the EVM wallet that sent it/).textContent).toMatch(/ It asks for your passkey first, to know which spending account is yours\.$/)
      await waitFor(() => expect((button('Find my transfer') as HTMLButtonElement).disabled).toBe(false))
      fireEvent.click(button('Find my transfer'))
      await elsewhere().findByText('Veil asks for your passkey first, to know which spending account is yours.')
      expect(passkey.asked).toBe(1)
      expect(wallet.methods).toEqual([])
      use()
      await elsewhere().findByText('Brought in now')
      expect(rows()[0]).toMatch(/2\.99 USDC arrived in your spending account\./)
      expect(asked).toEqual([{ sourceDomain: 6, transactionHash: hashOf('a1'), wallet: WALLET, walletKey: POINT }])
      expect(elsewhere().queryByText(NOT_LOOKED)).toBeNull()
    })

    it('looks for those to the wallet address when the person says no, and says what it did not look at', async () => {
      chosenNetwork.name = 'mainnet'
      openWallet(POINT)
      const passkey = spendingAccountLocked()
      passkey.says = 'no'
      evmWith([burn(hashOf('a1'), 3, 100, passkey.account), burn(hashOf('a2'), 2, 200)])
      answers[hashOf('a2')] = reply({ status: 'already-delivered', recipient: WALLET, amount: '2' })
      render(<OtherChainPage />)
      await press('Find my transfer')
      await elsewhere().findByText('Here already')
      expect(rows()).toHaveLength(1)
      expect(await elsewhere().findByText(NOT_LOOKED)).not.toBeNull()
      // It is asked again the next time.
      passkey.says = 'yes'
      answers[hashOf('a1')] = reply({ status: 'already-delivered', recipient: passkey.account, amount: '3' })
      await press('Find my transfer')
      await waitFor(() => expect(elsewhere().getAllByText('Here already')).toHaveLength(2))
      expect(passkey.asked).toBe(2)
      await waitFor(() => expect((button('Find my transfer') as HTMLButtonElement).disabled).toBe(false))
      expect(elsewhere().queryByText(NOT_LOOKED)).toBeNull()
    })

    it('does not say that there is no transfer to this wallet when it looked for only some', async () => {
      const passkey = spendingAccountLocked()
      passkey.says = 'no'
      evmWith([])
      render(<OtherChainPage />)
      await press('Find my transfer')
      await elsewhere().findByRole('heading', { name: 'No transfer to your wallet address found' })
      expect(await elsewhere().findByText(NOT_LOOKED)).not.toBeNull()
      expect(screen.queryByText('No transfer to this wallet found')).toBeNull()
    })
  })

  it('says when there is none, how far back it looked and in which account', async () => {
    spendingAccountWith(null)
    evmWith([])
    render(<OtherChainPage />)
    await connect()
    expect(elsewhere().getByText(/^Veil looks through/).textContent).toMatch(/^Veil looks through 0x2fd5…1f7b13 on Base Sepolia, /)
    await press('Find my transfer')
    await elsewhere().findByRole('heading', { name: 'No transfer to this wallet found' })
    await lookedBack(`0x2fd5…1f7b13 on Base Sepolia, back to ${timeLabel(NOW - 7 * 24 * 3600_000)}.`)
    expect(asked).toEqual([])
    // Breaks: one sent through a bridge app is not there to be found, and the person is told only to try another account.
    expect(elsewhere().getByText(/^One sent through a bridge app may not show here/).textContent).toBe(
      'One sent through a bridge app may not show here. Bring it in with its transaction, below. If another of your accounts sent it, look through that one.',
    )
    expect(paste().getByRole('button', { name: 'I have the transaction instead' }).getAttribute('aria-expanded')).toBe('true')
    expect(elsewhere().getByRole('textbox')).not.toBeNull()
  })

  // Breaks: the person changes account in the EVM wallet, which goes on giving Veil the one before, and finds nothing again.
  it('looks through another account, which the person picks in the EVM wallet', async () => {
    const OTHER = '0x' + '3c'.repeat(20)
    const wallet = evmWith([])
    const { ethereum } = window as unknown as { ethereum: { request: (q: { method: string; params?: unknown }) => Promise<unknown> } }
    const real = ethereum.request
    const permissions: unknown[] = []
    let account = EVM
    ethereum.request = async (question) => {
      if (question.method === 'wallet_requestPermissions') {
        permissions.push(question.params)
        account = OTHER
        return []
      }
      if (question.method === 'eth_requestAccounts' || question.method === 'eth_accounts') return [account]
      return real(question)
    }
    render(<OtherChainPage />)
    await press('Find my transfer')
    await press('Use another account')
    await lookedBack('0x3c3c…3c3c3c on Base Sepolia')
    expect(permissions).toEqual([[{ eth_accounts: {} }]])
    expect(sent).toEqual([])
    expect(wallet.methods).not.toContain('eth_sendTransaction')
  })

  it('says how to use another account when the EVM wallet cannot ask', async () => {
    evmWith([])
    render(<OtherChainPage />)
    await press('Find my transfer')
    await press('Use another account')
    expect((await elsewhere().findByRole('alert')).textContent).toBe(
      'Your EVM wallet does not let Veil ask for another account. Connect that account to Veil in the wallet itself, then look again.',
    )
  })

  it('does not blame the EVM wallet when it could not look all the way back', async () => {
    const wallet = evmWith([])
    const { ethereum } = window as unknown as { ethereum: { request: (q: { method: string; params?: unknown }) => Promise<unknown> } }
    const real = ethereum.request
    let answered = 0
    // Answers for 50,000 blocks, once, and then no more.
    ethereum.request = async (question) => {
      if (question.method === 'eth_getLogs') {
        const [{ fromBlock, toBlock }] = question.params as [{ fromBlock: string; toBlock: string }]
        if (Number(toBlock) - Number(fromBlock) >= 50_000 || answered === 1) throw Object.assign(new Error('limit'), { code: -32005 })
        answered += 1
      }
      return real(question)
    }
    render(<OtherChainPage />)
    await press('Find my transfer')
    await waitFor(
      () =>
        expect(elsewhere().getByText(/^Veil looked through/).textContent).toMatch(
          /\. Veil could not look further back\. If you sent it before then, use the transaction below\.$/,
        ),
      { timeout: 6_000 },
    )
    expect(wallet.methods).toContain('eth_getLogs')
  }, 10_000)

  it('waits for one that Circle has not confirmed only once the others are in, and keeps it when that is stopped', async () => {
    evmWith([burn(hashOf('b1'), 5, 10), burn(hashOf('b2'), 2, 900)])
    answers[hashOf('b2')] = reply({ status: 'delivered', hash: DELIVERY, recipient: WALLET, amount: '2', feeXlm: 0.01 })
    render(<OtherChainPage />)
    await press('Find my transfer')
    await elsewhere().findByText('Circle has not seen it yet.')
    expect(rows()[0]).toMatch(/On its way$/)
    expect(rows()[1]).toMatch(/Brought in now/)
    // One thing at a time, as everywhere on this page.
    expect((button('Bringing it in…') as HTMLButtonElement).disabled).toBe(true)

    await press('Stop waiting')
    await waitFor(() => expect(rows()[0]).toMatch(/Not here yetThis page keeps it, so you can deliver it later\.$/))
    expect(notes()).toEqual(['Your transfer from Base Sepolia has not arrived yet: 0xb1b1…b1b1b1'])
    expect(unfinishedTransfers(WALLET)).toEqual([{ domain: BASE_SEPOLIA.domain, hash: hashOf('b1') }])
  })

  it('says why one is not brought in, and goes on with the next', async () => {
    chosenNetwork.name = 'mainnet'
    openWallet(POINT)
    evmWith([burn(hashOf('c1'), 1, 10), burn(hashOf('c2'), 4, 20)])
    answers[hashOf('c1')] = reply({ error: 'It failed on Stellar.', code: 'delivery-failed', retryAt: '2026-12-19T15:00:00.000Z' }, 409)
    answers[hashOf('c2')] = reply({ status: 'already-delivered', recipient: WALLET, amount: '4' })
    render(<OtherChainPage />)
    await press('Find my transfer')
    await elsewhere().findByText('Here already')
    expect(rows()[0]).toContain(
      `Not brought inIt failed on Stellar. Veil can try it again from ${timeLabel(Date.parse('2026-12-19T15:00:00.000Z'))}.`,
    )
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('asks before the wallet it is for is set up, and then brings it in', async () => {
    chosenNetwork.name = 'mainnet'
    openWallet(POINT)
    evmWith([burn(hashOf('d1'), 5, 10)])
    let there = false
    mainnet.check = () => (there ? { ok: true } : { ok: false, reason: 'Not there yet.', setup: true })
    answers[hashOf('d1')] = reply({ error: 'No wallet there.', code: 'recipient-refused', recipient: WALLET }, 422)
    mainnet.setUp = () => {
      there = true
      answers[hashOf('d1')] = reply({ status: 'delivered', hash: DELIVERY, recipient: WALLET, amount: '5', feeXlm: 0.02 })
      return reply({ status: 'ready', address: WALLET, created: true })
    }
    render(<OtherChainPage />)
    await press('Find my transfer')
    await elsewhere().findByRole('note')
    expect(actions.map(({ action }) => action)).toEqual(['check-recipient'])
    await press('Set it up & deliver')
    await elsewhere().findByText('Brought in now')
    expect(unfinishedTransfers(WALLET)).toEqual([])
  })

  it('says so when the EVM wallet cannot be read, which is not the same as finding nothing', async () => {
    evmWith([burn(hashOf('e1'), 5, 10)], { refuses: true })
    render(<OtherChainPage />)
    await press('Find my transfer')
    // It rests between two refusals.
    expect((await elsewhere().findByRole('alert', undefined, { timeout: 4_000 })).textContent).toBe(
      'Your EVM wallet would not let Veil look through its transfers on Base Sepolia. Use the transaction below instead.',
    )
    expect(screen.queryByText('No transfer to this wallet found')).toBeNull()
  })

  it('can be stopped while it looks', async () => {
    let answer = () => {}
    evmWith([burn(hashOf('e1'), 5, 10)], { hold: new Promise<void>((resolve) => (answer = resolve)) })
    answers[hashOf('e1')] = reply({ status: 'already-delivered', recipient: WALLET, amount: '5' })
    render(<OtherChainPage />)
    await press('Find my transfer')
    await press('Stop looking')
    expect(button('Stopping…')).not.toBeNull()
    answer()
    await elsewhere().findByText('Here already')
  })

  // Breaks: the person stops the look, and the page goes on to wait for half an hour.
  it('does not wait for what is on its way after the look was stopped', async () => {
    let answer = () => {}
    evmWith([burn(hashOf('e1'), 5, 10)], { hold: new Promise<void>((resolve) => (answer = resolve)) })
    render(<OtherChainPage />)
    await press('Find my transfer')
    await press('Stop looking')
    answer()
    await waitFor(() => expect(rows()[0]).toMatch(/Not here yetThis page keeps it, so you can deliver it later\.$/))
    expect(screen.queryByRole('button', { name: 'Stop waiting' })).toBeNull()
    expect(asked).toHaveLength(1)
  })

  // Breaks: a slow transfer holds up one that Circle confirmed a moment after it was first asked about.
  it('brings in one that is ready while an older one is still on its way', async () => {
    chosenNetwork.name = 'mainnet'
    openWallet(POINT)
    evmWith([burn(hashOf('b1'), 5, 10), burn(hashOf('b2'), 2, 900)])
    render(<OtherChainPage />)
    await press('Find my transfer')
    await elsewhere().findByRole('button', { name: 'Stop waiting' })
    answers[hashOf('b1')] = reply({ status: 'delivered', hash: DELIVERY, recipient: WALLET, amount: '5', feeXlm: 0.01 })
    await waitFor(() => expect(rows()[0]).toMatch(/Brought in now/), { timeout: 12_000 })
    expect(rows()[1]).toMatch(/On its way$/)
    await press('Stop waiting')
    await waitFor(() => expect(rows()[1]).toMatch(/Not here yet/))
    expect(unfinishedTransfers(WALLET)).toEqual([{ domain: BASE_MAINNET.domain, hash: hashOf('b2') }])
  }, 20_000)

  // Breaks: USDC that arrived days ago is said not to have, because Veil had no answer about it.
  it('says it was not checked when Veil gives no answer, and keeps nothing', async () => {
    chosenNetwork.name = 'mainnet'
    openWallet(POINT)
    evmWith([burn(hashOf('b1'), 5, 900)])
    delivering = () => reply({ error: "Circle's attestation service could not be reached. Try again." }, 502)
    render(<OtherChainPage />)
    await press('Find my transfer')
    await waitFor(() => expect(rows()[0]).toMatch(/Not checkedVeil could not get an answer\. Look again in a moment\.$/), { timeout: 6_000 })
    expect(notes()).toEqual([])
    expect(unfinishedTransfers(WALLET)).toEqual([])
    expect(screen.queryByRole('button', { name: 'Stop waiting' })).toBeNull()
  }, 10_000)

  describe('when the person leaves the page', () => {
    const nap = (ms: number) => act(async () => void (await new Promise((resolve) => setTimeout(resolve, ms))))

    // Breaks: Veil's server is asked for half an hour more by a page nobody can stop, and then turns the person away.
    it('stops waiting', async () => {
      evmWith([burn(hashOf('b1'), 5, 10)])
      const { unmount } = render(<OtherChainPage />)
      await press('Find my transfer')
      await elsewhere().findByRole('button', { name: 'Stop waiting' })
      unmount()
      const before = asked.length
      await nap(5_000)
      expect(asked).toHaveLength(before)
      expect(unfinishedTransfers(WALLET)).toHaveLength(1)
    }, 15_000)

    it('stops looking, and asks Veil and the EVM wallet nothing more', async () => {
      let answer = () => {}
      const wallet = evmWith([burn(hashOf('c1'), 5, 10)], { hold: new Promise<void>((resolve) => (answer = resolve)) })
      const { unmount } = render(<OtherChainPage />)
      await press('Find my transfer')
      await elsewhere().findByRole('button', { name: 'Stop looking' })
      unmount()
      const before = wallet.methods.length
      answer()
      await nap(600)
      expect(asked).toEqual([])
      expect(wallet.methods).toHaveLength(before)
    })

    it('stops waiting for one that was being delivered from the list', async () => {
      keepUnfinished(WALLET, FROM_BASE)
      const { unmount } = render(<OtherChainPage />)
      await press('Deliver it now')
      await screen.findByRole('button', { name: 'Stop waiting' })
      unmount()
      const before = asked.length
      await nap(5_600)
      expect(asked).toHaveLength(before)
    }, 15_000)
  })

  // Breaks: the sixth is left out, and the person is told only that the whole week was looked through.
  it('says it shows the newest when there are more, and how to bring an older one in', async () => {
    const hashes = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'].map(hashOf)
    evmWith(hashes.map((hash, i) => burn(hash, i + 1, 100 * (i + 1))))
    for (const hash of hashes) answers[hash] = reply({ status: 'already-delivered', recipient: WALLET, amount: '1' })
    render(<OtherChainPage />)
    await press('Find my transfer')
    await lookedBack('These are the 5 newest. An older one can be brought in with its transaction, below.')
    expect(rows()).toHaveLength(5)
  })

  // Breaks: the line says 20 USDC and 5 arrived, and nothing of the other transfer.
  it('says so when one transaction holds two transfers, and only one was brought in', async () => {
    evmWith([{ ...burn(hashOf('b1'), 5, 10), logIndex: '0x1' }, { ...burn(hashOf('b1'), 20, 10), logIndex: '0x9' }])
    answers[hashOf('b1')] = reply({ status: 'delivered', hash: DELIVERY, recipient: WALLET, amount: '5', feeXlm: 0.01 })
    render(<OtherChainPage />)
    await press('Find my transfer')
    await elsewhere().findByText('Brought in now')
    expect(rows()[0]).toMatch(/^25 USDC/)
    expect(rows()[0]).toContain('5 USDC arrived in your wallet address.')
    expect(rows()[0]).toMatch(/This transaction holds 2 transfers\. Veil brings in one of them\.$/)
  })

  it('folds the way to paste one away, and opens it where there is no EVM wallet to look in', async () => {
    evmWith([])
    const { unmount } = render(<OtherChainPage />)
    const fold = () => elsewhere().getByRole('button', { name: 'I have the transaction instead' })
    expect(fold().getAttribute('aria-expanded')).toBe('false')
    expect(elsewhere().queryByRole('textbox')).toBeNull()
    fireEvent.click(fold())
    expect(elsewhere().getByRole('textbox')).not.toBeNull()
    expect(elsewhere().getAllByRole('listitem')).toHaveLength(3)
    unmount()

    delete (window as { ethereum?: unknown }).ethereum
    render(<OtherChainPage />)
    expect(fold().getAttribute('aria-expanded')).toBe('true')
    expect(screen.queryByRole('button', { name: 'Find my transfer' })).toBeNull()
  })

  it('asks which chain only while there are several to choose from', async () => {
    evmWith([])
    const { unmount } = render(<OtherChainPage />)
    expect(elsewhere().getByRole('button', { name: /^It left from Base Sepolia/ })).not.toBeNull()
    unmount()
    chosenNetwork.name = 'mainnet'
    openWallet(POINT)
    render(<OtherChainPage />)
    await waitFor(() => expect((button('Find my transfer') as HTMLButtonElement).disabled).toBe(false))
    expect(elsewhere().queryByRole('button', { name: /^It left from/ })).toBeNull()
  })
})
