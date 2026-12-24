import { webcrypto } from 'crypto'
import { TextEncoder, TextDecoder } from 'util'

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { TextEncoder, TextDecoder })

import { Address, Asset, Keypair, scValToNative, type Transaction } from '@stellar/stellar-sdk'

import {
  BASE_RESERVE_STROOPS,
  STEALTH_PENDING_SWEEPS_STORAGE_KEY,
  StealthSweepError,
  __resetStealthSweepState,
  calculateRandomDelay,
  executeStealthSweep,
  formatStroops,
  getPendingStealthSweeps,
  getStealthLinkageDisclosure,
  ingestStealthPayment,
  parseAmountToStroops,
  removePendingStealthSweep,
  runDueStealthSweeps,
  scheduleStealthSweep,
} from '../stealthSweep'
import {
  bytesToHex,
  createStealthPayment,
  deriveStealthKeys,
  keyMaterialFromSeed,
  metaAddressFromKeys,
} from '../stealth'

// Full 56-character identifiers — no shortened addresses.
const OWN_WALLET = 'CAUK4MWO3TTFM6PLURSH2GPK3AB747SZGABKTCVLKCU7W2MGKHKP35GA'
const OTHER_CONTRACT = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const USDC_ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'
const PASSPHRASE = 'Test SDF Network ; September 2015'
const INCLUSION_FEE = 100
const RESOURCE_FEE = 50_000

const mockStorage: Record<string, string> = {}
let mockPrivacyEnabled = true
let mockStealthEnabled = true

jest.mock('../../walletStorage', () => ({
  walletLocal: {
    getItem: (key: string) => mockStorage[key] ?? null,
    setItem: (key: string, value: string) => {
      mockStorage[key] = value
    },
    removeItem: (key: string) => {
      delete mockStorage[key]
    },
  },
}))

jest.mock('../config', () => {
  const actual = jest.requireActual('../config')
  return {
    ...actual,
    isPrivacyEnabled: () => mockPrivacyEnabled,
    isStealthEnabled: () => mockStealthEnabled,
    // stealth.ts gates every key operation on this; mirror the real check.
    assertStealthEnabled: (operation: string) => {
      if (!mockStealthEnabled) throw new actual.StealthFeatureDisabledError(operation)
    },
  }
})
jest.mock('../../fees', () => ({ inclusionFee: () => '100' }))
jest.mock('../../feePayer', () => ({ getFeePayerMode: () => null, peekFeePayerKeypair: () => null }))
jest.mock('../../network', () => ({
  getNetwork: () => ({
    name: 'testnet',
    networkPassphrase: 'Test SDF Network ; September 2015',
    rpcUrl: 'https://soroban-testnet.stellar.org',
    horizonUrl: 'https://horizon-testnet.stellar.org',
  }),
}))

const mockLoadAccount = jest.fn()
const mockSimulateTransaction = jest.fn()
const mockSendTransaction = jest.fn()
const mockGetTransaction = jest.fn()

jest.mock('@stellar/stellar-sdk', () => {
  const actual = jest.requireActual('@stellar/stellar-sdk')
  return {
    ...actual,
    Horizon: {
      ...actual.Horizon,
      Server: jest.fn().mockImplementation(() => ({ loadAccount: mockLoadAccount })),
    },
    rpc: {
      ...actual.rpc,
      Server: jest.fn().mockImplementation(() => ({
        simulateTransaction: mockSimulateTransaction,
        sendTransaction: mockSendTransaction,
        getTransaction: mockGetTransaction,
      })),
      // Stand-in for assembly: same transaction, fee raised by the resource fee.
      assembleTransaction: jest.fn().mockImplementation((tx: Transaction) => ({
        build: () =>
          actual.TransactionBuilder.cloneFrom(tx, { fee: String(Number(tx.fee) + RESOURCE_FEE) }).build(),
      })),
      Api: {
        ...actual.rpc.Api,
        isSimulationError: (sim: { error?: string }) => Boolean(sim && sim.error),
      },
    },
  }
})

// The same derivation getStealthMetaKeys uses, from a fixed 64-byte "signature".
const metaKeys = deriveStealthKeys(keyMaterialFromSeed(new Uint8Array(64).map((_, i) => i + 3)))
const otherKeys = deriveStealthKeys(keyMaterialFromSeed(new Uint8Array(64).map((_, i) => 250 - i)))

