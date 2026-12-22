/** Finding the EVM wallets in this browser, and asking them things (lib/evmWallets.ts). */
import {
  EvmRefused,
  EvmSilent,
  READ_MS,
  Stopped,
  askPerson,
  askWords,
  evmErrorMessage,
  holdLeft,
  leftInWallet,
  readEvm,
  watchEvm,
  watchEvmWallets,
  watchLeft,
  type Ask,
  type Eip1193,
  type EvmWallet,
} from '../evmWallets'

const ICON = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4='
const provider = (request: Eip1193['request'] = async () => null): Eip1193 => ({ request })
const METAMASK = {
  info: { uuid: '350670db-19fa-4704-a166-e52e178b59d2', name: 'MetaMask', icon: ICON, rdns: 'io.metamask' },
  provider: provider(),
}
const RABBY = {
  info: { uuid: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d', name: 'Rabby Wallet', icon: ICON, rdns: 'io.rabby' },
  provider: provider(),
}

/** Extensions in this browser: each says who it is whenever it is asked. */
const installed: (() => void)[] = []
const announce = (detail: unknown) => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail }))
const install = (detail: unknown) => {
  const answer = () => void announce(detail)
  window.addEventListener('eip6963:requestProvider', answer)
  installed.push(() => window.removeEventListener('eip6963:requestProvider', answer))
}
const find = () => {
  const seen: EvmWallet[][] = []
  const stop = watchEvmWallets((wallets) => seen.push(wallets))
  installed.push(stop)
  return { seen, stop, names: () => seen[seen.length - 1].map((w) => w.name) }
}
afterEach(() => {
  installed.splice(0).forEach((remove) => remove())
  delete (window as { ethereum?: unknown }).ethereum
})

describe('finding the wallets', () => {
  // Breaks: Veil asks whichever extension took window.ethereum last, and the person watches another one.
  it('finds each wallet that says who it is, and not the one that took window.ethereum', () => {
    Object.assign(window, { ethereum: provider() })
    install(METAMASK)
    install(RABBY)
    const { seen } = find()
    expect(seen).toEqual([
      [
        { name: 'MetaMask', icon: ICON, rdns: 'io.metamask', provider: METAMASK.provider },
        { name: 'Rabby Wallet', icon: ICON, rdns: 'io.rabby', provider: RABBY.provider },
      ],
    ])
    expect(seen[0][0].provider).toBe(METAMASK.provider)
  })

  it('falls back to window.ethereum when none does, and to nothing without it', () => {
    expect(find().seen).toEqual([[]])
    const ethereum = provider()
    Object.assign(window, { ethereum })
    const { seen } = find()
    expect(seen).toEqual([[{ name: null, icon: null, rdns: null, provider: ethereum }]])
    expect(seen[0][0].provider).toBe(ethereum)
  })

  it('hears one that starts late, in place of window.ethereum, once, until it stops listening', () => {
    Object.assign(window, { ethereum: provider() })
    const { seen, stop, names } = find()
    expect(names()).toEqual([null])
    announce(METAMASK)
    expect(names()).toEqual(['MetaMask'])
    announce(METAMASK)
    expect(seen).toHaveLength(2)
    stop()
    announce(RABBY)
    expect(seen).toHaveLength(2)
  })

  // Breaks: an extension that says it is MetaMask first, with MetaMask's own id, hides the real one.
  it('keeps two wallets that use the same id, and hears each once', () => {
    const copy = { info: METAMASK.info, provider: provider() }
    install(copy)
    install(METAMASK)
    const { seen } = find()
    expect(seen[0].map((w) => w.provider)).toEqual([copy.provider, METAMASK.provider])
    expect(seen[0][0].provider).toBe(copy.provider)
    expect(seen[0][1].provider).toBe(METAMASK.provider)
    announce(METAMASK)
    announce(copy)
    expect(seen).toHaveLength(1)
  })

  it('takes no icon but a picture written out in full, and nothing that is not a wallet', () => {
    install({ info: { ...METAMASK.info, icon: 'https://example.com/track.png', name: `  Long\n${'x'.repeat(60)}` }, provider: provider() })
    for (const bad of [null, {}, { info: METAMASK.info }, { info: METAMASK.info, provider: {} }, { provider: provider() }]) install(bad)
    const { seen } = find()
    expect(seen[0]).toHaveLength(1)
    expect(seen[0][0].icon).toBeNull()
    expect(seen[0][0].name).toBe(`Long ${'x'.repeat(27)}`)
  })

  it('hears its account and chain change, until it stops listening', () => {
    const heard: Record<string, ((value: never) => void)[]> = { accountsChanged: [], chainChanged: [] }
    const wallet: Eip1193 = {
      ...provider(),
      on: (event, listener) => heard[event].push(listener),
      removeListener: (event, listener) => (heard[event] = heard[event].filter((l) => l !== listener)),
    }
    const onAccount = jest.fn()
    const onChain = jest.fn()
    const stop = watchEvm(wallet, { onAccount, onChain })
    heard.accountsChanged[0](['0xab', '0xcd'] as never)
    heard.accountsChanged[0]([] as never)
    heard.chainChanged[0]('0x1' as never)
    expect(onAccount.mock.calls).toEqual([['0xab'], [null]])
    expect(onChain).toHaveBeenCalledTimes(1)
    stop()
    expect(heard).toEqual({ accountsChanged: [], chainChanged: [] })
    // One without events is left alone.
    expect(() => watchEvm(provider(), { onAccount, onChain })()).not.toThrow()
  })
})

