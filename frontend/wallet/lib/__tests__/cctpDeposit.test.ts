/**
 * @jest-environment node
 */

import { BASE_SEPOLIA, SELECTORS, SOURCE_CHAINS, parseForwardRecipient, hexToBytes } from '../cctp'
import {
  askDelivery,
  depositRecipient,
  evmErrorMessage,
  fetchDeliveryInfo,
  sendDeposit,
  switchToChain,
  waitForDelivery,
  type Eip1193,
} from '../cctpDeposit'
import { forgetAllUnfinished, unfinishedTransfers } from '../unfinishedTransfers'

const FROM = '0x2fd58815305aae7a561bcf01f9262972531f7b13'
const WALLET = 'CDS2E2O33WQ7I4OYOHEF3ZQQHQOW4YORDKPSY6JXVG3F75XMZ6QRQ4I5'
const noSleep = async () => undefined
const ASKED = { domain: 6, hash: '0xab' }

/** An EVM wallet holding `allowance` for Circle's token messenger, whose transactions end with `status`. */
function fakeWallet(allowance: bigint, status = '0x1') {
  const sent: { to: string; data: string }[] = []
  let receipts = 0
  const provider: Eip1193 = {
    request: jest.fn(async ({ method, params }: { method: string; params?: unknown }) => {
      const [first] = (params as Record<string, string>[] | undefined) ?? []
      if (method === 'eth_call') return '0x' + allowance.toString(16).padStart(64, '0')
      if (method === 'eth_sendTransaction') {
        sent.push({ to: first.to, data: first.data })
        return '0x' + String(sent.length).repeat(64)
      }
      if (method === 'eth_getTransactionReceipt') {
        receipts += 1
        return receipts % 2 === 1 ? null : { status }
      }
      throw new Error(`unexpected ${method}`)
    }),
  }
  return { provider, sent }
}

describe('sendDeposit', () => {
  it('approves Circle first when it may not take enough, then burns, Fast', async () => {
    const { provider, sent } = fakeWallet(0n)
    const steps: string[] = []
    const hash = await sendDeposit({
      provider, chain: BASE_SEPOLIA, from: FROM, wallet: WALLET, recipient: WALLET, amount: 2_000_000n, feeBps: 1.3,
      onStep: (step) => steps.push(step), sleep: noSleep,
    })
    expect(steps).toEqual(['approving', 'burning'])
    expect(sent.map((s) => s.to)).toEqual([BASE_SEPOLIA.usdc, BASE_SEPOLIA.tokenMessenger])
    expect(sent[0].data.startsWith(SELECTORS.approve)).toBe(true)
    const words = sent[1].data.slice(10).match(/.{64}/g) ?? []
    expect(BigInt('0x' + words[5])).toBe(261n) // 2 USDC at 1.3 bps is 260 units, plus one
    expect(BigInt('0x' + words[6])).toBe(1000n)
    expect(parseForwardRecipient(hexToBytes(words.slice(9).join('').slice(0, 176)))).toBe(WALLET)
    expect(hash).toBe('0x' + '2'.repeat(64))
  })

  it('skips the approval when Circle may already take enough, and burns Standard without a fee', async () => {
    const { provider, sent } = fakeWallet(5_000_000n)
    await sendDeposit({ provider, chain: BASE_SEPOLIA, from: FROM, wallet: WALLET, recipient: WALLET, amount: 2_000_000n, feeBps: null, onStep: () => undefined, sleep: noSleep })
    expect(sent).toHaveLength(1)
    const words = sent[0].data.slice(10).match(/.{64}/g) ?? []
    expect(BigInt('0x' + words[5])).toBe(0n)
    expect(BigInt('0x' + words[6])).toBe(2000n)
  })

  it('stops when a transaction fails on the source chain', async () => {
    const { provider } = fakeWallet(5_000_000n, '0x0')
    await expect(
      sendDeposit({ provider, chain: BASE_SEPOLIA, from: FROM, wallet: WALLET, recipient: WALLET, amount: 1n, feeBps: null, onStep: () => undefined, sleep: noSleep }),
    ).rejects.toThrow('The transaction failed on Base Sepolia.')
  })
})

