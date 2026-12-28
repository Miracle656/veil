/**
 * What a new passkey is made with. An authenticator keeps one resident passkey
 * for each rp.id and user.id, and refuses when it holds one of those it is told
 * of. The one below does exactly that, so a test sees which passkeys it has.
 */
import { InvisibleWalletCore, type StorageAdapter } from '../core'
import { NETWORKS, WALLET_KEYS, createNamespacedStorageAdapter } from '../network'
import { clearNetworkWalletKeys } from '../walletStorage'
import { webAuthnProvider } from '../webauthn'
import { InvisibleWallet } from '../vanilla'

jest.mock('../webauthn', () => ({ webAuthnProvider: { create: jest.fn(), authenticate: jest.fn() } }))

type Asked = { rpId: string; userId: Uint8Array; excludeCredentials?: { id: string; transports?: string[] }[] }
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex')

let held: Map<string, string>
let asked: Asked[]
let made: number
beforeEach(() => {
  held = new Map()
  asked = []
  made = 0
  ;(webAuthnProvider.create as jest.Mock).mockImplementation(async (options: Asked) => {
    asked.push(options)
    const ids = [...held.values()]
    if (options.excludeCredentials?.some(({ id }) => ids.includes(id))) {
      throw Object.assign(new Error('already registered'), { name: 'InvalidStateError' })
    }
    const credentialId = `passkey-${++made}`
    held.set(`${options.rpId} ${hex(options.userId)}`, credentialId)
    const publicKeyBytes = new Uint8Array(65).fill(made)
    publicKeyBytes[0] = 4
    return { credentialId, publicKeyBytes, attestationObject: new Uint8Array(), clientDataJSON: new Uint8Array() }
  })
})

const added = (credentialId: string) =>
  JSON.stringify({ version: 1, signers: [{ credentialId, publicKey: `04${'11'.repeat(64)}`, status: 'active', transports: ['usb'], addedAt: '2026-12-25T00:00:00Z' }] })
const roaming = (credentialId: string) =>
  JSON.stringify({ credentialId, publicKey: '04', authenticatorAttachment: 'cross-platform', transports: ['usb'] })

/** One device: a wallet for each network, in one storage. */
function device(deferring = false) {
  const kept = new Map<string, string>()
  const raw: StorageAdapter = {
    getItem: (k) => (deferring ? Promise.resolve(kept.get(k) ?? null) : kept.get(k) ?? null),
    setItem: (k, v) => void kept.set(k, v),
    removeItem: (k) => void kept.delete(k),
  }
  const on = (network: 'testnet' | 'mainnet') => {
    const other = network === 'mainnet' ? 'testnet' : 'mainnet'
    return new InvisibleWalletCore({
      factoryAddress: NETWORKS[network].factoryContractId,
      networkPassphrase: NETWORKS[network].networkPassphrase,
      rpcUrl: 'http://not.asked',
      rpId: 'wallet.example',
      storage: createNamespacedStorageAdapter(raw, () => network),
      otherWallets: [createNamespacedStorageAdapter(raw, () => other)],
    })
  }
  return { kept, raw, on }
}

describe('register()', () => {
  it('gives every passkey a number of its own, and keeps it with its wallet', async () => {
    const { kept, on } = device()
    await on('mainnet').register()
    const first = kept.get('invisible_wallet_user_id_mainnet')
    expect(first).toBe(hex(asked[0].userId))
    expect(asked[0].userId).toHaveLength(16)
    expect(kept.get('invisible_wallet_user_id')).toBeUndefined()

    // The passkey is not on this authenticator, so nothing is refused.
    held.clear()
    await on('testnet').register()
    expect(hex(asked[1].userId)).not.toBe(first)
    expect(kept.get('invisible_wallet_user_id')).toBe(hex(asked[1].userId))
    expect(kept.get('invisible_wallet_user_id_mainnet')).toBe(first)
  })

  it('takes a new number where an earlier one is stored', async () => {
    const { kept, on } = device()
    kept.set('invisible_wallet_user_id', 'ab'.repeat(16))
    held.set(`wallet.example ${'ab'.repeat(16)}`, 'earlier')
    await on('testnet').register()
    expect([...held.values()]).toEqual(['earlier', 'passkey-1'])
  })

  it('leaves the passkey of a wallet that was removed from this device', async () => {
    const { raw, kept, on } = device()
    await on('testnet').register()
    clearNetworkWalletKeys(raw, 'testnet')
    expect([...kept.keys()]).toEqual([])
    await on('testnet').register()
    expect([...held.values()]).toEqual(['passkey-1', 'passkey-2'])
  })

  it.each([['at once', false], ['later', true]])('names the passkeys that open the wallets of both networks, from a store that answers %s', async (_when, deferring) => {
    const { kept, on } = device(deferring)
    kept.set('invisible_wallet_key_id', 'test')
    kept.set('invisible_wallet_portable_signer', roaming('test-roaming'))
    kept.set('invisible_wallet_key_id_mainnet', 'main')
    kept.set('invisible_wallet_portable_signer_mainnet', roaming('main'))
    await on('testnet').register()
    expect(asked[0].excludeCredentials).toEqual([
      { id: 'test' },
      { id: 'test-roaming', transports: ['usb'] },
      { id: 'main', transports: ['usb'] },
    ])
  })

  it('makes a wallet where the other network’s came back with its words, also with passkeys added to that one', async () => {
    const { kept, on } = device()
    kept.set('invisible_wallet_key_id_mainnet', 'recovery')
    kept.set('invisible_wallet_portable_signer_mainnet', roaming('main-roaming'))
    kept.set('invisible_wallet_additional_signers_mainnet', added('main-added'))
    held.set('wallet.example 01', 'main-roaming').set('wallet.example 02', 'main-added')
    await expect(on('testnet').register()).resolves.toBeDefined()
    expect([...held.values()]).toEqual(['main-roaming', 'main-added', 'passkey-1'])
  })

  it('makes none where the other network’s passkey is, and changes nothing here', async () => {
    const { kept, on } = device()
    await on('mainnet').register()
    const before = new Map(kept)
    await expect(on('testnet').register()).rejects.toMatchObject({ name: 'InvalidStateError' })
    expect([...held.values()]).toEqual(['passkey-1'])
    expect(kept).toEqual(before)
  })
})