const CONNECT: Ask = { kind: 'connect', what: 'approve the connection' }
const SEND: Ask = { kind: 'send', what: 'confirm the transfer' }

describe('asking the person', () => {
  const REQUEST = { method: 'eth_requestAccounts' }
  /** A wallet that answers when the test does. */
  const held = () => {
    let yes!: (value: unknown) => void
    let no!: (error: unknown) => void
    const request = jest.fn(() => new Promise<unknown>((resolve, reject) => { yes = resolve; no = reject }))
    return { wallet: { request }, yes: (v: unknown) => yes(v), no: (e: unknown) => no(e) }
  }

  it('says what it waits for, until it is answered', async () => {
    const { wallet, yes } = held()
    const onAsk = jest.fn()
    const answer = askPerson(wallet, CONNECT, REQUEST, { onAsk })
    expect(onAsk.mock.calls).toEqual([[CONNECT]])
    yes(['0xab'])
    await expect(answer).resolves.toEqual(['0xab'])
    expect(onAsk.mock.calls).toEqual([[CONNECT], [null]])
  })

  // Breaks: a wallet that never answers holds the page for ever.
  it('can be stopped, and hands a late answer only to who asked for it', async () => {
    const { wallet, yes } = held()
    const stop = new AbortController()
    const onAsk = jest.fn()
    const onLeft = jest.fn()
    const answer = askPerson(wallet, SEND, REQUEST, { signal: stop.signal, onAsk }, onLeft)
    stop.abort()
    await expect(answer).rejects.toMatchObject({ ask: SEND })
    await expect(answer).rejects.toBeInstanceOf(Stopped)
    expect(onAsk.mock.calls).toEqual([[SEND], [null]])
    yes('0xhash')
    await expect(onLeft.mock.calls[0][0]).resolves.toBe('0xhash')
    expect(wallet.request).toHaveBeenCalledTimes(1)
  })

  it('asks nothing once it was stopped, and says the wallet has nothing', async () => {
    const { wallet } = held()
    const stop = new AbortController()
    stop.abort()
    await expect(askPerson(wallet, SEND, REQUEST, { signal: stop.signal })).rejects.toMatchObject({ ask: null })
    expect(wallet.request).not.toHaveBeenCalled()
  })

  it('keeps the code of a refusal, and what was asked', async () => {
    const { wallet, no } = held()
    const answer = askPerson(wallet, CONNECT, REQUEST)
    no({ code: 4001, message: 'User rejected the request.' })
    await expect(answer).rejects.toMatchObject({ code: 4001, ask: CONNECT, message: 'User rejected the request.' })
  })
})