/** An EVM wallet on Ethereum Sepolia that knows `known`, and either moves to a chain it adds or stays put. */
function chainWallet(known: number[], { movesOnAdd = false, obeys = true } = {}) {
  const added: { chainName: string; nativeCurrency: { symbol: string } }[] = []
  const knows = new Set(known)
  let on = 11155111
  const provider: Eip1193 = {
    request: async ({ method, params }) => {
      const [first] = (params as { chainId: string }[] | undefined) ?? []
      if (method === 'eth_chainId') return '0x' + on.toString(16)
      const to = Number(first.chainId)
      if (method === 'wallet_addEthereumChain') {
        added.push(first as never)
        knows.add(to)
        if (movesOnAdd) on = to
        return null
      }
      if (method !== 'wallet_switchEthereumChain') throw new Error(`unexpected ${method}`)
      if (!knows.has(to)) throw Object.assign(new Error('unknown chain'), { code: 4902 })
      if (obeys) on = to
      return null
    },
  }
  return { provider, added, where: () => on }
}

describe('the EVM wallet', () => {
  const polygon = SOURCE_CHAINS.find((c) => c.name === 'Polygon Amoy')!

  it('moves to a source chain it knows, without adding it', async () => {
    const wallet = chainWallet([BASE_SEPOLIA.chainId])
    await switchToChain(wallet.provider, BASE_SEPOLIA)
    expect(wallet.where()).toBe(BASE_SEPOLIA.chainId)
    expect(wallet.added).toEqual([])
  })

  // Breaks: the burn is asked for on whatever chain the wallet was left on.
  it.each([
    ['moves there by itself', true],
    ['stays where it was', false],
  ])('adds a chain it does not know, with its own gas coin, when adding one %s', async (_case, movesOnAdd) => {
    const wallet = chainWallet([], { movesOnAdd })
    await switchToChain(wallet.provider, polygon)
    expect(wallet.where()).toBe(polygon.chainId)
    expect(wallet.added).toEqual([expect.objectContaining({ chainName: 'Polygon Amoy', nativeCurrency: { name: 'POL', symbol: 'POL', decimals: 18 } })])
  })

  it('stops when the wallet says yes and stays on another chain', async () => {
    const wallet = chainWallet([BASE_SEPOLIA.chainId], { obeys: false })
    await expect(switchToChain(wallet.provider, BASE_SEPOLIA)).rejects.toThrow(
      'Your EVM wallet is on another chain. Switch it to Base Sepolia and try again.',
    )
  })

  it('explains a declined request plainly', () => {
    expect(evmErrorMessage({ code: 4001, message: 'User rejected the request.' })).toBe('You declined it in your EVM wallet.')
  })
})

