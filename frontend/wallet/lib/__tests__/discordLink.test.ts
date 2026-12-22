/**
 * @jest-environment node
 *
 * The web half of Discord linking. The signed text must match the backend's
 * and the phone's character for character, and the passkey must only ever be
 * asked to sign the hash of that text.
 */
import { createHash } from 'crypto'

import { Keypair } from '@stellar/stellar-sdk'

const store = new Map<string, string>()
const storage = { getItem: (key: string) => store.get(key) ?? null }
jest.mock('../walletStorage', () => ({ walletLocal: storage, walletSession: storage }))
jest.mock('../network', () => ({ getNetworkName: () => 'mainnet' }))

const mockEnsure = jest.fn()
const mockMode = jest.fn()
jest.mock('../feePayer', () => ({
  ensureFeePayer: () => mockEnsure(),
  getFeePayerMode: () => mockMode(),
  peekFeePayerSecret: () => store.get('veil_signer_secret') ?? null,
}))

const mockSign = jest.fn()
jest.mock('../passkeySigner', () => ({ buildSignAuthEntry: () => mockSign }))

import {
  getLinkableAccounts,
  linkChallenge,
  linkDiscord,
  linkStatement,
  linkScreen,
  normalizeLinkCode,
  unlockSpending,
} from '../discordLink'

const WALLET = 'C_TEST_WALLET_ADDRESS'
const spendingKey = Keypair.random()
const info = { code: 'ABCD2345', discordUserId: 'TEST_DISCORD_USER_ID', discordUsername: 'test-user' }
const fetchMock = jest.fn()

beforeEach(() => {
  store.clear()
  jest.clearAllMocks()
  mockMode.mockReturnValue('prf-raw')
  process.env.NEXT_PUBLIC_WRAITH_URL = 'https://wraith.test/'
  ;(globalThis as { fetch: unknown }).fetch = fetchMock
  fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ linked: true, roles: ['Veil Wallet'] }) })
  mockSign.mockResolvedValue({
    publicKey: new Uint8Array(65).fill(4),
    authData: new Uint8Array([1, 2, 3]),
    clientDataJSON: new Uint8Array([4, 5]),
    signature: new Uint8Array(64).fill(9),
  })
})

it('builds the same statement as the backend and the phone', () => {
  const fields = { code: 'ABCD2345', discordUserId: 'TEST_DISCORD_USER_ID', wallet: WALLET, spending: null }
  expect(linkStatement(fields)).toBe(
    'veil-discord-link:v1\ncode=ABCD2345\ndiscord=TEST_DISCORD_USER_ID\n' +
      'wallet=C_TEST_WALLET_ADDRESS\nspending=',
  )
  const expected = createHash('sha256').update(linkStatement(fields), 'utf8').digest()
  expect(Buffer.from(linkChallenge(fields)).equals(expected)).toBe(true)
})

describe('Discord link screen selection', () => {
  const wallet = { wallet: WALLET, spending: null, spendingLocked: false }
  const codeInfo = { code: 'ABCD2345', discordUserId: 'TEST_DISCORD_USER_ID', discordUsername: 'test-user' }
  const linked = { roles: [], incomplete: false, inServer: true }

  it('shows loading before accounts are available', () => {
    expect(linkScreen({ accounts: undefined, result: null, info: null, onMainnet: true })).toBe('loading')
  })

  it('shows success after linking', () => {
    expect(linkScreen({ accounts: wallet, result: linked, info: codeInfo, onMainnet: true })).toBe('success')
  })

  it('shows the no-wallet screen when there are no linkable accounts', () => {
    expect(linkScreen({
      accounts: { wallet: null, spending: null, spendingLocked: false },
      result: null,
      info: null,
      onMainnet: true,
    })).toBe('no-wallet')
  })

  it('shows the wrong-network screen before confirmation', () => {
    expect(linkScreen({ accounts: wallet, result: null, info: codeInfo, onMainnet: false })).toBe('wrong-network')
  })

  it('shows confirmation when a code is loaded on mainnet', () => {
    expect(linkScreen({ accounts: wallet, result: null, info: codeInfo, onMainnet: true })).toBe('confirm')
  })

  it('shows the code form when no code is loaded', () => {
    expect(linkScreen({ accounts: wallet, result: null, info: null, onMainnet: true })).toBe('code')
  })
})

it('reads a code the way a person types it', () => {
  expect(normalizeLinkCode('abcd-2345')).toBe('ABCD2345')
  expect(normalizeLinkCode('ABCD0123')).toBeNull()
})