/** The sender's half, from main's stealth module: a one-time address and R. */
function newPayment() {
  const payment = createStealthPayment(metaAddressFromKeys(metaKeys))
  return { oneTimePublicKey: payment.stealthAddress, ephemeralPublicKey: bytesToHex(payment.ephemeralPublicKey) }
}

function horizonAccount(opts: { xlm: string; usdc?: string; subentries?: number }) {
  const balances: Array<Record<string, string>> = [{ asset_type: 'native', balance: opts.xlm, selling_liabilities: '0' }]
  if (opts.usdc !== undefined) {
    balances.unshift({
      asset_type: 'credit_alphanum4',
      asset_code: 'USDC',
      asset_issuer: USDC_ISSUER,
      balance: opts.usdc,
      selling_liabilities: '0',
    })
  }
  return { balances, subentry_count: opts.subentries ?? 0, num_sponsoring: 0, num_sponsored: 0, sequence: '1000' }
}

const SUCCESS = { status: 'SUCCESS' }
const NOT_FOUND = { status: 'NOT_FOUND' }
const FAILED = { status: 'FAILED' }

/** A clock the sweep's polling advances instead of really sleeping. */
function fakeClock() {
  let t = Date.now()
  return {
    now: () => t,
    sleep: async (ms: number) => {
      t += ms
    },
  }
}

function transferAmount(tx: Transaction): bigint {
  const op = tx.operations[0] as unknown as { func: { invokeContract(): { args(): unknown[] } } }
  return scValToNative(op.func.invokeContract().args()[2] as never) as bigint
}

function queue(paymentOverrides: Partial<Parameters<typeof scheduleStealthSweep>[0]> = {}) {
  const payment = newPayment()
  return scheduleStealthSweep({
    oneTimePublicKey: payment.oneTimePublicKey,
    ephemeralPublicKey: payment.ephemeralPublicKey,
    destinationContractAddress: OWN_WALLET,
    amount: '10',
    ...paymentOverrides,
  })
}

beforeEach(() => {
  jest.clearAllMocks()
  for (const key of Object.keys(mockStorage)) delete mockStorage[key]
  mockStorage.invisible_wallet_address = OWN_WALLET
  mockPrivacyEnabled = true
  mockStealthEnabled = true
  __resetStealthSweepState()
  mockSimulateTransaction.mockResolvedValue({ minResourceFee: String(RESOURCE_FEE) })
  mockLoadAccount.mockResolvedValue(horizonAccount({ xlm: '10.0000000' }))
})

describe('randomness and amounts', () => {
  it('draws the delay from crypto.getRandomValues within bounds', () => {
    const spy = jest.spyOn(globalThis.crypto, 'getRandomValues')
    for (let i = 0; i < 50; i++) {
      const d = calculateRandomDelay(100, 200)
      expect(d).toBeGreaterThanOrEqual(100)
      expect(d).toBeLessThanOrEqual(200)
    }
    expect(spy).toHaveBeenCalled()
    expect(calculateRandomDelay(500, 500)).toBe(500)
    expect(calculateRandomDelay(300, 100)).toBe(300)
    spy.mockRestore()
  })

  it('parses amounts exactly, without floating point', () => {
    expect(parseAmountToStroops('0.1')).toBe(BigInt(1_000_000))
    expect(parseAmountToStroops('123.4567891')).toBe(BigInt(1_234_567_891))
    expect(() => parseAmountToStroops('1.12345678')).toThrow()
    expect(() => parseAmountToStroops('-1')).toThrow()
  })
})