describe('registerAdditionalSigner()', () => {
  // The passkey is asked for once the wallet was found to have room for it.
  const add = (wallet: InvisibleWalletCore) => {
    Object.assign(wallet, { requireAddress: () => 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC', assertFreeSignerSlot: async () => undefined })
    return wallet.registerAdditionalSigner({ publicKey: 'G', signTransaction: async (x: string) => x } as never)
  }

  it('names the passkeys of this wallet, and adds one next to that of the other network’s wallet', async () => {
    const { kept, on } = device()
    await on('mainnet').register()
    kept.set('invisible_wallet_key_id', 'recovery')
    kept.set('invisible_wallet_public_key', '04')
    kept.set('invisible_wallet_additional_signers', added('test-added'))
    // The network cannot be reached, so it stops after the new passkey was made.
    await expect(add(on('testnet'))).rejects.not.toMatchObject({ name: 'InvalidStateError' })
    expect(asked[1].excludeCredentials).toEqual([{ id: 'recovery' }, { id: 'test-added', transports: ['usb'] }])
    expect(asked[1].userId).not.toEqual(asked[0].userId)
    expect([...held.values()]).toEqual(['passkey-1', 'passkey-2'])
  })
})

it('keeps the number apart for each network and clears it with the wallet', () => {
  expect(WALLET_KEYS).toContain('invisible_wallet_user_id')
})

describe('rotateSigner()', () => {
  it('still has the passkey that must approve the change', async () => {
    const { kept, on } = device()
    const wallet = on('testnet')
    await wallet.register()
    const before = new Map(kept)
    // The network cannot be reached, so it stops after the new passkey was made.
    await expect(wallet.rotateSigner({ publicKey: 'G', signTransaction: async (x: string) => x } as never)).rejects.toThrow()
    expect([...held.values()]).toEqual(['passkey-1', 'passkey-2'])
    expect(kept).toEqual(before)
  })
})

describe('the vanilla wallet', () => {
  it('gives two passkeys of one name a number each', async () => {
    localStorage.clear()
    const options: PublicKeyCredentialCreationOptions[] = []
    const point = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)])
    const create = jest.fn(async ({ publicKey }: CredentialCreationOptions) => {
      options.push(publicKey!)
      return { rawId: new Uint8Array([1, 2, 3]).buffer, response: { getPublicKey: () => point.buffer.slice(point.byteOffset, point.byteOffset + 65), getPublicKeyAlgorithm: () => -7 } }
    })
    Object.defineProperty(navigator, 'credentials', { value: { create }, configurable: true })
    const wallet = new InvisibleWallet({ factoryAddress: NETWORKS.testnet.factoryContractId, networkPassphrase: NETWORKS.testnet.networkPassphrase, rpcUrl: 'http://not.asked' })
    await wallet.register('Ada').catch(() => undefined)
    localStorage.setItem('invisible_wallet_credential_id', '010203')
    await wallet.register('Ada').catch(() => undefined)
    const numbers = options.map(({ user }) => hex(new Uint8Array(user.id as ArrayBuffer)))
    expect(numbers[0]).toHaveLength(32)
    expect(numbers[1]).not.toBe(numbers[0])
    expect(options.map(({ excludeCredentials }) => excludeCredentials)).toEqual([undefined, undefined])
  })
})
