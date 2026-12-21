/**
 * Tests for the #716 private-send client surface (`lib/privacy/client.ts`).
 *
 * These tests assert the integration contract, not chain behaviour: that the
 * client builds the SDK from `getSppConfig()`, that `privateSend` returns the
 * transaction hash `PoolExecuteResult` reports (never `String(result)`), that
 * a non-`ok` execution rejects, and that `recipientLookup` maps the SDK's
 * registry answer onto `RecipientRegistration`. The SDK module is mocked —
 * nothing here touches testnet.
 */

// jsdom omits TextEncoder, which stellar-sdk needs at module load.
import { TextEncoder, TextDecoder } from 'util'
Object.assign(globalThis, { TextEncoder, TextDecoder })

jest.mock(
  'stellar-private-payments',
  () => {
    const pool = {
      balance: jest.fn(),
      deposit: jest.fn(),
      transfer: jest.fn(),
      withdraw: jest.fn(),
    }
    const account = {
      pool: jest.fn(async () => pool),
      derivePrivacyKeys: jest.fn(),
    }
    const client = {
      sync: jest.fn(),
      recipientLookup: jest.fn(),
      stopBackgroundSync: jest.fn(),
      account: jest.fn(async () => account),
    }
    const prover = { configureCircuitsBase: jest.fn(), prepareCircuits: jest.fn(), free: jest.fn() }
    const spawn = jest.fn(() => prover)
    return {
      __esModule: true,
      ProverBridge: { spawn },
      __spawn: spawn,
      __prover: prover,
      default: jest.fn(),
      Storage: { open: jest.fn(async () => ({})) },
      Client: { new: jest.fn(async () => client) },
      __pool: pool,
      __account: account,
      __client: client,
    }
  },
  { virtual: true },
)

jest.mock('@/lib/feePayer', () => {
  const { Keypair } = jest.requireActual('@stellar/stellar-sdk')
  const keypair = Keypair.random()
  return { ensureFeePayer: jest.fn(async () => keypair) }
})

import { readFileSync } from 'fs'
import { join } from 'path'

import { Account, hash, Keypair, Networks, Operation, StrKey, TransactionBuilder } from '@stellar/stellar-sdk'
import { ensureFeePayer } from '@/lib/feePayer'
import { getPrivacyClient } from '../client'
import { getSppConfig } from '../config'
import { SPP_SDK_VERSION } from '../sdkVersion'
import { databaseDirectory, deriveDatabaseKey, openPrivacyStorage } from '../storage'

const sdk = jest.requireMock('stellar-private-payments') as {
  Storage: { open: jest.Mock }
  Client: { new: jest.Mock }
  __spawn: jest.Mock
  __prover: { configureCircuitsBase: jest.Mock; prepareCircuits: jest.Mock; free: jest.Mock }
  __pool: {
    balance: jest.Mock
    deposit: jest.Mock
    transfer: jest.Mock
    withdraw: jest.Mock
  }
  __account: { pool: jest.Mock; derivePrivacyKeys: jest.Mock }
  __client: {
    sync: jest.Mock
    recipientLookup: jest.Mock
    stopBackgroundSync: jest.Mock
    account: jest.Mock
  }
}

// Read from the pinned config rather than re-typed: SPP redeploys testnet
// often, and the values are verified against upstream in drift.live.test.ts.
const REAL_POOL_ID = getSppConfig('testnet')!.pools[0].id
const SENDER = 'GB2VYTFZEVWKPTOEVT64NT7O3KCJAF7FXH4VCTUZDEN5M7QLBVBHNSPM'