describe('scheduleStealthSweep', () => {
  it('stores only public data and a random id', () => {
    const record = queue()
    const raw = mockStorage[STEALTH_PENDING_SWEEPS_STORAGE_KEY]
    expect(record.id).toMatch(/^stealth_sweep_[0-9a-f]{32}$/)
    expect(record.status).toBe('pending')
    expect(record.delaySeconds).toBeGreaterThanOrEqual(900)
    expect(record.delaySeconds).toBeLessThanOrEqual(2700)
    expect(raw).not.toMatch(/secret|scalar/i)
    expect(Object.keys(record)).not.toContain('oneTimeSecret')
  })

  it('refuses when the privacy preview is off (always the case on mainnet)', () => {
    mockPrivacyEnabled = false
    expect(() => queue()).toThrow('not enabled')
  })

  it('refuses when the stealth flag is off, even with the privacy preview on', () => {
    const payment = newPayment()
    mockStealthEnabled = false
    expect(() => queue({ ...payment })).toThrow('not enabled')
  })

  it('refuses an ephemeral key that is not a valid prime-order point, as a sweep error', () => {
    // 32 zero bytes do not decode as a usable point; the identity is rejected too.
    expect(() => queue({ ephemeralPublicKey: '00'.repeat(32) })).toThrow(StealthSweepError)
    expect(() => queue({ ephemeralPublicKey: '01' + '00'.repeat(31) })).toThrow(/Invalid ephemeral key/)
    expect(() => queue({ ephemeralPublicKey: 'zz' })).toThrow(/64 hex/)
  })

  it('refuses a destination that is not this device’s wallet', () => {
    expect(() => queue({ destinationContractAddress: OTHER_CONTRACT })).toThrow('is not this device')
    delete mockStorage.invisible_wallet_address
    expect(() => queue()).toThrow('is not this device')
  })

  it('accepts only XLM: an issued asset would need a trustline nothing creates', () => {
    expect(() => queue({ asset: { code: 'USDC' } })).toThrow('Only XLM')
    expect(() => queue({ asset: { code: 'USDC', issuer: USDC_ISSUER } })).toThrow('trustline')
    expect(() => queue({ asset: { code: 'XLM', issuer: USDC_ISSUER } })).toThrow('Only XLM')
    expect(queue({ asset: { code: 'xlm' } }).asset).toEqual({ code: 'XLM' })
    expect(getPendingStealthSweeps()).toHaveLength(1)
  })

  it('does not queue the same payment twice', () => {
    const payment = newPayment()
    const opts = {
      oneTimePublicKey: payment.oneTimePublicKey,
      ephemeralPublicKey: payment.ephemeralPublicKey,
      destinationContractAddress: OWN_WALLET,
      amount: '10',
    }
    expect(scheduleStealthSweep(opts).id).toBe(scheduleStealthSweep(opts).id)
    expect(getPendingStealthSweeps()).toHaveLength(1)
  })
})

describe('ingestStealthPayment', () => {
  it('turns a received payment into a queued sweep into this wallet', async () => {
    const payment = newPayment()
    mockLoadAccount.mockResolvedValue(horizonAccount({ xlm: '25.5000000' }))

    const record = await ingestStealthPayment({ ephemeralPublicKey: payment.ephemeralPublicKey, metaKeys })

    expect(mockLoadAccount).toHaveBeenCalledWith(payment.oneTimePublicKey)
    expect(record.oneTimePublicKey).toBe(payment.oneTimePublicKey)
    expect(record.destinationContractAddress).toBe(OWN_WALLET)
    // Spendable above the 1 XLM base reserve.
    expect(record.amount).toBe('24.5')
  })

  it('reports a missing payment with the full one-time address', async () => {
    const payment = newPayment()
    mockLoadAccount.mockRejectedValue({ response: { status: 404 } })
    await expect(
      ingestStealthPayment({ ephemeralPublicKey: payment.ephemeralPublicKey, metaKeys }),
    ).rejects.toThrow(payment.oneTimePublicKey)
    expect(getPendingStealthSweeps()).toHaveLength(0)
  })

  it('needs unlocked keys', async () => {
    await expect(ingestStealthPayment({ ephemeralPublicKey: newPayment().ephemeralPublicKey })).rejects.toThrow(
      'Unlock your wallet',
    )
  })
})