describe('what this browser can link', () => {
  it('offers the wallet only when its passkey is here', () => {
    store.set('invisible_wallet_address', WALLET)
    store.set('veil_signer_secret', spendingKey.secret())
    expect(getLinkableAccounts()).toEqual({ wallet: null, spending: spendingKey.publicKey(), spendingLocked: false })

    store.set('invisible_wallet_key_id', 'abc')
    store.set('invisible_wallet_public_key', '04')
    expect(getLinkableAccounts()).toEqual({ wallet: WALLET, spending: spendingKey.publicKey(), spendingLocked: false })
  })

  it('offers nothing in a browser with no wallet', () => {
    expect(getLinkableAccounts()).toEqual({ wallet: null, spending: null, spendingLocked: false })
  })

  // The case that cost a real member their Name Holder and Veil-ian roles: a
  // tab opened from Discord does not have the spending key, because it is kept
  // per tab and rebuilt from the passkey.
  it('says the spending account is locked when its key is not in this tab', () => {
    store.set('invisible_wallet_address', WALLET)
    store.set('invisible_wallet_key_id', 'abc')
    store.set('invisible_wallet_public_key', '04')
    expect(getLinkableAccounts()).toEqual({ wallet: WALLET, spending: null, spendingLocked: true })
  })

  it('does not offer to unlock a spending account the wallet never had', () => {
    store.set('invisible_wallet_address', WALLET)
    store.set('invisible_wallet_key_id', 'abc')
    store.set('invisible_wallet_public_key', '04')
    mockMode.mockReturnValue(null)
    expect(getLinkableAccounts().spendingLocked).toBe(false)
  })
})

describe('unlocking the spending account', () => {
  const locked = { wallet: WALLET, spending: null, spendingLocked: true }

  it('rebuilds the key from the passkey and adds the account', async () => {
    mockEnsure.mockResolvedValue(spendingKey)
    expect(await unlockSpending(locked)).toEqual({
      wallet: WALLET,
      spending: spendingKey.publicKey(),
      spendingLocked: false,
    })
  })

  it('leaves the wallet linkable on its own when the key cannot be rebuilt', async () => {
    mockEnsure.mockRejectedValue(new Error('prompt dismissed'))
    expect(await unlockSpending(locked)).toEqual(locked)
    mockEnsure.mockResolvedValue(null)
    expect(await unlockSpending(locked)).toEqual(locked)
  })

  it('does not prompt when there is nothing to unlock', async () => {
    const open = { wallet: WALLET, spending: spendingKey.publicKey(), spendingLocked: false }
    expect(await unlockSpending(open)).toBe(open)
    expect(mockEnsure).not.toHaveBeenCalled()
  })
})

describe('linking', () => {
  const accounts = { wallet: WALLET, spending: spendingKey.publicKey(), spendingLocked: false }
  beforeEach(() => store.set('veil_signer_secret', spendingKey.secret()))

  it('asks the passkey to sign the statement hash and nothing else', async () => {
    await linkDiscord(info, accounts)
    const expected = linkChallenge({ ...info, wallet: accounts.wallet, spending: accounts.spending })
    expect(mockSign).toHaveBeenCalledTimes(1)
    expect(Buffer.from(mockSign.mock.calls[0][0]).equals(Buffer.from(expected))).toBe(true)
  })

  it('sends a spending signature the backend can verify, and never the secret', async () => {
    const result = await linkDiscord(info, accounts)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://wraith.test/discord/link')
    const sent = JSON.parse(init.body)
    const challenge = Buffer.from(linkChallenge({ ...info, wallet: accounts.wallet, spending: accounts.spending }))
    expect(spendingKey.verify(challenge, Buffer.from(sent.spendingSignature, 'base64url'))).toBe(true)
    expect(init.body).not.toContain(spendingKey.secret())
    expect(result).toEqual({ roles: ['Veil Wallet'], incomplete: false, inServer: true })
  })

  it('sends nothing when the passkey prompt is dismissed', async () => {
    mockSign.mockResolvedValue(null)
    expect(await linkDiscord(info, accounts)).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("passes on the backend's own words when it refuses", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({ error: 'That passkey is not one of this wallet\'s keys.', code: 'not_a_signer' }),
    })
    await expect(linkDiscord(info, accounts)).rejects.toMatchObject({ code: 'not_a_signer' })
  })
})