describe('asking Veil to deliver', () => {
  const answer = (status: number, body: unknown) => jest.fn(async () => new Response(JSON.stringify(body), { status }))

  it('reads waiting, delivered and refused', async () => {
    await expect(askDelivery(6, '0xab', answer(202, { status: 'waiting', detail: 'Circle has not attested it yet.' }))).resolves.toEqual({
      status: 'waiting',
      detail: 'Circle has not attested it yet.',
    })
    const delivered = { status: 'delivered', hash: 'abc', recipient: WALLET, amount: '2', feeXlm: 0.05 }
    await expect(askDelivery(6, '0xab', answer(200, delivered))).resolves.toEqual(delivered)
    await expect(askDelivery(6, '0xab', answer(422, { error: 'This transfer is not going to Stellar.' }))).rejects.toThrow(
      'This transfer is not going to Stellar.',
    )
  })

  it('asks again until it is delivered', async () => {
    const replies = [
      { status: 202, body: { status: 'waiting', detail: 'one' } },
      { status: 202, body: { status: 'waiting', detail: 'two' } },
      { status: 200, body: { status: 'already-delivered', recipient: WALLET, amount: '2' } },
    ]
    const fetchImpl = jest.fn(async () => {
      const next = replies.shift()!
      return new Response(JSON.stringify(next.body), { status: next.status })
    })
    const seen: string[] = []
    const done = await waitForDelivery(WALLET, ASKED, (d) => seen.push(d), { fetchImpl, sleep: noSleep })
    expect(seen).toEqual(['one', 'two'])
    expect(done?.status).toBe('already-delivered')
  })

  const stillWaiting = () =>
    jest.fn(async () => new Response(JSON.stringify({ status: 'waiting', detail: 'still' }), { status: 202 }))

  it('stops asking after its time is up, which is not an error', async () => {
    let clock = 0
    const fetchImpl = stillWaiting()
    await expect(
      waitForDelivery(WALLET, ASKED, () => undefined, { fetchImpl, sleep: async () => { clock += 10_000 }, now: () => clock, timeoutMs: 25_000 }),
    ).resolves.toBeNull()
    expect(fetchImpl).toHaveBeenCalledTimes(4)
  })

  it('stops between two questions as soon as it is told to', async () => {
    const stop = new AbortController()
    const fetchImpl = stillWaiting()
    // The real pause of five seconds: the test would time out if it were sat through.
    const wait = waitForDelivery(WALLET, ASKED, () => setTimeout(() => stop.abort(), 10), { fetchImpl, signal: stop.signal })
    await expect(wait).resolves.toBeNull()
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  }, 2000)

  it('still says so when the question it was stopped in delivered it', async () => {
    const stop = new AbortController()
    const fetchImpl = jest.fn(async () => {
      stop.abort()
      return new Response(JSON.stringify({ status: 'already-delivered', recipient: WALLET, amount: '2' }), { status: 200 })
    })
    const done = await waitForDelivery(WALLET, ASKED, () => undefined, { fetchImpl, signal: stop.signal })
    expect(done?.status).toBe('already-delivered')
  })
})