describe('executeStealthSweep', () => {
  it('honours the delay unless forced', async () => {
    const record = queue()
    await expect(executeStealthSweep(record.id, { metaKeys })).rejects.toThrow('delayed for decorrelation')
    expect(mockSendTransaction).not.toHaveBeenCalled()
  })

  it('completes only after getTransaction reports SUCCESS, leaving reserve and fee behind', async () => {
    const record = queue()
    const clock = fakeClock()
    mockSendTransaction.mockResolvedValue({ status: 'PENDING', hash: 'ignored' })
    mockGetTransaction.mockResolvedValueOnce(NOT_FOUND).mockResolvedValueOnce(NOT_FOUND).mockResolvedValue(SUCCESS)

    const { txHash } = await executeStealthSweep(record.id, { metaKeys, force: true, ...clock })

    const sent: Transaction = mockSendTransaction.mock.calls[0][0]
    expect(txHash).toBe(sent.hash().toString('hex'))
    expect(mockGetTransaction).toHaveBeenCalledWith(txHash)
    expect(sent.source).toBe(record.oneTimePublicKey)
    expect(sent.signatures).toHaveLength(1)
    expect(Keypair.fromPublicKey(record.oneTimePublicKey).verify(sent.hash(), sent.signatures[0].signature())).toBe(true)

    const balance = parseAmountToStroops('10')
    const expected = balance - BigInt(2) * BASE_RESERVE_STROOPS - BigInt(INCLUSION_FEE + RESOURCE_FEE)
    expect(transferAmount(sent)).toBe(expected)
    expect(transferAmount(sent) + BigInt(sent.fee)).toBeLessThanOrEqual(balance - BigInt(2) * BASE_RESERVE_STROOPS)

    const stored = getPendingStealthSweeps()[0]
    expect(stored.status).toBe('completed')
    expect(stored.txHash).toBe(txHash)
  })

  it('treats DUPLICATE as unconfirmed and keeps waiting for SUCCESS', async () => {
    const record = queue()
    mockSendTransaction.mockResolvedValue({ status: 'DUPLICATE', hash: 'x' })
    mockGetTransaction.mockResolvedValueOnce(NOT_FOUND).mockResolvedValue(SUCCESS)
    await executeStealthSweep(record.id, { metaKeys, force: true, ...fakeClock() })
    expect(getPendingStealthSweeps()[0].status).toBe('completed')
  })

  it('marks TRY_AGAIN_LATER as failed, never completed', async () => {
    const record = queue()
    mockSendTransaction.mockResolvedValue({ status: 'TRY_AGAIN_LATER', hash: 'x' })
    await expect(executeStealthSweep(record.id, { metaKeys, force: true, ...fakeClock() })).rejects.toThrow('busy')
    const stored = getPendingStealthSweeps()[0]
    expect(stored.status).toBe('failed')
    expect(stored.txHash).toBeUndefined()
    expect(mockGetTransaction).not.toHaveBeenCalled()
  })

  it('keeps an on-chain failure visible and retryable', async () => {
    const record = queue()
    mockSendTransaction.mockResolvedValue({ status: 'PENDING', hash: 'x' })
    mockGetTransaction.mockResolvedValue(FAILED)

    await expect(executeStealthSweep(record.id, { metaKeys, force: true, ...fakeClock() })).rejects.toThrow(
      'Nothing moved, and only the network fee was taken',
    )
    expect(getPendingStealthSweeps()[0]).toMatchObject({ status: 'failed', attempts: 1 })

    mockGetTransaction.mockReset().mockResolvedValue(SUCCESS)
    await executeStealthSweep(record.id, { metaKeys, ...fakeClock() })
    expect(getPendingStealthSweeps()[0]).toMatchObject({ status: 'completed', attempts: 2 })
    expect(mockSendTransaction).toHaveBeenCalledTimes(2)
  })

  it('on a retry, resolves an unconfirmed earlier transaction before resending', async () => {
    const record = queue()
    const clock = fakeClock()
    mockSendTransaction.mockResolvedValue({ status: 'PENDING', hash: 'x' })
    mockGetTransaction.mockResolvedValue(NOT_FOUND)

    await expect(executeStealthSweep(record.id, { metaKeys, force: true, ...clock })).rejects.toThrow(
      'not confirmed',
    )
    const failed = getPendingStealthSweeps()[0]
    expect(failed.status).toBe('failed')
    expect(failed.txHash).toBeDefined()

    // It landed after all: the retry finds it and does not send again.
    mockGetTransaction.mockReset().mockResolvedValue(SUCCESS)
    const { txHash } = await executeStealthSweep(record.id, { metaKeys, ...clock })
    expect(txHash).toBe(failed.txHash)
    expect(mockSendTransaction).toHaveBeenCalledTimes(1)
    expect(getPendingStealthSweeps()[0].status).toBe('completed')
  })

  it('refuses to sweep a payment these keys do not control', async () => {
    const record = queue()
    await expect(executeStealthSweep(record.id, { metaKeys: otherKeys, force: true })).rejects.toThrow(
      'do not control',
    )
    expect(getPendingStealthSweeps()[0].status).toBe('failed')
    expect(mockSendTransaction).not.toHaveBeenCalled()
  })

  it('re-checks the destination at sweep time', async () => {
    const record = queue()
    mockStorage.invisible_wallet_address = OTHER_CONTRACT
    await expect(executeStealthSweep(record.id, { metaKeys, force: true })).rejects.toThrow('is not this device')
    expect(mockSendTransaction).not.toHaveBeenCalled()
  })

  it('sweeps through the native asset contract', async () => {
    const record = queue()
    mockSendTransaction.mockResolvedValue({ status: 'PENDING', hash: 'x' })
    mockGetTransaction.mockResolvedValue(SUCCESS)

    await executeStealthSweep(record.id, { metaKeys, force: true, ...fakeClock() })

    const sent: Transaction = mockSendTransaction.mock.calls[0][0]
    const op = sent.operations[0] as unknown as { func: { invokeContract(): { contractAddress(): never } } }
    expect(Address.fromScAddress(op.func.invokeContract().contractAddress()).toString()).toBe(
      Asset.native().contractId(PASSPHRASE),
    )
    expect(getPendingStealthSweeps()[0].sweptAmount).toBe(
      formatStroops(transferAmount(sent)),
    )
  })

  it('a lagging RPC cannot turn a landed sweep into a failure', async () => {
    const record = queue()
    const clock = fakeClock()
    mockSendTransaction.mockResolvedValue({ status: 'PENDING', hash: 'x' })
    mockGetTransaction.mockResolvedValue(NOT_FOUND)
    await expect(executeStealthSweep(record.id, { metaKeys, force: true, ...clock })).rejects.toThrow('not confirmed')
    const first: Transaction = mockSendTransaction.mock.calls[0][0]
    const firstHash = first.hash().toString('hex')

    // Retry: the RPC still has not seen it, but the balance is already gone,
    // because it did land. The check before recording a failure finds it.
    mockGetTransaction.mockReset().mockResolvedValueOnce(NOT_FOUND).mockResolvedValue(SUCCESS)
    mockLoadAccount.mockResolvedValue(horizonAccount({ xlm: '1.0000000' }))
    const { txHash } = await executeStealthSweep(record.id, { metaKeys, ...clock })

    expect(txHash).toBe(firstHash)
    const stored = getPendingStealthSweeps()[0]
    expect(stored).toMatchObject({ status: 'completed', txHash: firstHash, sweptAmount: formatStroops(transferAmount(first)) })
    expect(stored.error).toBeUndefined()
    expect(mockSendTransaction).toHaveBeenCalledTimes(1)
  })

  it('completed is final: another tab finishing first is never overwritten', async () => {
    const record = queue()
    const clock = fakeClock()
    mockSendTransaction.mockResolvedValue({ status: 'PENDING', hash: 'x' })
    mockGetTransaction.mockResolvedValue(NOT_FOUND)
    // While this tab polls, another tab records the sweep as completed.
    const sleep = async (ms: number) => {
      await clock.sleep(ms)
      const others = JSON.parse(mockStorage[STEALTH_PENDING_SWEEPS_STORAGE_KEY])
      others[0] = { ...others[0], status: 'completed', txHash: 'ab'.repeat(32), sweptAmount: '7' }
      mockStorage[STEALTH_PENDING_SWEEPS_STORAGE_KEY] = JSON.stringify(others)
    }

    await expect(executeStealthSweep(record.id, { metaKeys, force: true, now: clock.now, sleep })).rejects.toThrow()
    expect(getPendingStealthSweeps()[0]).toMatchObject({ status: 'completed', txHash: 'ab'.repeat(32), sweptAmount: '7' })
  })

  it('refuses to run while another tab holds the sweep lock', async () => {
    const record = queue()
    const request = jest.fn(async (_name: string, _opts: unknown, cb: (lock: unknown) => unknown) => cb(null))
    Object.defineProperty(globalThis.navigator, 'locks', { value: { request }, configurable: true })
    try {
      await expect(executeStealthSweep(record.id, { metaKeys, force: true })).rejects.toThrow('another tab')
      expect(request).toHaveBeenCalledWith(`veil-stealth-sweep:${record.id}`, { ifAvailable: true }, expect.any(Function))
      expect(mockSendTransaction).not.toHaveBeenCalled()
      expect(getPendingStealthSweeps()[0].status).toBe('pending')
    } finally {
      delete (globalThis.navigator as unknown as { locks?: unknown }).locks
    }
  })

  it('a network blip before sending leaves the sweep pending for the next tick', async () => {
    const due = { ...queue(), scheduledExecutionTime: Date.now() - 1000 }
    mockStorage[STEALTH_PENDING_SWEEPS_STORAGE_KEY] = JSON.stringify([due])
    mockLoadAccount.mockRejectedValueOnce(new Error('getaddrinfo EAI_AGAIN horizon-testnet.stellar.org'))

    const [first] = await runDueStealthSweeps({ metaKeys, ...fakeClock() })
    expect(first.error).toMatch('Could not reach the network')
    expect(getPendingStealthSweeps()[0]).toMatchObject({ status: 'pending', attempts: 0 })
    expect(mockSendTransaction).not.toHaveBeenCalled()

    // Next tick: the executor picks it up again by itself, no Retry needed.
    mockSendTransaction.mockResolvedValue({ status: 'PENDING', hash: 'x' })
    mockGetTransaction.mockResolvedValue(SUCCESS)
    const [second] = await runDueStealthSweeps({ metaKeys, ...fakeClock() })
    expect(second.txHash).toBeDefined()
    expect(getPendingStealthSweeps()[0]).toMatchObject({ status: 'completed', attempts: 1 })
  })

  it('fails clearly when an XLM payment cannot cover reserve and fee', async () => {
    const record = queue()
    mockLoadAccount.mockResolvedValue(horizonAccount({ xlm: '1.0000100' }))
    await expect(executeStealthSweep(record.id, { metaKeys, force: true })).rejects.toThrow('too small')
    expect(getPendingStealthSweeps()[0].status).toBe('failed')
  })

  it('will not remove a sweep awaiting confirmation', () => {
    const record = queue()
    mockStorage[STEALTH_PENDING_SWEEPS_STORAGE_KEY] = JSON.stringify([{ ...record, status: 'submitted', txHash: 'ab' }])
    expect(() => removePendingStealthSweep(record.id)).toThrow('waiting for confirmation')
  })
})

