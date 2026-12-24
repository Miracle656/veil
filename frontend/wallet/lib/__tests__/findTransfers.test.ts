/**
 * @jest-environment node
 */

import { Keypair } from '@stellar/stellar-sdk'

import {
  BASE_MAINNET,
  BASE_SEPOLIA,
  CCTP_STELLAR,
  STELLAR_DOMAIN,
  bytesToHex,
  contractBytes32,
  forwarderHookData,
  hexToBytes,
  type CctpNetwork,
  type SourceChain,
} from '../cctp'
import { evmErrorMessage, type Eip1193 } from '../evmWallets'
import { BURN_EVENT, LOOK_BACK_DAYS, MAX_QUESTIONS, MOST_FOUND, findTransfers, readBurn, type BurnLog } from '../findTransfers'

const ACCOUNT = '0x1111111111111111111111111111111111111111'
const OTHER_ACCOUNT = '0x2fd58815305aae7a561bcf01f9262972531f7b13'
const WALLET = 'CDS2E2O33WQ7I4OYOHEF3ZQQHQOW4YORDKPSY6JXVG3F75XMZ6QRQ4I5'
const SPENDING = Keypair.random().publicKey()

/** Base's pace, and a round block to be the newest one. */
const SECONDS = 2
const HEAD = 70_000_000
const HEAD_AT = Date.UTC(2026, 11, 22, 6, 0, 0)
const DAY = (24 * 3600) / SECONDS
const SPAN = LOOK_BACK_DAYS * DAY
const timeOf = (block: number) => HEAD_AT - (HEAD - block) * SECONDS * 1000
const hex = (n: number | bigint) => `0x${n.toString(16)}`
const word = (value: string | number | bigint) =>
  (typeof value === 'string' ? value.replace(/^0x/, '').toLowerCase() : value.toString(16)).padStart(64, '0')

type Burn = {
  block?: number
  index?: number
  hash?: string
  amount?: bigint
  recipient?: string
  domain?: number
  depositor?: string
  mintRecipient?: string
  caller?: string
  messenger?: string
  token?: string
  hook?: Uint8Array
  chain?: SourceChain
  network?: CctpNetwork
}
const hashOf = (n: number) => `0x${n.toString(16).padStart(64, '0')}`

/** A burn as TokenMessengerV2 logs it. To this wallet through the forwarder, unless said. */
function burnLog(burn: Burn = {}): BurnLog {
  const { block = HEAD - 100, index = 0, amount = 1_000_000n, recipient = WALLET, domain = STELLAR_DOMAIN } = burn
  const { chain = BASE_MAINNET, network = 'mainnet', depositor = ACCOUNT, token = chain.usdc } = burn
  const circle = CCTP_STELLAR[network]
  const forwarder = contractBytes32(circle.forwarder)
  const hook = bytesToHex(burn.hook ?? forwarderHookData(recipient)).slice(2)
  return {
    address: chain.tokenMessenger.toLowerCase(),
    topics: [BURN_EVENT, `0x${word(token)}`, `0x${word(depositor)}`, `0x${word(1000)}`],
    data:
      '0x' +
      word(amount) +
      word(burn.mintRecipient ?? forwarder) +
      word(domain) +
      word(burn.messenger ?? contractBytes32(circle.minter)) +
      word(burn.caller ?? forwarder) +
      word(131) +
      word(7 * 32) +
      word(hook.length / 2) +
      hook.padEnd(Math.ceil(hook.length / 64) * 64, '0'),
    blockNumber: hex(block),
    logIndex: hex(index),
    transactionHash: burn.hash ?? hashOf(block * 10 + index),
  }
}