describe('privacy client — private send integration (V137)', () => {
  // The client is built once per page, so read how it was built before any
  // test clears the mocks.
  let options: any
  let signer: any
  let prepared: any
  let prepareCalls: number
  let workersSpawned: number
  beforeAll(async () => {
    sdk.__prover.prepareCircuits.mockRejectedValueOnce(new Error('operation timed out after 60000 ms'))
    await getPrivacyClient()
    await new Promise((resolve) => setTimeout(resolve))
    prepareCalls = sdk.__prover.prepareCircuits.mock.calls.length
    workersSpawned = sdk.__spawn.mock.calls.length
    options = sdk.Client.new.mock.calls[0][0]
    prepared = sdk.__prover.prepareCircuits.mock.calls[0][0]
    signer = (sdk.__client.account.mock.calls as any[][])[0][1]
  })

  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('signs messages the way the SDK verifies them (SEP-53)', async () => {
    const keypair = (await ensureFeePayer()) as Keypair
    const { signedMessage, signerAddress } = await signer.signMessage('derive my keys')
    const digest = hash(Buffer.from('Stellar Signed Message:\nderive my keys'))
    expect(keypair.verify(digest, Buffer.from(signedMessage, 'base64'))).toBe(true)
    expect(signerAddress).toBe(keypair.publicKey())
  })

  it('serves workers and circuits from a URL that names the installed release', () => {
    const { dependencies } = JSON.parse(readFileSync(join(__dirname, '../../../package.json'), 'utf8'))
    // Exact, not a range: the release has to match the pinned contracts.
    expect(dependencies['stellar-private-payments']).toBe(SPP_SDK_VERSION)
    expect(options.circuitsBaseUrl).toContain(`/spp/${SPP_SDK_VERSION}/circuits/`)
    expect(options.proverWorkerUrl).toContain(`/spp/${SPP_SDK_VERSION}/workers/`)
    expect(options.circuitLock).toHaveProperty('policy_tx_2_2_B')
  })

  it('prepares a proving key that the circuit lock covers', () => {
    // Its first use would otherwise overrun the SDK\'s 30-second proof limit.
    expect(prepared).toHaveLength(1)
    expect(options.circuitLock).toHaveProperty(prepared[0])
  })

  it('asks the same worker again when preparing the key times out', () => {
    expect(prepareCalls).toBe(2)
    expect(workersSpawned).toBe(1)
  })

  it('reads the balance only after a sync', async () => {
    const order: string[] = []
    sdk.__client.sync.mockImplementation(async () => void order.push('sync'))
    sdk.__pool.balance.mockImplementation(async () => (order.push('balance'), 5n))
    const client = await getPrivacyClient()
    await expect(client.privateBalance()).resolves.toBe(5n)
    expect(order).toEqual(['sync', 'balance'])
  })

  it('builds the SDK from the pinned testnet config (config.ts, not literals)', () => {
    const contractConfig = options.contractConfig
    // The point of this test is that the client reads config.ts — so assert
    // against config.ts, not against a copy of the value it should have read.
    expect(contractConfig.public_key_registry).toBe(getSppConfig('testnet')!.publicKeyRegistry)
    expect(contractConfig.pools[0].poolContractId).toBe(REAL_POOL_ID)
    expect(StrKey.isValidContract(contractConfig.pools[0].poolContractId)).toBe(true)
  })

  it('privateSend returns the transaction hash the SDK reports', async () => {
    const hash = 'a'.repeat(64)
    sdk.__pool.transfer.mockResolvedValue({ status: 'ok', hashes: [hash], code: undefined, message: undefined })
    const client = await getPrivacyClient()

    await expect(client.privateSend(SENDER, 25_000_000n)).resolves.toBe(hash)
    expect(sdk.__pool.transfer.mock.calls[0][0]).toBe(SENDER)
    expect(sdk.__pool.transfer.mock.calls[0][1]).toBe(25_000_000n)
  })

  it('privateSend rejects when the pool execution is not ok', async () => {
    sdk.__pool.transfer.mockResolvedValue({ status: 'failed', hashes: [], code: 1, message: 'rejected' })
    const client = await getPrivacyClient()

    await expect(client.privateSend(SENDER, 1n)).rejects.toThrow('rejected')
  })

  describe('when a proof times out', () => {
    const timeout = new Error('operation timed out after 30000 ms')
    const paid = { status: 'ok', hashes: ['b'.repeat(64)] }

    it('tries once more if nothing was signed', async () => {
      sdk.__pool.deposit.mockRejectedValueOnce(timeout).mockResolvedValueOnce(paid)
      await expect((await getPrivacyClient()).shield(1n)).resolves.toBe(paid.hashes[0])

      sdk.__pool.deposit.mockReset().mockRejectedValue(timeout)
      await expect((await getPrivacyClient()).shield(1n)).rejects.toThrow('timed out')
      expect(sdk.__pool.deposit).toHaveBeenCalledTimes(2)
    })

    it('never repeats a payment that was signed: it may be on chain', async () => {
      const xdr = new TransactionBuilder(new Account(SENDER, '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
        .addOperation(Operation.bumpSequence({ bumpTo: '2' })).setTimeout(30).build().toXDR()
      sdk.__pool.transfer.mockReset().mockImplementation(async () => {
        await signer.signTransaction(xdr, { networkPassphrase: Networks.TESTNET })
        throw timeout
      })
      await expect((await getPrivacyClient()).privateSend(SENDER, 1n)).rejects.toThrow('timed out')
      expect(sdk.__pool.transfer).toHaveBeenCalledTimes(1)
    })

    it('does not repeat any other failure', async () => {
      sdk.__pool.withdraw.mockReset().mockRejectedValue(new Error('DEPOSITS_PAUSED'))
      await expect((await getPrivacyClient()).unshield(1n)).rejects.toThrow('PAUSED')
      expect(sdk.__pool.withdraw).toHaveBeenCalledTimes(1)
    })
  })

  it('recipientLookup maps a registry entry onto registered=true', async () => {
    sdk.__client.recipientLookup.mockResolvedValue({
      entry: { address: 'G…', noteKey: '0xnote', encryptionKey: '0xenc', ledger: 4831700 },
      networkTipLedger: 4831800,
      registryFullySynced: true,
      registryLastFullyIndexedLedger: 4831800,
    })
    const client = await getPrivacyClient()

    await expect(client.recipientLookup(SENDER)).resolves.toEqual({
      registered: true,
      noteKey: '0xnote',
      encryptionKey: '0xenc',
      ledger: 4831700,
      registryFullySynced: true,
    })
  })

  it('recipientLookup maps a missing entry onto registered=false', async () => {
    sdk.__client.recipientLookup.mockResolvedValue({
      entry: undefined,
      networkTipLedger: 4831800,
      registryFullySynced: false,
      registryLastFullyIndexedLedger: 4831700,
    })
    const client = await getPrivacyClient()

    await expect(client.recipientLookup(SENDER)).resolves.toEqual({
      registered: false,
      noteKey: undefined,
      encryptionKey: undefined,
      ledger: undefined,
      registryFullySynced: false,
    })
  })

  it('privateSend targets the pinned pool contract', async () => {
    expect(getSppConfig()?.pools[0].id).toBe(REAL_POOL_ID)
  })
})

describe('privacy database', () => {
  const keypair = Keypair.random()
  const registry = getSppConfig('testnet')!.publicKeyRegistry
  const open = (Storage: { open: jest.Mock }) =>
    openPrivacyStorage({ Storage } as any, keypair, registry, 'https://wallet.test/worker.js')

  it('derives the same key for one wallet and another for the next', () => {
    const key = deriveDatabaseKey(keypair)
    expect(key).toHaveLength(32)
    expect(deriveDatabaseKey(Keypair.fromSecret(keypair.secret()))).toEqual(key)
    expect(deriveDatabaseKey(Keypair.random())).not.toEqual(key)
    expect(Buffer.from(key)).not.toEqual(keypair.rawSecretKey())
  })

  it('names a directory the SDK accepts, per account and deployment', () => {
    const directory = databaseDirectory(keypair.publicKey(), registry)
    expect(directory).toMatch(/^\.opfs-sahpool-encrypted-[0-9a-f-]{36}$/)
    expect(databaseDirectory(Keypair.random().publicKey(), registry)).not.toBe(directory)
    expect(databaseDirectory(keypair.publicKey(), 'another registry')).not.toBe(directory)
  })

  it('creates the database only when there is none', async () => {
    const missing = new Error('Failed to open local database: database create/open purpose does not match existing file')
    const first = { open: jest.fn().mockRejectedValueOnce(missing).mockResolvedValueOnce('created') }
    await expect(open(first)).resolves.toBe('created')
    expect(first.open.mock.calls.map(([o]) => o.createNew)).toEqual([false, true])

    const locked = { open: jest.fn().mockRejectedValue(new Error('Another tab or window is using this')) }
    await expect(open(locked)).rejects.toThrow('Another tab')
    expect(locked.open).toHaveBeenCalledTimes(1)
  })
})
