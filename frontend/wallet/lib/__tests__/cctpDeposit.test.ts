/**
 * @jest-environment node
 */

import { Keypair } from '@stellar/stellar-sdk'

import * as cctp from '../cctp'
import {
  BASE_MAINNET,
  BASE_SEPOLIA,
  CCTP_STELLAR_MAINNET,
  CCTP_STELLAR_TESTNET,
  SELECTORS,
  SOURCE_CHAINS,
  contractBytes32,
  decodeDepositForBurnWithHook,
  forwarderHookData,
  parseForwardRecipient,
  hexToBytes,
  type BurnParams,
} from '../cctp'
import {
  DeliveryRefused,
  DeliveryUnreachable,
  askDelivery,
  checkDeliveryRecipient,
  connectEvm,
  depositRecipient,
  fetchDeliveryInfo,
  offeredChains,
  sendDeposit,
  setUpWallet,
  switchToChain,
  usdcToShow,
  waitForDelivery,
} from '../cctpDeposit'
import { READ_MS, Stopped, type Ask, type Eip1193 } from '../evmWallets'
import { forgetAllUnfinished, unfinishedTransfers } from '../unfinishedTransfers'

const FROM = '0x2fd58815305aae7a561bcf01f9262972531f7b13'
const WALLET = 'CDS2E2O33WQ7I4OYOHEF3ZQQHQOW4YORDKPSY6JXVG3F75XMZ6QRQ4I5'
/** The wallet's passkey as the wallet keeps it: 65 bytes as hex. The server is faked, so any will do. */
const POINT = '04' + '1f'.repeat(64)
/** A fetch that cannot reach the server, throwing as a browser's does. */
const offline = () =>
  jest.fn(async (_url: string): Promise<Response> => {
    throw new TypeError('Failed to fetch')
  })
const NO_CONNECTION = 'Veil could not check where it delivers. Check your connection and try again.'
const MAINNET_ROUTE = '/api/cctp/deliver?network=mainnet'
/** What a POST to Veil's server carried. */
const bodyOf = (init?: RequestInit) => JSON.parse(String(init?.body)) as Record<string, unknown>
const noSleep = async () => undefined
const ASKED = { domain: 6, hash: '0xab' }
const FORWARDER = contractBytes32(CCTP_STELLAR_TESTNET.forwarder)
const MAINNET_FORWARDER = contractBytes32(CCTP_STELLAR_MAINNET.forwarder)
const realDepositBurn = cctp.depositBurn