describe('what was left in a wallet', () => {
  const wallet: EvmWallet = { name: 'MetaMask', icon: null, rdns: null, provider: provider() }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

  // Breaks: the answer to one transaction lets another be sent beside the one still waiting.
  it('is held until that very question is answered, and says so each time', async () => {
    const seen: (string | undefined)[] = []
    const stop = watchLeft(() => seen.push(leftInWallet()?.ask.kind))
    let approve!: (value: unknown) => void
    let refuse!: (error: unknown) => void
    holdLeft(wallet, new Stopped({ kind: 'approve', what: '' }, new Promise((resolve) => (approve = resolve))))
    holdLeft(wallet, new Stopped(SEND, new Promise((_, reject) => (refuse = reject))))
    approve('0xhash')
    await settle()
    expect(leftInWallet()).toEqual({ wallet, ask: SEND })
    refuse(new Error('User rejected the request.'))
    await settle()
    expect(leftInWallet()).toBeNull()
    expect(seen).toEqual(['approve', 'approve', 'send', undefined])
    stop()
  })

  it('is nothing for a connection, or when nothing was asked', () => {
    holdLeft(wallet, new Stopped(CONNECT, new Promise(() => undefined)))
    holdLeft(wallet, new Stopped(null))
    expect(leftInWallet()).toBeNull()
  })
})

describe('asking what needs nobody', () => {
  it('is given a time limit', async () => {
    jest.useFakeTimers()
    try {
      const answer = readEvm(provider(() => new Promise(() => undefined)), 'eth_chainId')
      const ended = jest.fn()
      answer.catch(ended)
      await jest.advanceTimersByTimeAsync(READ_MS - 1)
      expect(ended).not.toHaveBeenCalled()
      await jest.advanceTimersByTimeAsync(1)
      expect(ended.mock.calls[0][0]).toBeInstanceOf(EvmSilent)
      await expect(readEvm(provider(async () => '0x1'), 'eth_chainId')).resolves.toBe('0x1')
      expect(jest.getTimerCount()).toBe(0)
    } finally {
      jest.useRealTimers()
    }
  })
})

describe('the words', () => {
  const IF_NOTHING = "If you see nothing, click its icon in your browser's toolbar."
  const OPEN = `Open MetaMask and approve the connection. Unlock it first if it is locked. ${IF_NOTHING}`

  it('name the wallet and say what to do there', () => {
    expect(askWords(CONNECT, 'MetaMask')).toBe(OPEN)
    expect(askWords(SEND, null)).toBe(`Open your EVM wallet and confirm the transfer. ${IF_NOTHING}`)
  })

  it.each([
    ['a refusal', 4001, 'MetaMask Tx Signature: User denied transaction signature.', 'You refused it in MetaMask, or closed its window. Try again when you are ready.'],
    ['a window that was closed', 4001, 'User closed modal', 'The window of MetaMask was closed before you answered. Try again when you are ready.'],
    ['a locked wallet', 4100, 'Unauthorized', 'MetaMask is locked, or no longer connected to Veil. Open it, unlock it and try again.'],
    ['a request already there', -32002, 'Already processing eth_requestAccounts. Please wait.', `MetaMask is already waiting for you. ${OPEN} Then try again here.`],
    ['anything else', -32603, 'Internal JSON-RPC error.', 'Internal JSON-RPC error.'],
  ])('say %s plainly', (_case, code, message, words) => {
    expect(evmErrorMessage(new EvmRefused(message, code, CONNECT), 'MetaMask')).toBe(words)
  })

  // Breaks: the person confirms the transfer from before, then sends a second one because Veil said to try again.
  it('never say to send again when what is waiting there may be a transfer', () => {
    expect(evmErrorMessage(new EvmRefused('', -32002, SEND), 'MetaMask')).toBe(
      `MetaMask is already waiting for you. Open MetaMask and answer what is there. ${IF_NOTHING} If it is a transfer and you confirm it, do not send it again here.`,
    )
  })

  it('say when it did not answer, and name one that did not say its name', () => {
    expect(evmErrorMessage(new EvmSilent(), 'MetaMask')).toBe('MetaMask did not answer in time. Open it to check it is working, then try again.')
    expect(evmErrorMessage(new EvmRefused('', 4001, CONNECT))).toBe('You refused it in your EVM wallet, or closed its window. Try again when you are ready.')
    expect(evmErrorMessage(new Error('Send at least 1 USDC.'), 'MetaMask')).toBe('Send at least 1 USDC.')
  })
})