describe('where a deposit lands', () => {
  const SPENDING = 'GCMEXYK6J6PKCMTOPZ4E3T3W45CRVMZ3BTZXIJYH5D4HM5ADIONBPQNB'
  const ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'
  const horizon = (status: number, balances: unknown[] = []) =>
    jest.fn(async () => new Response(JSON.stringify({ balances }), { status }))
  const choose = (spending: string | null, fetchImpl: ReturnType<typeof horizon>) =>
    depositRecipient({ spending, wallet: WALLET, horizonUrl: 'https://horizon-testnet.stellar.org/', usdcIssuer: ISSUER, fetchImpl })

  it('is the spending account when it already trusts this USDC', async () => {
    const fetchImpl = horizon(200, [{ asset_type: 'native' }, { asset_code: 'USDC', asset_issuer: ISSUER }])
    await expect(choose(SPENDING, fetchImpl)).resolves.toEqual({ address: SPENDING, kind: 'spending' })
    expect(fetchImpl).toHaveBeenCalledWith(`https://horizon-testnet.stellar.org/accounts/${SPENDING}`)
  })

  // Breaks: the forwarder's payment to an account without the trustline fails, and the deposit waits undelivered.
  it.each([
    ['trusts another USDC', 200, [{ asset_code: 'USDC', asset_issuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN' }]],
    ['does not exist yet', 404, []],
  ])('is the wallet contract when the spending account %s', async (_case, status, balances) => {
    await expect(choose(SPENDING, horizon(status as number, balances as unknown[]))).resolves.toEqual({ address: WALLET, kind: 'wallet' })
  })

  it('is the wallet contract when there is no spending account', async () => {
    const fetchImpl = horizon(200)
    await expect(choose(null, fetchImpl)).resolves.toEqual({ address: WALLET, kind: 'wallet' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

describe("this server's delivery", () => {
  it('reads the fee payer and the Fast fee', async () => {
    const info = { relayer: 'GBUJ', network: 'testnet', sources: [{ name: 'Base Sepolia', domain: 6, fastFeeBps: 1.3 }] }
    await expect(fetchDeliveryInfo(jest.fn(async () => new Response(JSON.stringify(info))))).resolves.toEqual(info)
  })

  it('is off when the server says so', async () => {
    await expect(fetchDeliveryInfo(jest.fn(async () => new Response('{}', { status: 503 })))).resolves.toBeNull()
  })
})

describe('a transfer that has not arrived yet', () => {
  const stored: Record<string, string> = {}
  beforeAll(() => {
    // Enough of localStorage for this: its keys are its own properties, as in a browser.
    const methods = {
      getItem: (key: string) => stored[key] ?? null,
      setItem: (key: string, value: string) => void (stored[key] = value),
      removeItem: (key: string) => void delete stored[key],
    }
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: Object.setPrototypeOf(stored, methods) as Storage,
    })
  })
  beforeEach(() => {
    for (const key of Object.keys(stored)) delete stored[key]
  })
  afterAll(() => {
    delete (globalThis as { localStorage?: unknown }).localStorage
  })

  const OTHER_WALLET = WALLET.replace('CDS2', 'CDS3')
  const LINEA = SOURCE_CHAINS.find((c) => c.name === 'Linea Sepolia')!
  const burnHash = (pair: string) => '0x' + pair.repeat(32)
  const FIRST = { domain: LINEA.domain, hash: burnHash('aa') }
  const SECOND = { domain: BASE_SEPOLIA.domain, hash: burnHash('bb') }

  /** An EVM wallet whose burn is `hash`, and whose chain answers `receipt`. */
  const burnWith = (hash: string, receipt: () => unknown = () => ({ status: '0x1' })): Eip1193 => ({
    request: async ({ method }) => {
      if (method === 'eth_call') return '0x' + (10n ** 12n).toString(16).padStart(64, '0')
      if (method === 'eth_sendTransaction') return hash
      return receipt()
    },
  })
  const send = (provider: Eip1193, chain = BASE_SEPOLIA) =>
    sendDeposit({
      provider, chain, from: FROM, wallet: WALLET, recipient: WALLET, amount: 1_000_000n, feeBps: null,
      onStep: () => undefined, sleep: noSleep,
    })
  const answer = (status: string) => (async () =>
    new Response(JSON.stringify({ status, recipient: WALLET, amount: '1' }), { status: 200 })) as typeof fetch
  const deliver = (transfer: { domain: number; hash: string }) =>
    waitForDelivery(WALLET, transfer, () => undefined, { fetchImpl: answer('already-delivered') })

  it('is kept once it leaves, whatever is sent after it, until it is delivered itself', async () => {
    await send(burnWith(FIRST.hash), LINEA)
    await send(burnWith(SECOND.hash))
    expect(unfinishedTransfers(WALLET)).toEqual([SECOND, FIRST])
    await deliver(SECOND)
    expect(unfinishedTransfers(WALLET)).toEqual([FIRST])
    await deliver(FIRST)
    expect(unfinishedTransfers(WALLET)).toEqual([])
    expect(Object.keys(stored)).toEqual([])
  })

  it('is kept when its chain cannot be read, because it may still have left', async () => {
    const failing = burnWith(SECOND.hash, () => { throw new Error('offline') })
    await expect(send(failing)).rejects.toThrow('offline')
    expect(unfinishedTransfers(WALLET)).toEqual([SECOND])
  })

  it('is forgotten when it failed there, because nothing left, and the others are kept', async () => {
    await send(burnWith(FIRST.hash), LINEA)
    await expect(send(burnWith(SECOND.hash, () => ({ status: '0x0' })))).rejects.toThrow('failed on Base Sepolia')
    expect(unfinishedTransfers(WALLET)).toEqual([FIRST])
  })

  it('belongs to the wallet that sent it, and goes with it', async () => {
    await send(burnWith(FIRST.hash), LINEA)
    expect(unfinishedTransfers(OTHER_WALLET)).toEqual([])
    stored.unrelated = 'kept'
    forgetAllUnfinished()
    expect(Object.keys(stored)).toEqual(['unrelated'])
  })

  it('is ignored when what was stored is not one', async () => {
    await send(burnWith(FIRST.hash), LINEA)
    const [key] = Object.keys(stored)
    for (const bad of ['{', '{}', 'null', '[null]', '[{"domain":6}]', '[{"domain":6,"hash":"0x12"}]', '[{"domain":"6","hash":"' + FIRST.hash + '"}]']) {
      stored[key] = bad
      expect(unfinishedTransfers(WALLET)).toEqual([])
    }
  })
})