/** An EVM wallet whose provider answers eth_getLogs for at most `most` blocks at a time. */
function evm({ logs = [] as BurnLog[], most = Infinity, chain = BASE_MAINNET, head = HEAD } = {}) {
  const asked: { method: string; params?: unknown }[] = []
  /** Every range of blocks asked about, as [from, to, whether it was answered]. */
  const ranges: [number, number, boolean][] = []
  const state = { account: ACCOUNT as string | null, chainId: chain.chainId, afterLogs: () => {}, refuse: null as unknown }
  const provider: Eip1193 = {
    request: async ({ method, params }) => {
      asked.push({ method, params })
      if (method === 'eth_chainId') return hex(state.chainId)
      if (method === 'eth_accounts') return state.account ? [state.account] : []
      if (method === 'eth_getBlockByNumber') {
        const [tag] = params as [string, boolean]
        const number = tag === 'latest' ? head : Number(tag)
        return { number: hex(number), timestamp: hex(timeOf(number) / 1000) }
      }
      if (method === 'eth_getLogs') {
        const [{ fromBlock, toBlock }] = params as [{ fromBlock: string; toBlock: string }]
        const [from, to] = [Number(fromBlock), Number(toBlock)]
        const answers = state.refuse === null && to - from + 1 <= most
        ranges.push([from, to, answers])
        if (!answers) throw state.refuse ?? Object.assign(new Error(`exceed maximum block range: ${most}`), { code: -32701 })
        state.afterLogs()
        return logs.filter((log) => Number(log.blockNumber) >= from && Number(log.blockNumber) <= to)
      }
      throw new Error(`unexpected ${method}`)
    },
  }
  return { provider, asked, ranges, state }
}

type Asked = Partial<Parameters<typeof findTransfers>[0]>
const look = (provider: Eip1193, more: Asked = {}) =>
  findTransfers({
    provider,
    chain: BASE_MAINNET,
    account: ACCOUNT,
    recipients: [WALLET, SPENDING],
    network: 'mainnet',
    sleep: async () => undefined,
    ...more,
  })

describe('a burn, as Circle logs it', () => {
  // The log of a real burn on Base mainnet, read from a public RPC on 22 December 2026, with stand-ins for the
  // account that sent it, the wallet it was for and its transaction.
  const REAL: BurnLog = {
    address: '0x28b5a0e9c621a5badaa536219b3a228c8168cf5d',
    topics: [
      '0x0c8c1cbdc5190613ebd485511d4e2812cfa45eecb79d845893331fedad5130a5',
      '0x000000000000000000000000833589fcd6edb6e08f4c7c32d4f71b54bda02913',
      '0x0000000000000000000000001111111111111111111111111111111111111111',
      '0x00000000000000000000000000000000000000000000000000000000000003e8',
    ],
    data: '0x00000000000000000000000000000000000000000000000000000000000f424072bd20ff2f8281801bb05b7c29179026933256fabafeb13e94efd8ddbcfcf291000000000000000000000000000000000000000000000000000000000000001b09a3773ffd1ff361f8315d629adf17d3e4730fd00a6900715431ed4b142aded272bd20ff2f8281801bb05b7c29179026933256fabafeb13e94efd8ddbcfcf291000000000000000000000000000000000000000000000000000000000000008300000000000000000000000000000000000000000000000000000000000000e0000000000000000000000000000000000000000000000000000000000000005800000000000000000000000000000000000000000000000000000000000000384342494e515748415442504d593733414947464b36444746564e4d48365157434b344649515145565648554d5a4c4751365a4b465a57574b0000000000000000',
    blockNumber: '0x1000000',
    logIndex: '0x4',
    transactionHash: `0x${'ab'.repeat(32)}`,
  }

  it('is read from a real one: 1 USDC to a Veil wallet, through the forwarder', () => {
    expect(readBurn(REAL, BASE_MAINNET, 'mainnet')).toEqual({
      amount: 1_000_000n,
      depositor: ACCOUNT,
      recipient: 'CBINQWHATBPMY73AIGFK6DGFVNMH6QWCK4FIQQEVVHUMZLGQ6ZKFZWWK',
    })
  })

  it('is written here as the real one is', () => {
    const recipient = 'CBINQWHATBPMY73AIGFK6DGFVNMH6QWCK4FIQQEVVHUMZLGQ6ZKFZWWK'
    const made = burnLog({ recipient, block: 0x1000000, index: 4, hash: REAL.transactionHash })
    expect(made).toEqual(REAL)
  })

  it.each<[string, Burn]>([
    ['goes to another chain', { domain: 6 }],
    ["does not go through the forwarder", { mintRecipient: `0x${word(OTHER_ACCOUNT)}` }],
    ['anyone may deliver elsewhere', { caller: `0x${word(0)}` }],
    ["does not go to Stellar's messenger", { messenger: `0x${word(OTHER_ACCOUNT)}` }],
    ['is not of USDC', { token: OTHER_ACCOUNT }],
    ['names nobody', { hook: new Uint8Array(0) }],
    ['is for the other network', { network: 'testnet' }],
  ])('is not one for Veil when it %s', (_case, burn) => {
    expect(readBurn(burnLog(burn), BASE_MAINNET, 'mainnet')).toBeNull()
  })

  it.each<[string, Partial<BurnLog>]>([
    ['another contract', { address: OTHER_ACCOUNT }],
    ['another event', { topics: [`0x${word(1)}`, ...REAL.topics.slice(1)] }],
    ['no topics', { topics: [] }],
    ['cut short', { data: REAL.data.slice(0, 400) }],
    ['not hex', { data: `${REAL.data.slice(0, -2)}zz` }],
    ['empty', { data: '0x' }],
    ['taken back by the chain', { removed: true }],
    ['without a transaction', { transactionHash: '0x12' }],
  ])('is not read from one that is %s', (_case, wrong) => {
    expect(readBurn({ ...REAL, ...wrong }, BASE_MAINNET, 'mainnet')).toBeNull()
  })
})