describe('runDueStealthSweeps', () => {
  it('sweeps only what is due, without being asked', async () => {
    const due = queue()
    const notDue = queue()
    mockStorage[STEALTH_PENDING_SWEEPS_STORAGE_KEY] = JSON.stringify([
      { ...due, scheduledExecutionTime: Date.now() - 1000 },
      { ...notDue, scheduledExecutionTime: Date.now() + 60 * 60 * 1000 },
    ])
    mockSendTransaction.mockResolvedValue({ status: 'PENDING', hash: 'x' })
    mockGetTransaction.mockResolvedValue(SUCCESS)

    const results = await runDueStealthSweeps({ metaKeys, ...fakeClock() })

    expect(results.map((r) => r.id)).toEqual([due.id])
    const byId = Object.fromEntries(getPendingStealthSweeps().map((s) => [s.id, s.status]))
    expect(byId[due.id]).toBe('completed')
    expect(byId[notDue.id]).toBe('pending')
  })

  it('does nothing when the preview is off or the wallet is locked', async () => {
    const record = queue()
    mockStorage[STEALTH_PENDING_SWEEPS_STORAGE_KEY] = JSON.stringify([{ ...record, scheduledExecutionTime: 0 }])
    expect(await runDueStealthSweeps()).toEqual([]) // locked: no keys
    mockPrivacyEnabled = false
    expect(await runDueStealthSweeps({ metaKeys })).toEqual([])
    await expect(executeStealthSweep(record.id, { metaKeys, force: true })).rejects.toThrow('not enabled')
    expect(mockSendTransaction).not.toHaveBeenCalled()
  })
})

describe('getStealthLinkageDisclosure', () => {
  it('says what an observer can still correlate', () => {
    const d = getStealthLinkageDisclosure()
    expect(d.summary).toMatch(/Receive only/)
    // The sender learns the wallet once the sweep lands; nothing may claim otherwise.
    expect(d.hiddenGuarantees.join(' ')).not.toMatch(/sender cannot/i)
    expect(d.observableLinkage.join(' ')).toMatch(/sender included, can see your wallet/)
    expect(d.observableLinkage.join(' ')).toMatch(/session storage/)
    expect(JSON.stringify(d)).not.toMatch(/only your passkey/i)
    expect(d.observableLinkage.join(' ')).toMatch(/one-time address to your wallet/)
    expect(d.observableLinkage.join(' ')).toMatch(/Sweep now/)
    // Sweeping several payments ties them to one wallet and to each other. The
    // copy has to say so, and must not call the receipt private.
    expect(d.observableLinkage.join(' ')).toMatch(/become linked to each other/)
    expect(d.hiddenGuarantees.join(' ')).toMatch(/until a payment is swept/)
    expect(d.title).not.toMatch(/private/i)
    expect(d.recommendation).toMatch(/shielded pool/)
  })
})