/** An EVM wallet holding `allowance` for Circle's token messenger, whose transactions end with `status`, on `chain`. */
function fakeWallet(allowance: bigint, status = '0x1', chain = BASE_SEPOLIA) {
  const sent: { to: string; data: string }[] = []
  let receipts = 0
  const provider: Eip1193 = {
    request: jest.fn(async ({ method, params }: { method: string; params?: unknown }) => {
      const [first] = (params as Record<string, string>[] | undefined) ?? []
      if (method === 'eth_chainId') return '0x' + chain.chainId.toString(16)
      if (method === 'eth_accounts') return [FROM]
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

  describe('just before each transaction is asked for', () => {
    /** An EVM wallet with nothing allowed yet, that `mined` changes when its approval is mined. */
    const movedWallet = (mined: (now: { chainId: number; accounts: string[] }) => void) => {
      const now = { chainId: BASE_SEPOLIA.chainId, accounts: [FROM] }
      const sent: string[] = []
      const provider: Eip1193 = {
        request: async ({ method, params }) => {
          if (method === 'eth_chainId') return '0x' + now.chainId.toString(16)
          if (method === 'eth_accounts') return now.accounts
          if (method === 'eth_call') return '0x0'
          if (method === 'eth_sendTransaction') {
            sent.push((params as { to: string }[])[0].to)
            return '0x' + 'ab'.repeat(32)
          }
          mined(now)
          return { status: '0x1' }
        },
      }
      return { provider, now, sent }
    }
    const send = (provider: Eip1193) =>
      sendDeposit({
        provider, chain: BASE_SEPOLIA, from: FROM, wallet: WALLET, recipient: WALLET, amount: 1_000_000n, feeBps: null,
        onStep: () => undefined, sleep: noSleep,
      })
    const ELSEWHERE = 'Your EVM wallet is on another chain. Switch it to Base Sepolia and try again.'

    // Breaks: a chain change left in the wallet is approved meanwhile, and the burn is asked for on that chain.
    it('asks for no approval on another chain', async () => {
      const { provider, now, sent } = movedWallet(() => undefined)
      now.chainId = 59141
      await expect(send(provider)).rejects.toThrow(ELSEWHERE)
      expect(sent).toEqual([])
    })

    it('asks for no burn when the wallet moved to another chain during the approval', async () => {
      const { provider, sent } = movedWallet((now) => void (now.chainId = 59141))
      await expect(send(provider)).rejects.toThrow(ELSEWHERE)
      expect(sent).toEqual([BASE_SEPOLIA.usdc])
    })

    // Breaks: a wallet that sends from whichever account is open burns the USDC of one Veil never showed.
    it('asks for no burn when the wallet changed account during the approval', async () => {
      const { provider, sent } = movedWallet((now) => void (now.accounts = ['0x5cfe73b6021e818b776b421b1c4db2474086a7e1', FROM]))
      await expect(send(provider)).rejects.toThrow('Your EVM wallet changed account. Check it again.')
      expect(sent).toEqual([BASE_SEPOLIA.usdc])
    })

    it('takes the same account written another way, or none from a locked wallet, for no change', async () => {
      const cased = movedWallet((now) => void (now.accounts = [FROM.toUpperCase().replace('0X', '0x')]))
      await send(cased.provider)
      expect(cased.sent).toHaveLength(2)
      const locked = movedWallet((now) => void (now.accounts = []))
      await send(locked.provider)
      expect(locked.sent).toHaveLength(2)
    })
  })

  // Breaks: Circle may not take the USDC yet, so the burn fails and costs gas.
  it('asks for no burn until the approval is mined', async () => {
    const { provider, sent } = fakeWallet(0n)
    const real = provider.request
    let mine!: () => void
    const mined = new Promise<void>((resolve) => (mine = resolve))
    provider.request = async (args) => {
      if (args.method !== 'eth_getTransactionReceipt') return real(args)
      await mined
      return { status: '0x1' }
    }
    const sending = sendDeposit({
      provider, chain: BASE_SEPOLIA, from: FROM, wallet: WALLET, recipient: WALLET, amount: 1_000_000n, feeBps: null,
      onStep: () => undefined, sleep: noSleep,
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(sent.map((s) => s.to)).toEqual([BASE_SEPOLIA.usdc])
    mine()
    await sending
    expect(sent.map((s) => s.to)).toEqual([BASE_SEPOLIA.usdc, BASE_SEPOLIA.tokenMessenger])
  })
})

type DepositOptions = Parameters<typeof sendDeposit>[0]

describe('the check before the EVM wallet is asked anything', () => {
  afterEach(() => jest.restoreAllMocks())

  const send = (provider: Eip1193, more: Partial<DepositOptions> = {}) =>
    sendDeposit({
      provider, chain: BASE_SEPOLIA, from: FROM, wallet: WALLET, recipient: WALLET, amount: 2_000_000n, feeBps: 1.3,
      onStep: () => undefined, sleep: noSleep, ...more,
    })

  // Breaks: USDC burned for the wrong forwarder, chain, token or person is not the deposit asked for.
  const builtWrong: [string, Partial<BurnParams>, string][] = [
    [
      "mainnet's forwarder",
      { mintRecipient: MAINNET_FORWARDER, destinationCaller: MAINNET_FORWARDER },
      "This transfer does not go through Circle's forwarder on Stellar testnet, so nothing was sent.",
    ],
    ['another chain', { destinationDomain: 5 }, 'This transfer is not going to Stellar, so nothing was sent.'],
    ['another token', { burnToken: '0x' + '11'.repeat(20) }, 'This transfer is not of USDC on Base Sepolia, so nothing was sent.'],
    [
      'someone else on Stellar',
      { hookData: forwarderHookData(Keypair.random().publicKey()) },
      'This transfer does not name the Stellar address it is for, so nothing was sent.',
    ],
  ]
  it.each(builtWrong)('refuses a burn built for %s, before any wallet prompt', async (_case, change, reason) => {
    jest.spyOn(cctp, 'depositBurn').mockImplementation((...args) => ({ ...realDepositBurn(...args), ...change }))
    const { provider } = fakeWallet(0n)
    await expect(send(provider)).rejects.toThrow(reason)
    expect(provider.request).not.toHaveBeenCalled()
  })

  it('refuses a source chain that is not as Veil knows it, before any wallet prompt', async () => {
    const { provider } = fakeWallet(0n)
    await expect(send(provider, { chain: { ...BASE_SEPOLIA, usdc: '0x' + '11'.repeat(20) } })).rejects.toThrow(
      'Veil does not take deposits to Stellar testnet from Base Sepolia, so nothing was sent.',
    )
    expect(provider.request).not.toHaveBeenCalled()
  })

  it('asks Veil’s server nothing on testnet', async () => {
    const { provider, sent } = fakeWallet(5_000_000n)
    const fetchImpl = jest.fn()
    await send(provider, { fetchImpl })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(sent).toHaveLength(1)
  })
})

describe('a deposit to Stellar mainnet', () => {
  afterEach(() => jest.restoreAllMocks())

  /** Veil's server, answering `verdict` about the recipient it is asked about. */
  const veil = (verdict: cctp.RecipientCheck) =>
    jest.fn(async (_url: string, init?: RequestInit) =>
      new Response(JSON.stringify({ network: 'mainnet', recipient: { address: bodyOf(init).recipient, ...verdict } })),
    )
  const send = (provider: Eip1193, fetchImpl: DepositOptions['fetchImpl'], more: Partial<DepositOptions> = {}) =>
    sendDeposit({
      provider, chain: BASE_MAINNET, from: FROM, wallet: WALLET, recipient: WALLET, amount: 5_000_000n, feeBps: 1.3,
      onStep: () => undefined, sleep: noSleep, network: 'mainnet', fetchImpl, ...more,
    })

  // Breaks: the approval waited for an hour, Veil closed the chain meanwhile, and the USDC is burned all the same.
  it('burns nothing when Veil no longer delivers from there once they have approved', async () => {
    const { provider, sent } = fakeWallet(0n, '0x1', BASE_MAINNET)
    const closed = 'Veil is not taking deposits from that chain right now.'
    const fetchImpl = veil({ ok: false, reason: closed, code: 'chain-closed' }).mockImplementationOnce(veil({ ok: true }))
    await expect(send(provider, fetchImpl)).rejects.toThrow(closed)
    expect(sent.map((s) => s.to)).toEqual([BASE_MAINNET.usdc])
  })

  it("burns on Base for Circle's mainnet forwarder, once Veil's server says it delivers there, before and after the approval", async () => {
    const { provider, sent } = fakeWallet(0n, '0x1', BASE_MAINNET)
    const fetchImpl = veil({ ok: true })
    await send(provider, fetchImpl)
    const asking = [MAINNET_ROUTE, 'POST', { action: 'check-recipient', recipient: WALLET, sourceDomain: 6 }]
    expect(fetchImpl.mock.calls.map(([url, init]) => [url, init?.method, bodyOf(init)])).toEqual([asking, asking])
    expect(sent.map((s) => s.to)).toEqual([BASE_MAINNET.usdc, BASE_MAINNET.tokenMessenger])
    const burn = decodeDepositForBurnWithHook(sent[1].data)
    expect(burn).toMatchObject({
      amount: 5_000_000n,
      destinationDomain: 27,
      mintRecipient: MAINNET_FORWARDER,
      destinationCaller: MAINNET_FORWARDER,
      burnToken: BASE_MAINNET.usdc.toLowerCase(),
    })
    expect(parseForwardRecipient(burn.hookData)).toBe(WALLET)
  })

  describe('to a wallet made in the Android app', () => {
    const IN_APP: cctp.RecipientCheck = { ok: false, reason: cctp.MADE_IN_ANDROID_APP, code: 'android-wallet' }
    const NOT_THEIRS = 'This wallet does not answer to the passkey sent with it, so money sent to it could not be moved from here.'
    const CHANGED = 'What Veil found about this wallet has changed, so no USDC was sent. Press Send to check it again.'
    const yes = { walletKey: POINT, opensInApp: WALLET }
    /** Veil's server, giving each of `verdicts` in turn, and then the last again. */
    const inTurn = (...verdicts: cctp.RecipientCheck[]) => {
      const left = [...verdicts]
      return jest.fn((url: string, init?: RequestInit) => veil(left.length > 1 ? left.shift()! : left[0])(url, init))
    }

    it('burns for it once the person has said they can open that wallet there, asking again after the approval', async () => {
      const { provider, sent } = fakeWallet(0n, '0x1', BASE_MAINNET)
      const fetchImpl = veil(IN_APP)
      await send(provider, fetchImpl, yes)
      expect(sent.map((s) => s.to)).toEqual([BASE_MAINNET.usdc, BASE_MAINNET.tokenMessenger])
      expect(parseForwardRecipient(decodeDepositForBurnWithHook(sent[1].data).hookData)).toBe(WALLET)
      const question = { action: 'check-recipient', recipient: WALLET, walletKey: POINT, sourceDomain: 6 }
      expect(fetchImpl.mock.calls.map(([, init]) => bodyOf(init))).toEqual([question, question])
    })

    // Breaks: a yes that was never given, or was given about another wallet, burns USDC.
    it.each([
      ['they were not asked', { walletKey: POINT }],
      ['they gave no yes', { walletKey: POINT, opensInApp: null }],
      ['their yes was for another address', { walletKey: POINT, opensInApp: 'CB2HMWD2GRCOFKZ6ETPACWPO4GE4C4BQUEDEYSLLFNUHZLZWT4EDSNBB' }],
      ['this browser has no passkey to send', { opensInApp: WALLET }],
    ])('asks nothing of the EVM wallet when %s', async (_case, more) => {
      const { provider } = fakeWallet(0n, '0x1', BASE_MAINNET)
      const refused = send(provider, veil(IN_APP), more)
      await expect(refused).rejects.toMatchObject({
        code: 'android-wallet',
        message: `${cctp.MADE_IN_ANDROID_APP} No USDC was sent. Press Send to check it again.`,
      })
      expect(provider.request).not.toHaveBeenCalled()
    })

    // Breaks: the yes to one question is taken for a yes to whatever the server says next.
    const others: [string, cctp.RecipientCheck, string][] = [
      ["does not answer to this browser's passkey", { ok: false, reason: NOT_THEIRS }, NOT_THEIRS],
      ['has no passkey here', { ok: false, reason: 'This browser has no passkey for this wallet.', code: 'no-passkey' }, 'no passkey for this wallet'],
      ['is not set up yet', { ok: false, reason: 'This wallet is not set up on Stellar mainnet yet.', setup: true }, 'not set up'],
      ['comes from a closed chain', { ok: false, reason: 'Veil is not taking deposits from that chain right now.', code: 'chain-closed' }, 'not taking deposits'],
      ['is one for this website after all', { ok: true }, CHANGED],
    ]
    it.each(others)('burns nothing with a yes when the wallet %s', async (_case, verdict, words) => {
      const first = fakeWallet(0n, '0x1', BASE_MAINNET)
      await expect(send(first.provider, veil(verdict), yes)).rejects.toThrow(words)
      expect(first.provider.request).not.toHaveBeenCalled()

      // And when that is only so once they have approved: the approval went, the burn does not.
      const later = fakeWallet(0n, '0x1', BASE_MAINNET)
      await expect(send(later.provider, inTurn(IN_APP, verdict), yes)).rejects.toThrow(words)
      expect(later.sent.map((s) => s.to)).toEqual([BASE_MAINNET.usdc])
    })

    it('burns nothing when the server cannot be asked again after the approval', async () => {
      const { provider, sent } = fakeWallet(0n, '0x1', BASE_MAINNET)
      const fetchImpl = offline().mockImplementationOnce(veil(IN_APP))
      await expect(send(provider, fetchImpl, yes)).rejects.toThrow(NO_CONNECTION)
      expect(sent.map((s) => s.to)).toEqual([BASE_MAINNET.usdc])
    })
  })

  describe('to the spending account', () => {
    const SPENDING = Keypair.random().publicKey()
    const to = { recipient: SPENDING, walletKey: POINT }
    const OFF: cctp.RecipientCheck = { ok: false, reason: 'This spending account does not take USDC.', code: 'usdc-off' }

    it('names the wallet it goes with each time Veil is asked, and burns for the account', async () => {
      const { provider, sent } = fakeWallet(0n, '0x1', BASE_MAINNET)
      const fetchImpl = veil({ ok: true, android: true })
      await send(provider, fetchImpl, to)
      const question = { action: 'check-recipient', recipient: SPENDING, wallet: WALLET, walletKey: POINT, sourceDomain: 6 }
      expect(fetchImpl.mock.calls.map(([, init]) => bodyOf(init))).toEqual([question, question])
      expect(parseForwardRecipient(decodeDepositForBurnWithHook(sent[1].data).hookData)).toBe(SPENDING)
    })

    // Breaks: USDC was turned off, or the account filled, since the check, and the USDC is burned all the same.
    it('burns nothing when the account cannot take it any more, before the approval or after it', async () => {
      const refusal = { code: 'usdc-off', message: `${OFF.reason} No USDC was sent. Press Send to check it again.` }
      const first = fakeWallet(0n, '0x1', BASE_MAINNET)
      await expect(send(first.provider, veil(OFF), to)).rejects.toMatchObject(refusal)
      expect(first.provider.request).not.toHaveBeenCalled()
      const later = fakeWallet(0n, '0x1', BASE_MAINNET)
      await expect(send(later.provider, veil(OFF).mockImplementationOnce(veil({ ok: true })), to)).rejects.toMatchObject(refusal)
      expect(later.sent.map((s) => s.to)).toEqual([BASE_MAINNET.usdc])
    })

    // Breaks: another wallet was opened here since the check, and the USDC goes to the account of the one before.
    it('burns nothing once the account is no longer this wallet’s, and asks no one', async () => {
      const { provider, sent } = fakeWallet(0n, '0x1', BASE_MAINNET)
      let times = 0
      const stillMine = () => {
        times += 1
        if (times > 1) throw new Error('Another wallet is open.')
      }
      const fetchImpl = veil({ ok: true })
      await expect(send(provider, fetchImpl, { ...to, stillMine })).rejects.toThrow('Another wallet is open.')
      expect(fetchImpl).toHaveBeenCalledTimes(1)
      expect(sent.map((s) => s.to)).toEqual([BASE_MAINNET.usdc])
    })
  })

  // Breaks: the USDC is burned, and Veil's server then refuses to deliver it.
  it.each([
    ['will not deliver to the recipient', { ok: false, reason: 'This address is not a Veil wallet, so on mainnet Veil does not deliver to it.' }],
    ['has still to set the wallet up', { ok: false, reason: 'This wallet is not set up on Stellar mainnet yet.', setup: true }],
    [
      'says the wallet was made in the Android app',
      { ok: false, reason: 'This wallet was set up by the Veil app on Android, so its USDC is spent from the app, not from this website.', code: 'android-wallet' },
    ],
  ] as const)('asks nothing of the EVM wallet when Veil %s', async (_case, verdict) => {
    const { provider } = fakeWallet(0n, '0x1', BASE_MAINNET)
    await expect(send(provider, veil(verdict))).rejects.toThrow(verdict.reason)
    expect(provider.request).not.toHaveBeenCalled()
  })

  it('asks nothing of the EVM wallet when the server cannot say', async () => {
    const { provider } = fakeWallet(0n, '0x1', BASE_MAINNET)
    const error = 'Veil is not delivering cross-chain USDC to Stellar mainnet on this server.'
    const fetchImpl = jest.fn(async () => new Response(JSON.stringify({ error, network: 'mainnet' }), { status: 503 }))
    await expect(send(provider, fetchImpl)).rejects.toThrow(error)
    expect(provider.request).not.toHaveBeenCalled()
  })

  it('asks nothing of the EVM wallet when the server cannot be reached, and says so plainly', async () => {
    const { provider } = fakeWallet(0n, '0x1', BASE_MAINNET)
    await expect(send(provider, offline())).rejects.toThrow(NO_CONNECTION)
    expect(provider.request).not.toHaveBeenCalled()
  })

  // Breaks: the server cannot tell that the wallet is this passkey's, or the passkey is left in its logs.
  it("sends the wallet's passkey with the question about the recipient, in the body", async () => {
    const { provider } = fakeWallet(0n, '0x1', BASE_MAINNET)
    const fetchImpl = veil({ ok: true })
    await send(provider, fetchImpl, { walletKey: POINT })
    const [url, init] = fetchImpl.mock.calls[0]
    expect(url).toBe(MAINNET_ROUTE)
    expect(bodyOf(init)).toEqual({ action: 'check-recipient', recipient: WALLET, walletKey: POINT, sourceDomain: 6 })
  })

  it.each([
    ['below 1 USDC', 999_999n, 'Send at least 1 USDC.'],
    ['above 100 USDC', 100_000_001n, 'Send at most 100 USDC at a time.'],
  ])('burns nothing %s, and asks no one', async (_case, amount, reason) => {
    const { provider } = fakeWallet(0n, '0x1', BASE_MAINNET)
    const fetchImpl = veil({ ok: true })
    await expect(send(provider, fetchImpl, { amount })).rejects.toThrow(reason)
    expect(provider.request).not.toHaveBeenCalled()
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it("refuses a burn built for testnet's forwarder", async () => {
    jest
      .spyOn(cctp, 'depositBurn')
      .mockImplementation((...args) => ({ ...realDepositBurn(...args), mintRecipient: FORWARDER, destinationCaller: FORWARDER }))
    const { provider } = fakeWallet(0n, '0x1', BASE_MAINNET)
    await expect(send(provider, veil({ ok: true }))).rejects.toThrow(
      "This transfer does not go through Circle's forwarder on Stellar mainnet, so nothing was sent.",
    )
    expect(provider.request).not.toHaveBeenCalled()
  })

  it('refuses to burn on a testnet chain', async () => {
    const { provider } = fakeWallet(0n, '0x1', BASE_MAINNET)
    await expect(send(provider, veil({ ok: true }), { chain: BASE_SEPOLIA })).rejects.toThrow(
      'Veil does not take deposits to Stellar mainnet from Base Sepolia, so nothing was sent.',
    )
    expect(provider.request).not.toHaveBeenCalled()
  })
})

describe('whether Veil delivers to an address', () => {
  const answer = (status: number, body: unknown) =>
    jest.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(body), { status }))

  it('is yes on testnet, without asking', async () => {
    const fetchImpl = answer(200, {})
    await expect(checkDeliveryRecipient(WALLET, 'testnet', fetchImpl)).resolves.toEqual({ ok: true })
    await expect(checkDeliveryRecipient(WALLET)).resolves.toEqual({ ok: true })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it("is the mainnet server's answer about that address", async () => {
    const yes = answer(200, { relayer: 'G', network: 'mainnet', sources: [], recipient: { address: WALLET, ok: true } })
    await expect(checkDeliveryRecipient(WALLET, 'mainnet', yes)).resolves.toEqual({ ok: true })
    expect(yes).toHaveBeenCalledWith(MAINNET_ROUTE, expect.objectContaining({ method: 'POST' }))
    const no = answer(200, { network: 'mainnet', recipient: { address: WALLET, ok: false, reason: 'Not a Veil wallet.' } })
    await expect(checkDeliveryRecipient(WALLET, 'mainnet', no)).resolves.toEqual({ ok: false, reason: 'Not a Veil wallet.' })
    const later = answer(200, { network: 'mainnet', recipient: { address: WALLET, ok: false, reason: 'Not set up yet.', setup: true } })
    await expect(checkDeliveryRecipient(WALLET, 'mainnet', later)).resolves.toEqual({ ok: false, reason: 'Not set up yet.', setup: true })
    // Why, when the address itself is not the reason. A word the page does not know is left out.
    const known = ['android-wallet', 'chain-closed', 'no-passkey', 'no-account', 'usdc-off', 'usdc-blocked', 'usdc-full']
    for (const [code, kept] of [...known.map((name) => [name, name]), ['other', undefined]]) {
      const because = answer(200, { network: 'mainnet', recipient: { address: WALLET, ok: false, reason: 'No.', code } })
      await expect(checkDeliveryRecipient(WALLET, 'mainnet', because)).resolves.toEqual({ ok: false, reason: 'No.', code: kept })
    }
  })

  it('cannot say from an answer about another address or network, or a refusal', async () => {
    const other = answer(200, { network: 'mainnet', recipient: { address: Keypair.random().publicKey(), ok: true } })
    await expect(checkDeliveryRecipient(WALLET, 'mainnet', other)).rejects.toThrow('Veil could not check where it delivers.')
    const testnet = answer(200, { network: 'testnet', relayer: 'G', sources: [] })
    await expect(checkDeliveryRecipient(WALLET, 'mainnet', testnet)).rejects.toThrow('Veil could not check where it delivers.')
    const busy = answer(429, { error: 'Too many requests from here. Try again within the hour.' })
    await expect(checkDeliveryRecipient(WALLET, 'mainnet', busy)).rejects.toMatchObject({
      message: 'Too many requests from here. Try again within the hour.',
      status: 429,
    })
  })

  // Breaks: the page shows what the browser threw, such as "Failed to fetch", which tells the person nothing.
  it('says plainly when the server cannot be reached', async () => {
    await expect(checkDeliveryRecipient(WALLET, 'mainnet', offline())).rejects.toThrow(NO_CONNECTION)
  })

  it("asks mainnet with the wallet's passkey when there is one, and testnet nothing", async () => {
    const yes = answer(200, { network: 'mainnet', recipient: { address: WALLET, ok: true } })
    await expect(checkDeliveryRecipient(WALLET, 'mainnet', yes, POINT)).resolves.toEqual({ ok: true })
    await expect(checkDeliveryRecipient(WALLET, 'mainnet', yes, null)).resolves.toEqual({ ok: true })
    expect(yes.mock.calls.map(([url, init]) => [url, bodyOf(init)])).toEqual([
      [MAINNET_ROUTE, { action: 'check-recipient', recipient: WALLET, walletKey: POINT }],
      [MAINNET_ROUTE, { action: 'check-recipient', recipient: WALLET }],
    ])
    const testnet = answer(200, {})
    await expect(checkDeliveryRecipient(WALLET, 'testnet', testnet, POINT)).resolves.toEqual({ ok: true })
    expect(testnet).not.toHaveBeenCalled()
  })
})

describe('setting the wallet up', () => {
  const answer = (status: number, body: unknown) =>
    jest.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(body), { status }))

  it("asks Veil's server with the passkey in the body, and is ready when the server says so", async () => {
    const made = { status: 'ready', address: WALLET, created: true, hash: 'cd', feeXlm: 0.08 }
    const fetchImpl = answer(200, made)
    await expect(setUpWallet(WALLET, POINT, fetchImpl)).resolves.toEqual({ address: WALLET, created: true, hash: 'cd', feeXlm: 0.08 })
    const [url, init] = fetchImpl.mock.calls[0]
    expect([url, init?.method]).toEqual([MAINNET_ROUTE, 'POST'])
    expect(bodyOf(init)).toEqual({ action: 'set-up-wallet', walletKey: POINT })
    const there = answer(200, { status: 'ready', address: WALLET, created: false })
    await expect(setUpWallet(WALLET, POINT, there)).resolves.toMatchObject({ address: WALLET, created: false })
  })

  // Breaks: the page goes on to burn for a wallet that is not the one that was set up, or was not set up at all.
  it.each([
    ['another wallet', { status: 'ready', address: WALLET.replace('CDS2', 'CDS3'), created: true }],
    ['something it does not know', { status: 'waiting', address: WALLET }],
    ['nothing', {}],
  ])('is not ready when the server answers about %s', async (_case, body) => {
    await expect(setUpWallet(WALLET, POINT, answer(200, body))).rejects.toThrow('Veil could not set your wallet up.')
  })

  it("says the server's reason when it refuses, and plainly when it cannot be reached", async () => {
    const error = 'Veil is not setting up new wallets on Stellar mainnet right now. Try again later.'
    const refused = setUpWallet(WALLET, POINT, answer(503, { error, code: 'setup-closed' }))
    await expect(refused).rejects.toMatchObject({ message: error, status: 503, code: 'setup-closed' })
    await expect(setUpWallet(WALLET, POINT, offline())).rejects.toThrow('Veil could not set your wallet up. Check your connection and try again.')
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

  it('says what the person is asked, in turn, while it moves to a chain it does not know', async () => {
    const asks: (string | null)[] = []
    await switchToChain(chainWallet([]).provider, polygon, { onAsk: (ask) => asks.push(ask && ask.what) })
    expect(asks).toEqual([
      'approve the switch to Polygon Amoy', null,
      'let it add Polygon Amoy', null,
      'approve the switch to Polygon Amoy', null,
    ])
  })

  it('that gives no account is taken for locked', async () => {
    await expect(connectEvm({ request: async () => [] })).rejects.toMatchObject({ code: 4100 })
    await expect(connectEvm({ request: async () => [FROM] })).resolves.toBe(FROM)
  })

  // Breaks: a balance read on another chain, where this address is another token or none, is shown as this one's.
  it('shows what it holds only while it is on the chain asked about', async () => {
    const holding = (chainId: number): Eip1193 => ({
      request: async ({ method }) => (method === 'eth_chainId' ? '0x' + chainId.toString(16) : '0x4c4b40'),
    })
    await expect(usdcToShow(holding(BASE_SEPOLIA.chainId), BASE_SEPOLIA, FROM)).resolves.toBe(5_000_000n)
    await expect(usdcToShow(holding(1), BASE_SEPOLIA, FROM)).resolves.toBe('elsewhere')
    await expect(usdcToShow({ request: async () => { throw new Error('offline') } }, BASE_SEPOLIA, FROM)).resolves.toBeNull()
  })

})

describe('asking Veil to deliver', () => {
  const answer = (status: number, body: unknown) => jest.fn(async () => new Response(JSON.stringify(body), { status }))

  it('reads waiting, delivered and refused', async () => {
    await expect(askDelivery(6, '0xab', 'testnet', answer(202, { status: 'waiting', detail: 'Circle has not attested it yet.' }))).resolves.toEqual({
      status: 'waiting',
      detail: 'Circle has not attested it yet.',
    })
    const delivered = { status: 'delivered', hash: 'abc', recipient: WALLET, amount: '2', feeXlm: 0.05 }
    await expect(askDelivery(6, '0xab', 'testnet', answer(200, delivered))).resolves.toEqual(delivered)
    await expect(askDelivery(6, '0xab', 'testnet', answer(422, { error: 'This transfer is not going to Stellar.' }))).rejects.toThrow(
      'This transfer is not going to Stellar.',
    )
  })

  it('asks the route testnet always used, and the mainnet one with the same question', async () => {
    const fetchImpl = jest.fn(async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify({ status: 'waiting', detail: 'x' }), { status: 202 }),
    )
    await askDelivery(6, '0xab', 'testnet', fetchImpl)
    await askDelivery(6, '0xab', 'mainnet', fetchImpl)
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual(['/api/cctp/deliver', '/api/cctp/deliver?network=mainnet'])
    for (const [, init] of fetchImpl.mock.calls) {
      expect(init?.method).toBe('POST')
      expect(JSON.parse(String(init?.body))).toEqual({ sourceDomain: 6, transactionHash: '0xab' })
    }
  })

  it('says why mainnet refused, so the page can tell a lasting refusal from a passing one', async () => {
    const reason = 'This address is not a Veil wallet, so on mainnet Veil does not deliver to it.'
    const lasting = answer(422, { error: reason, code: 'recipient-refused' })
    const refused = await askDelivery(6, '0xab', 'mainnet', lasting).catch((e: unknown) => e)
    expect(refused).toBeInstanceOf(DeliveryRefused)
    expect(refused).toMatchObject({ message: reason, status: 422, code: 'recipient-refused' })
    const unreachable = answer(502, { error: 'The network could not be reached. Try again.' })
    const passing = await askDelivery(6, '0xab', 'mainnet', unreachable).catch((e: unknown) => e)
    expect(passing).toMatchObject({ status: 502, code: undefined, retryAt: undefined, setup: false })
  })

  // Breaks: the page cannot say when to come back, or that the wallet only has to be set up.
  it('says when Veil will try again, and whether the wallet can be set up', async () => {
    const retryAt = '2026-12-22T13:00:00.000Z'
    const failed = answer(409, { error: 'It failed on Stellar.', code: 'delivery-failed', retryAt })
    await expect(askDelivery(6, '0xab', 'mainnet', failed)).rejects.toMatchObject({ code: 'delivery-failed', retryAt: new Date(retryAt) })
    const nonsense = answer(409, { error: 'It failed on Stellar.', code: 'delivery-failed', retryAt: 'soon' })
    await expect(askDelivery(6, '0xab', 'mainnet', nonsense)).rejects.toMatchObject({ retryAt: undefined })
    const notThere = answer(422, { error: 'Not set up yet.', code: 'recipient-refused', recipient: WALLET, setup: true })
    await expect(askDelivery(6, '0xab', 'mainnet', notThere)).rejects.toMatchObject({ recipient: WALLET, setup: true })
  })

  it('asks the mainnet route while waiting for a mainnet transfer', async () => {
    const fetchImpl = jest.fn(async (_url: string) =>
      new Response(JSON.stringify({ status: 'already-delivered', recipient: WALLET, amount: '2' }), { status: 200 }),
    )
    const done = await waitForDelivery(WALLET, ASKED, () => undefined, { fetchImpl, network: 'mainnet' })
    expect(done?.status).toBe('already-delivered')
    expect(fetchImpl).toHaveBeenCalledWith('/api/cctp/deliver?network=mainnet', expect.anything())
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

  it("sends the wallet's passkey with each mainnet question, in the body, and none on testnet", async () => {
    const fetchImpl = jest.fn(async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify({ status: 'waiting', detail: 'x' }), { status: 202 }),
    )
    await askDelivery(6, '0xab', 'mainnet', fetchImpl, POINT)
    await askDelivery(6, '0xab', 'testnet', fetchImpl, POINT)
    await askDelivery(6, '0xab', 'mainnet', fetchImpl, null)
    const question = { sourceDomain: 6, transactionHash: '0xab' }
    expect(fetchImpl.mock.calls.map(([url, init]) => [url, bodyOf(init)])).toEqual([
      [MAINNET_ROUTE, { ...question, walletKey: POINT }],
      ['/api/cctp/deliver', question],
      [MAINNET_ROUTE, question],
    ])
    const delivered = jest.fn(async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify({ status: 'already-delivered', recipient: WALLET, amount: '2' }), { status: 200 }),
    )
    await waitForDelivery(WALLET, ASKED, () => undefined, { fetchImpl: delivered, network: 'mainnet', walletKey: POINT })
    const [url, init] = delivered.mock.calls[0]
    expect(url).toBe(MAINNET_ROUTE)
    // With the wallet it is the passkey of, as a transfer to its spending account is delivered only for it.
    expect(bodyOf(init)).toEqual({ sourceDomain: ASKED.domain, transactionHash: ASKED.hash, wallet: WALLET, walletKey: POINT })
  })
})

describe('waiting for a mainnet delivery', () => {
  /** Veil's server, answering each question with the next of `replies`: a number is a refusal with that status. */
  const inTurn = (...replies: (number | 'waiting' | 'delivered')[]) =>
    jest.fn(async (_url: string) => {
      const next = replies.shift()
      if (next === 'waiting') return new Response(JSON.stringify({ status: 'waiting', detail: 'Circle has not attested it yet.' }), { status: 202 })
      if (next === 'delivered') {
        return new Response(JSON.stringify({ status: 'already-delivered', recipient: WALLET, amount: '2' }), { status: 200 })
      }
      return new Response(JSON.stringify({ error: 'Not just now.' }), { status: next })
    })

  // Breaks: one busy moment on Veil's server ends the wait, and the person is told it failed while it is on its way.
  it('asks again when the server cannot answer just now, waiting longer each time, and from the start after an answer', async () => {
    const slept: number[] = []
    const seen: string[] = []
    const fetchImpl = inTurn(503, 502, 429, 504, 503, 'waiting', 502, 'delivered')
    const done = await waitForDelivery(WALLET, ASKED, (d) => seen.push(d), {
      fetchImpl,
      network: 'mainnet',
      intervalMs: 4_000,
      sleep: async (ms) => {
        slept.push(ms)
      },
    })
    expect(done?.status).toBe('already-delivered')
    expect(fetchImpl).toHaveBeenCalledTimes(8)
    expect(slept).toEqual([5_000, 10_000, 20_000, 30_000, 30_000, 4_000, 5_000])
    expect(seen).toEqual([
      'Veil could not get an answer just now. It will ask again in 5 seconds.',
      'Veil could not get an answer just now. It will ask again in 10 seconds.',
      'Veil could not get an answer just now. It will ask again in 20 seconds.',
      'Veil could not get an answer just now. It will ask again in 30 seconds.',
      'Veil could not get an answer just now. It will ask again in 30 seconds.',
      'Circle has not attested it yet.',
      'Veil could not get an answer just now. It will ask again in 5 seconds.',
    ])
  })

  // Breaks: a person whose USDC has just left is told that their transfer was refused.
  it('goes on, saying why, when the chain it came from is closed meanwhile', async () => {
    const error = 'Veil is not delivering from Ethereum right now.'
    const answers = [
      new Response(JSON.stringify({ error, code: 'chain-closed' }), { status: 503 }),
      new Response(JSON.stringify({ status: 'already-delivered', recipient: WALLET, amount: '2' }), { status: 200 }),
    ]
    const seen: string[] = []
    const done = await waitForDelivery(WALLET, ASKED, (d) => seen.push(d), {
      fetchImpl: async () => answers.shift()!,
      network: 'mainnet',
      sleep: noSleep,
    })
    expect(done?.status).toBe('already-delivered')
    expect(seen).toEqual([`${error} It will ask again in 5 seconds.`])
  })

  it('stops asking once its time is up, which is not an error', async () => {
    let clock = 0
    const fetchImpl = inTurn(...Array<number>(10).fill(502))
    const wait = waitForDelivery(WALLET, ASKED, () => undefined, {
      fetchImpl,
      network: 'mainnet',
      timeoutMs: 60_000,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms
      },
    })
    await expect(wait).resolves.toBeNull()
    // Asked at 0, 5, 15, 35 and 65 seconds: the last after its minute was up.
    expect(fetchImpl).toHaveBeenCalledTimes(5)
  })

  it('stops while it waits to ask again, as soon as it is told to', async () => {
    const stop = new AbortController()
    const fetchImpl = inTurn(503, 503)
    // The real pause of five seconds: the test would time out if it were sat through.
    const wait = waitForDelivery(WALLET, ASKED, () => setTimeout(() => stop.abort(), 10), { fetchImpl, network: 'mainnet', signal: stop.signal })
    await expect(wait).resolves.toBeNull()
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  }, 2000)

  // Breaks: the page would ask about a transfer Veil will not deliver for as long as it stays open.
  it.each([
    ['refused', 422, 'recipient-refused'],
    ['failed on Stellar', 409, 'delivery-failed'],
    ['failed on Stellar twice', 409, 'delivery-failed-twice'],
    ['below the minimum', 422, 'below-minimum'],
  ])('stops at once when the transfer was %s', async (_case, status, code) => {
    const fetchImpl = jest.fn(async (_url: string) => new Response(JSON.stringify({ error: 'No.', code }), { status }))
    const sleep = jest.fn(async () => undefined)
    const wait = waitForDelivery(WALLET, ASKED, () => undefined, { fetchImpl, network: 'mainnet', sleep })
    await expect(wait).rejects.toMatchObject({ message: 'No.', status, code })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(sleep).not.toHaveBeenCalled()
  })

  // Breaks: several people waiting behind one address are shown an error, with their transfers on the way.
  it('goes on while Veil is busy, on testnet too', async () => {
    const answers = [
      new Response(JSON.stringify({ error: 'Veil is busy just now. Try again in a few seconds.', code: 'busy' }), { status: 503 }),
      new Response(JSON.stringify({ status: 'already-delivered', recipient: WALLET, amount: '2' }), { status: 200 }),
    ]
    const slept: number[] = []
    const done = await waitForDelivery(WALLET, ASKED, () => undefined, {
      fetchImpl: async () => answers.shift()!,
      sleep: async (ms) => {
        slept.push(ms)
      },
    })
    expect(done?.status).toBe('already-delivered')
    expect(slept).toEqual([5_000])
  })

  it.each([429, 502, 503, 504])('on testnet still stops at once on %i, as it always has', async (status) => {
    const fetchImpl = inTurn(status, 'delivered')
    const sleep = jest.fn(async () => undefined)
    await expect(waitForDelivery(WALLET, ASKED, () => undefined, { fetchImpl, sleep })).rejects.toMatchObject({ status })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(sleep).not.toHaveBeenCalled()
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

  describe('on mainnet', () => {
    const usdc = (more: object = {}) => ({
      asset_code: 'USDC', asset_issuer: ISSUER, balance: '0.0000000', limit: '922337203685.4775807',
      buying_liabilities: '0.0000000', is_authorized: true, ...more,
    })
    const onMainnet = (fetchImpl: ReturnType<typeof horizon>, spending: string | null = SPENDING) =>
      depositRecipient({ spending, wallet: WALLET, horizonUrl: 'https://horizon.stellar.org', usdcIssuer: ISSUER, fetchImpl, network: 'mainnet' })

    // Breaks: USDC waits in the wallet contract while the account Send, Swap and Pay use could have taken it.
    it('is the spending account when it may hold 100 more of this USDC', async () => {
      const spending = { address: SPENDING, kind: 'spending' }
      await expect(onMainnet(horizon(200, [{ asset_type: 'native' }, usdc()]))).resolves.toEqual(spending)
      await expect(onMainnet(horizon(200, [usdc({ balance: '400', limit: '1000', buying_liabilities: '500' })]))).resolves.toEqual(spending)
    })

    // Breaks: Circle's forwarder cannot pay the account, and the transfer waits undelivered.
    it.each([
      ['is not on Stellar', 404, [], 'no-account'],
      ['has no USDC', 200, [{ asset_type: 'native' }], 'usdc-off'],
      ["takes another issuer's USDC only", 200, [usdc({ asset_issuer: 'GBBD47IF' })], 'usdc-off'],
      ['is not fully authorised', 200, [usdc({ is_authorized: false, is_authorized_to_maintain_liabilities: true })], 'usdc-blocked'],
      ['has less room than that', 200, [usdc({ balance: '400', limit: '1000', buying_liabilities: '500.0000001' })], 'usdc-full'],
    ])('is the wallet address, and says why, when the spending account %s', async (_case, status, balances, needs) => {
      await expect(onMainnet(horizon(status as number, balances as unknown[]))).resolves.toEqual({ address: WALLET, kind: 'wallet', needs })
    })

    it('is the wallet address, with nothing to say of it, without a spending account or an answer', async () => {
      const wallet = { address: WALLET, kind: 'wallet' }
      const asked = horizon(200, [usdc()])
      await expect(onMainnet(asked, null)).resolves.toEqual(wallet)
      expect(asked).not.toHaveBeenCalled()
      await expect(onMainnet(horizon(503))).resolves.toEqual(wallet)
      await expect(onMainnet(horizon(200, [usdc({ balance: undefined })]))).resolves.toEqual(wallet)
    })
  })
})

describe("this server's delivery", () => {
  it('reads the fee payer and the Fast fee, from the route testnet always used', async () => {
    const info = { relayer: 'GBUJ', network: 'testnet', sources: [{ name: 'Base Sepolia', domain: 6, fastFeeBps: 1.3 }] }
    const fetchImpl = jest.fn(async (_url: string) => new Response(JSON.stringify(info)))
    await expect(fetchDeliveryInfo('testnet', fetchImpl)).resolves.toEqual(info)
    expect(fetchImpl).toHaveBeenCalledWith('/api/cctp/deliver', expect.anything())
  })

  it('is off when the server says so', async () => {
    await expect(fetchDeliveryInfo('testnet', jest.fn(async () => new Response('{}', { status: 503 })))).resolves.toBeNull()
  })

  it("asks for mainnet's, and is off when the answer is about another network", async () => {
    const info = { relayer: 'GBUJ', network: 'mainnet', sources: [{ name: 'Base', domain: 6, fastFeeBps: 1.3 }] }
    const fetchImpl = jest.fn(async (_url: string) => new Response(JSON.stringify(info)))
    await expect(fetchDeliveryInfo('mainnet', fetchImpl)).resolves.toEqual(info)
    expect(fetchImpl).toHaveBeenCalledWith('/api/cctp/deliver?network=mainnet', expect.anything())
    // A server that does not know ?network= answers for testnet, and mainnet stays closed.
    const older = jest.fn(async () => new Response(JSON.stringify({ ...info, network: 'testnet' })))
    await expect(fetchDeliveryInfo('mainnet', older)).resolves.toBeNull()
  })

  // Breaks: a dropped connection tells the person that Veil has closed deposits, with their transfer still on its way.
  const notAnswered: [string, () => Promise<Response>][] = [
    ['cannot be reached', async () => offline()('')],
    ['cannot read the network', async () => new Response('{"error":"The network could not be reached. Try again."}', { status: 502 })],
    ['is busy', async () => new Response('{"error":"Veil is busy just now.","code":"busy"}', { status: 503 })],
    ['fails without a word', async () => new Response('<html>', { status: 503 })],
    ['is hidden behind a sign-in page', async () => new Response('<html>', { status: 200 })],
  ]
  it.each(notAnswered)('is not known on mainnet when the server %s, and is off on testnet, as before', async (_case, fetchImpl) => {
    await expect(fetchDeliveryInfo('mainnet', fetchImpl)).rejects.toBeInstanceOf(DeliveryUnreachable)
    await expect(fetchDeliveryInfo('testnet', fetchImpl)).resolves.toBeNull()
  })

  it('is closed on mainnet when the server says closed', async () => {
    const closed = jest.fn(async () => new Response(JSON.stringify({ error: 'Not here.', network: 'mainnet', code: 'closed' }), { status: 503 }))
    await expect(fetchDeliveryInfo('mainnet', closed)).resolves.toBeNull()
  })

  it('offers the chains the server lists, in the order Veil shows them, and no others', () => {
    const source = (name: string, domain: number) => ({ name, domain, fastFeeBps: null })
    const info = { relayer: 'GBUJ', network: 'mainnet' as const, sources: [source('Arbitrum', 3), source('Base', 6), source('New', 99)] }
    expect(offeredChains(info).map((chain) => chain.name)).toEqual(['Base', 'Arbitrum'])
    expect(offeredChains({ ...info, network: 'testnet' }).map((chain) => chain.name)).toEqual(['Base Sepolia', 'Arbitrum Sepolia'])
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
  const burnWith = (hash: string, receipt: () => unknown = () => ({ status: '0x1' }), chain = BASE_SEPOLIA): Eip1193 => ({
    request: async ({ method }) => {
      if (method === 'eth_chainId') return '0x' + chain.chainId.toString(16)
      if (method === 'eth_accounts') return [FROM]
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
    await send(burnWith(FIRST.hash, undefined, LINEA), LINEA)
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
    await send(burnWith(FIRST.hash, undefined, LINEA), LINEA)
    await expect(send(burnWith(SECOND.hash, () => ({ status: '0x0' })))).rejects.toThrow('failed on Base Sepolia')
    expect(unfinishedTransfers(WALLET)).toEqual([FIRST])
  })

  describe('stopping while the EVM wallet waits for the person', () => {
    const settle = async () => {
      for (let i = 0; i < 20; i += 1) await Promise.resolve()
    }
    /** An EVM wallet that holds each transaction until the test answers, with Circle allowed `allowance`. */
    const waitingWallet = (allowance: bigint, receipt: () => unknown = () => ({ status: '0x1' })) => {
      const asked: { to: string; answer: (hash: string) => void; refuse: () => void }[] = []
      const provider: Eip1193 = {
        request: async ({ method, params }) => {
          if (method === 'eth_chainId') return '0x' + BASE_SEPOLIA.chainId.toString(16)
          if (method === 'eth_accounts') return [FROM]
          if (method === 'eth_call') return '0x' + allowance.toString(16).padStart(64, '0')
          if (method !== 'eth_sendTransaction') return receipt()
          return new Promise((answer, reject) => {
            const refuse = () => reject(Object.assign(new Error('User rejected the request.'), { code: 4001 }))
            asked.push({ to: (params as { to: string }[])[0].to, answer, refuse })
          })
        },
      }
      return { provider, asked }
    }
    /** Send, and stop as soon as the EVM wallet waits for `kind`. */
    const sendAndStop = async (provider: Eip1193, kind: Ask['kind']) => {
      const stop = new AbortController()
      const onLeft = jest.fn()
      const sending = sendDeposit({
        provider, chain: BASE_SEPOLIA, from: FROM, wallet: WALLET, recipient: WALLET, amount: 1_000_000n, feeBps: null,
        onStep: () => undefined, sleep: noSleep, onLeft,
        attention: { signal: stop.signal, onAsk: (ask) => { if (ask?.kind === kind) queueMicrotask(() => stop.abort()) } },
      })
      const ended = await sending.catch((e: unknown) => e)
      expect(ended).toBeInstanceOf(Stopped)
      expect((ended as Stopped).ask?.kind).toBe(kind)
      return onLeft
    }

    // Breaks: the approval is confirmed later, and the wallet is then asked for a burn nobody is waiting for.
    it('asks nothing more when the approval is confirmed after that', async () => {
      const { provider, asked } = waitingWallet(0n)
      const onLeft = await sendAndStop(provider, 'approve')
      asked[0].answer(burnHash('cc'))
      await settle()
      expect(asked.map((a) => a.to)).toEqual([BASE_SEPOLIA.usdc])
      expect(onLeft.mock.calls).toEqual([['approving', burnHash('cc')]])
      expect(unfinishedTransfers(WALLET)).toEqual([])
    })

    it('says so when the approval is refused after that', async () => {
      const { provider, asked } = waitingWallet(0n)
      const onLeft = await sendAndStop(provider, 'approve')
      asked[0].refuse()
      await settle()
      expect(onLeft.mock.calls).toEqual([['approving', null]])
    })

    // Breaks: a transfer confirmed after the person stopped waiting is sent, and nothing here says so.
    it('keeps a burn that is confirmed after that, and asks for it once', async () => {
      const { provider, asked } = waitingWallet(10n ** 12n)
      const onLeft = await sendAndStop(provider, 'send')
      expect(unfinishedTransfers(WALLET)).toEqual([])
      asked[0].answer(SECOND.hash)
      await settle()
      expect(asked).toHaveLength(1)
      expect(unfinishedTransfers(WALLET)).toEqual([SECOND])
      expect(onLeft.mock.calls).toEqual([['burning', SECOND.hash]])
    })

    it('keeps nothing of a burn that then fails on its chain, or is refused', async () => {
      const failing = waitingWallet(10n ** 12n, () => ({ status: '0x0' }))
      const onLeft = await sendAndStop(failing.provider, 'send')
      failing.asked[0].answer(SECOND.hash)
      await settle()
      expect(unfinishedTransfers(WALLET)).toEqual([])
      expect(onLeft.mock.calls).toEqual([['burning', SECOND.hash], ['burning', SECOND.hash]])

      const refused = waitingWallet(10n ** 12n)
      const heard = await sendAndStop(refused.provider, 'send')
      refused.asked[0].refuse()
      await settle()
      expect(unfinishedTransfers(WALLET)).toEqual([])
      expect(heard.mock.calls).toEqual([['burning', null]])
    })
  })

  // Breaks: one receipt the wallet never answers holds the page for ever, or is taken for a failed transfer.
  it('goes on looking when the wallet does not answer about the receipt, for three minutes at most', async () => {
    jest.useFakeTimers()
    try {
      let looks = 0
      const slow = burnWith(SECOND.hash, () => {
        looks += 1
        return looks === 1 ? new Promise(() => undefined) : { status: '0x1' }
      })
      const sent = send(slow)
      await jest.advanceTimersByTimeAsync(READ_MS)
      await expect(sent).resolves.toBe(SECOND.hash)
      expect(looks).toBe(2)

      const never = send(burnWith(FIRST.hash, () => new Promise(() => undefined)))
      const ended = expect(never).rejects.toThrow('The transaction was not confirmed on Base Sepolia in time.')
      await jest.advanceTimersByTimeAsync(180_000)
      await ended
      expect(unfinishedTransfers(WALLET)).toContainEqual({ domain: BASE_SEPOLIA.domain, hash: FIRST.hash })
    } finally {
      jest.useRealTimers()
    }
  })

  it('belongs to the wallet that sent it, and goes with it', async () => {
    await send(burnWith(FIRST.hash, undefined, LINEA), LINEA)
    expect(unfinishedTransfers(OTHER_WALLET)).toEqual([])
    stored.unrelated = 'kept'
    forgetAllUnfinished()
    expect(Object.keys(stored)).toEqual(['unrelated'])
  })

  it('is ignored when what was stored is not one', async () => {
    await send(burnWith(FIRST.hash, undefined, LINEA), LINEA)
    const [key] = Object.keys(stored)
    for (const bad of ['{', '{}', 'null', '[null]', '[{"domain":6}]', '[{"domain":6,"hash":"0x12"}]', '[{"domain":"6","hash":"' + FIRST.hash + '"}]']) {
      stored[key] = bad
      expect(unfinishedTransfers(WALLET)).toEqual([])
    }
  })
})