describe('looking for transfers', () => {
  it("asks once when the wallet answers for all of it, about this account's burns of USDC alone", async () => {
    const { provider, asked, ranges } = evm({ logs: [burnLog({ block: HEAD - DAY })] })
    const { burns, since, ended } = await look(provider)
    expect(ranges).toEqual([[HEAD - SPAN, HEAD, true]])
    expect(asked.find(({ method }) => method === 'eth_getLogs')?.params).toEqual([
      {
        address: BASE_MAINNET.tokenMessenger,
        fromBlock: hex(HEAD - SPAN),
        toBlock: hex(HEAD),
        topics: [BURN_EVENT, `0x${word(BASE_MAINNET.usdc)}`, `0x${word(ACCOUNT)}`],
      },
    ])
    expect(burns).toEqual([
      { hash: hashOf((HEAD - DAY) * 10), amount: 1_000_000n, parts: 1, recipients: [WALLET], leftAt: new Date(timeOf(HEAD - DAY)) },
    ])
    expect(since).toEqual(new Date(timeOf(HEAD - SPAN)))
    expect(ended).toBe('all')
  })

  it('only ever reads', async () => {
    const { provider, asked } = evm({ logs: [burnLog()], most: 10_000 })
    await look(provider)
    expect([...new Set(asked.map(({ method }) => method))].sort()).toEqual([
      'eth_accounts',
      'eth_chainId',
      'eth_getBlockByNumber',
      'eth_getLogs',
    ])
  })

  it('makes the pieces smaller until they are answered, newest first, with no gap between them', async () => {
    const { provider, ranges } = evm({ most: 50_000 })
    const { ended, since } = await look(provider)
    expect(ranges[0]).toEqual([HEAD - SPAN, HEAD, false])
    const answered = ranges.filter(([, , ok]) => ok)
    expect(answered[0]).toEqual([HEAD - 49_999, HEAD, true])
    answered.slice(1).forEach(([, to], i) => expect(to).toBe(answered[i][0] - 1))
    expect(answered[answered.length - 1][0]).toBe(HEAD - SPAN)
    expect(ended).toBe('all')
    expect(since).toEqual(new Date(timeOf(HEAD - SPAN)))
  })

  it('stops after a fixed number of questions, and says how far back it got', async () => {
    const { provider, ranges } = evm({ most: 2_000 })
    const { burns, ended, since } = await look(provider)
    expect(ranges).toHaveLength(MAX_QUESTIONS)
    const oldest = Math.min(...ranges.filter(([, , ok]) => ok).map(([from]) => from))
    expect(oldest).toBeGreaterThan(HEAD - SPAN)
    expect(since).toEqual(new Date(timeOf(oldest)))
    expect({ burns, ended }).toEqual({ burns: [], ended: 'short' })
  })

  it('says how far back it is as it goes', async () => {
    const { provider } = evm({ most: 50_000 })
    const back: Date[] = []
    await look(provider, { onBack: (since) => back.push(since) })
    expect(back[0]).toEqual(new Date(timeOf(HEAD - 49_999)))
    expect(back[back.length - 1]).toEqual(new Date(timeOf(HEAD - SPAN)))
  })

  it('throws when the wallet refuses even the smallest piece, rather than saying there is nothing', async () => {
    const { provider, ranges } = evm({ most: 100 })
    await expect(look(provider)).rejects.toThrow('Your EVM wallet would not let Veil look through its transfers on Base. Use the transaction below instead.')
    expect(ranges.length).toBeLessThan(MAX_QUESTIONS)
  })

  it('keeps what it has read when the wallet starts refusing', async () => {
    const wallet = evm({ logs: [burnLog({ block: HEAD - 5 })], most: 10_000 })
    wallet.state.afterLogs = () => {
      wallet.state.refuse = Object.assign(new Error('request limit reached'), { code: -32011 })
    }
    const { burns, ended, since } = await look(wallet.provider)
    expect(burns).toHaveLength(1)
    expect(ended).toBe('short')
    expect(since).toEqual(new Date(timeOf(HEAD - 9_999)))
  })

  it('asks for the same piece again when one is refused only for coming too soon', async () => {
    const wallet = evm({ most: 50_000 })
    let once = true
    const provider: Eip1193 = {
      request: async (question) => {
        if (question.method === 'eth_getLogs' && once && wallet.ranges.length === 4) {
          once = false
          throw Object.assign(new Error('request limit reached'), { code: -32011 })
        }
        return wallet.provider.request(question)
      },
    }
    expect((await look(provider)).ended).toBe('all')
    expect(once).toBe(false)
    expect(wallet.ranges.slice(1, -1).every(([from, to]) => to - from + 1 === 50_000)).toBe(true)
  })

  it('turns the days into blocks by the pace of the chain, however fast it is', async () => {
    const { provider } = evm()
    const fast: Eip1193 = {
      request: async (question) => {
        const answer = await provider.request(question)
        if (question.method !== 'eth_getBlockByNumber') return answer
        const { number } = answer as { number: string }
        return { number, timestamp: hex(Math.floor((HEAD_AT - (HEAD - Number(number)) * 200) / 1000)) }
      },
    }
    const asked: unknown[] = []
    const seen: Eip1193 = {
      request: (question) => {
        if (question.method === 'eth_getLogs') asked.push((question.params as [{ fromBlock: string }])[0].fromBlock)
        return fast.request(question)
      },
    }
    await look(seen)
    expect(asked).toEqual([hex(HEAD - SPAN * 10)])
  })

  it('throws at once when the wallet is locked or lets go of Veil', async () => {
    const { provider, ranges, state } = evm()
    state.refuse = Object.assign(new Error('Unauthorized'), { code: 4100 })
    const error = await look(provider).then(() => null, (e: unknown) => e)
    expect(evmErrorMessage(error)).toBe('Your EVM wallet is locked, or no longer connected to Veil. Open it, unlock it and try again.')
    expect(ranges).toHaveLength(1)
  })

  it('keeps only burns to this wallet, through the forwarder, from this account', async () => {
    const mine = burnLog({ block: HEAD - 9, recipient: SPENDING, amount: 2_500_000n })
    const { provider } = evm({
      logs: [
        burnLog({ block: HEAD - 1, recipient: 'CBINQWHATBPMY73AIGFK6DGFVNMH6QWCK4FIQQEVVHUMZLGQ6ZKFZWWK' }),
        burnLog({ block: HEAD - 2, domain: 0 }),
        burnLog({ block: HEAD - 3, mintRecipient: `0x${word(OTHER_ACCOUNT)}` }),
        burnLog({ block: HEAD - 4, depositor: OTHER_ACCOUNT }),
        mine,
      ],
    })
    const { burns } = await look(provider)
    expect(burns.map(({ hash, amount, recipients }) => [hash, amount, ...recipients])).toEqual([
      [mine.transactionHash, 2_500_000n, SPENDING],
    ])
  })

  it('gives the five newest, newest first, and looks no further once it has them', async () => {
    const blocks = [HEAD - 40, HEAD - 10, HEAD - 60_000, HEAD - 30, HEAD - 20, HEAD - 50, HEAD - 45]
    const { provider, ranges } = evm({ logs: blocks.map((block) => burnLog({ block })), most: 50_000 })
    const { burns, ended, since } = await look(provider)
    expect(burns.map(({ hash }) => hash)).toEqual([10, 20, 30, 40, 45].map((ago) => hashOf((HEAD - ago) * 10)))
    expect(burns).toHaveLength(MOST_FOUND)
    expect(ranges.filter(([, , ok]) => ok)).toHaveLength(1)
    expect(ended).toBe('enough')
    expect(since).toEqual(new Date(timeOf(HEAD - 49_999)))
  })

  // Breaks: the person is told their account was looked through, and the one they miss is left out in silence.
  it('says it gives only the newest when it leaves one out, however far back one answer goes', async () => {
    const logs = [1, 2, 3, 4, 5, 6].map((i) => burnLog({ block: HEAD - i * 100 }))
    const six = await look(evm({ logs }).provider)
    expect(six.burns).toHaveLength(MOST_FOUND)
    expect(six.ended).toBe('enough')
    expect((await look(evm({ logs: logs.slice(0, 5) }).provider)).ended).toBe('all')
  })

  // Breaks: the line shows the amount of one of them, and never mentions the other.
  it('counts a transaction once, with all it sends to this wallet, as Veil delivers by the transaction', async () => {
    const hash = hashOf(7)
    const one = burnLog({ index: 1, hash })
    const { provider } = evm({ logs: [one, burnLog({ index: 5, hash, amount: 3_000_000n }), one, burnLog()] })
    const { burns } = await look(provider)
    expect(burns.map(({ hash, amount, parts }) => [hash, amount, parts])).toEqual([
      [hash, 4_000_000n, 2],
      [burnLog().transactionHash, 1_000_000n, 1],
    ])
  })

  describe('when a question about the account, the chain or a block fails', () => {
    /** An EVM wallet whose `method` fails from the `nth` time on, `times` times, with `error`. */
    const failing = (method: string, nth: number, times: number, error: unknown) => {
      const wallet = evm({ most: 50_000, logs: [burnLog()] })
      let seen = 0
      const provider: Eip1193 = {
        request: async (question) => {
          if (question.method === method) {
            seen += 1
            if (seen >= nth && seen < nth + times) throw error
          }
          return wallet.provider.request(question)
        },
      }
      return provider
    }

    // Breaks: one passing failure late in the look throws away every transfer already found.
    it.each([
      ['eth_accounts', 5],
      ['eth_chainId', 5],
      ['eth_getBlockByNumber', 1],
    ])('asks %s once more, and keeps what it has found', async (method, nth) => {
      const { burns, ended } = await look(failing(method, nth, 1, new Error('Internal error')))
      expect(burns).toHaveLength(1)
      expect(ended).toBe('all')
    })

    // Breaks: the person reads the provider's own words, which say nothing they can do.
    it.each<[string, unknown]>([
      ['eth_getBlockByNumber', { code: -32603, message: 'Internal JSON-RPC error.' }],
      ['eth_getBlockByNumber', new TypeError('Failed to fetch')],
      ['eth_chainId', new Error('Internal error')],
      ['eth_accounts', new Error('Internal error')],
      ['eth_getLogs', { code: 4900, message: 'Disconnected' }],
    ])('says what to do when %s goes on failing', async (method, error) => {
      const thrown = await look(failing(method, 1, 99, error)).then(() => null, (e: unknown) => e)
      expect(evmErrorMessage(thrown)).toBe('Your EVM wallet could not read Base just now. Try again, or use the transaction below.')
    })
  })

  it('uses the time in the log when there is one, and does without when the block cannot be read', async () => {
    const at = timeOf(HEAD - 100)
    const { provider, asked } = evm({ logs: [{ ...burnLog(), blockTimestamp: hex(at / 1000) }] })
    expect((await look(provider)).burns[0].leftAt).toEqual(new Date(at))
    const ofBurn = ({ method, params }: { method: string; params?: unknown }) =>
      method === 'eth_getBlockByNumber' && (params as [string])[0] === hex(HEAD - 100)
    expect(asked.filter(ofBurn)).toEqual([])

    const other = evm({ logs: [burnLog()] })
    const unread: Eip1193 = {
      request: async (question) => {
        if (ofBurn(question)) throw new Error('header not found')
        return other.provider.request(question)
      },
    }
    expect((await look(unread)).burns[0]).toMatchObject({ amount: 1_000_000n, leftAt: null })
  })

  it('finds none on a chain younger than the time it looks back', async () => {
    const { provider, ranges } = evm({ head: 500 })
    expect(await look(provider)).toMatchObject({ burns: [], ended: 'all' })
    expect(ranges).toEqual([[0, 500, true]])
  })

  it('stops when the wallet changes account on the way, and gives nothing it read for the other', async () => {
    const { provider, state } = evm({ logs: [burnLog()], most: 10_000 })
    state.afterLogs = () => {
      state.account = OTHER_ACCOUNT
    }
    await expect(look(provider)).rejects.toThrow('Your EVM wallet changed account while Veil was looking. Look again.')
  })

  it('stops when the wallet moves to another chain, whose logs are not the ones asked for', async () => {
    const { provider, state } = evm({ logs: [burnLog()] })
    state.afterLogs = () => {
      state.chainId = 1
    }
    await expect(look(provider)).rejects.toThrow('Your EVM wallet is on another chain. Switch it to Base and try again.')
  })

  it('goes on while the wallet is locked and gives no account', async () => {
    const { provider, state } = evm({ logs: [burnLog()] })
    state.account = null
    expect((await look(provider)).burns).toHaveLength(1)
  })

  it('can be stopped, and then gives what it has', async () => {
    const stop = new AbortController()
    const { provider, ranges } = evm({ logs: [burnLog()], most: 10_000 })
    const { burns, ended } = await look(provider, { signal: stop.signal, onBack: () => stop.abort() })
    expect(ranges.filter(([, , ok]) => ok)).toHaveLength(1)
    expect(burns).toHaveLength(1)
    expect(ended).toBe('stopped')
  })

  it("looks on a test chain for that network's own forwarder", async () => {
    const testnet = { chain: BASE_SEPOLIA, network: 'testnet' } as const
    const { provider } = evm({ chain: BASE_SEPOLIA, logs: [burnLog(testnet), burnLog({ chain: BASE_SEPOLIA, block: HEAD - 7 })] })
    const { burns } = await look(provider, testnet)
    expect(burns.map(({ hash }) => hash)).toEqual([hashOf((HEAD - 100) * 10)])
  })
})

it('names the event by the hash of its signature in Circle’s interface', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { keccak_256 } = require('@noble/hashes/sha3') as { keccak_256: (data: Uint8Array) => Uint8Array }
  const signature = 'DepositForBurn(address,uint256,address,bytes32,uint32,bytes32,bytes32,uint256,uint32,bytes)'
  expect(hexToBytes(BURN_EVENT)).toEqual(Uint8Array.from(keccak_256(new TextEncoder().encode(signature))))
})
