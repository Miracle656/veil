/**
 * Unit tests for sweepContractBalance.
 *
 * All Soroban RPC interactions and WebAuthn calls are mocked — no real network
 * calls are made.
 */

if (typeof TextEncoder === 'undefined') {
  const { TextEncoder: TE, TextDecoder: TD } = require('util')
  global.TextEncoder = TE
  global.TextDecoder = TD
}

const { webcrypto } = require('crypto')
Object.defineProperty(global, 'crypto', {
  value: webcrypto,
  writable: true,
  configurable: true,
})

import { sweepContractBalance } from '../sweepContractBalance'
import { NOT_SENT_MESSAGE } from '../txFailed'
import { TX_WAIT_POLLS } from '../walletInvoke'
import { Keypair, Account, Networks } from '@stellar/stellar-sdk'

// ── Module mock ───────────────────────────────────────────────────────────────
// `: any` return type bypasses TypeScript's strict module-shape checking inside
// the factory — standard pattern for jest.mock with typed SDK modules.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
// The simulations here name no fee. lib/__tests__/testnetFees.test.ts tries the real one.
jest.mock('@veil/testnet-fees', () => ({
  assembleCall: (tx: unknown, sim: unknown) => jest.requireMock('@stellar/stellar-sdk').rpc.assembleTransaction(tx, sim).build(),
  signCall: (tx: { sign: (key: unknown) => void }, key: unknown) => (tx.sign(key), tx),
  tooDearMessage: () => null,
}))
// No network here: a deadline goes by this machine's clock.
jest.mock('../networkClock', () => ({ networkClock: () => undefined }))
// Its entries here are not real ones. lib/__tests__/walletInvoke.test.ts has those.
jest.mock('../askedFor', () => ({ onlyWhatWasAsked: () => {} }))
jest.mock('@stellar/stellar-sdk', (): any => {
  const actual = jest.requireActual('@stellar/stellar-sdk')
  return {
    ...actual,
    scValToNative: jest.fn().mockImplementation((val: any) => {
      if (val && val._isBalance) return val.balance
      if (val && val._isNonce) return 0n
      return 0n
    }),
    xdr: {
      ...actual.xdr,
      SorobanAddressCredentials: jest.fn().mockImplementation(() => ({})),
      SorobanCredentials: {
        ...actual.xdr.SorobanCredentials,
        sorobanCredentialsAddress: jest.fn().mockReturnValue({}),
      },
    },
    rpc: {
      ...actual.rpc,
      Server: jest.fn(),
      assembleTransaction: jest.fn(),
      Api: {
        ...actual.rpc.Api,
        isSimulationError: jest.fn().mockImplementation((sim: any) => !!(sim && sim.error)),
      },
    },
  }
})

// ── Typed access to mock fns ──────────────────────────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const sdk = jest.requireMock('@stellar/stellar-sdk') as Record<string, any>
const mockScValToNative:     jest.Mock = sdk.scValToNative
const MockServer:            jest.Mock = sdk.rpc.Server
const mockAssembleTransaction: jest.Mock = sdk.rpc.assembleTransaction
const mockIsSimulationError: jest.Mock = sdk.rpc.Api.isSimulationError

// ── Response builders ─────────────────────────────────────────────────────────

function makeBalanceSim(balance: bigint) {
  return { latestLedger: 100, result: { retval: { _isBalance: true, balance }, auth: [] } }
}

function makeTransferSim(auth: unknown[] = []) {
  return { latestLedger: 100, result: { retval: {}, auth } }
}

function makeSimError(message = 'contract error') {
  return { error: message, latestLedger: 100 }
}

// Mock auth entry with the structure sweepContractBalance reads
function makeMockAuthEntry() {
  const contractFn = new sdk.xdr.InvokeContractArgs({
    contractAddress: sdk.Address.fromString(CONTRACT_ADDRESS).toScAddress(),
    functionName: 'get_nonce',
    args: [],
  })
  const function_ = sdk.xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(contractFn)
  const invocation = new sdk.xdr.SorobanAuthorizedInvocation({
    function: function_,
    subInvocations: [],
  })

  const entry = {
    credentials: jest.fn(),
    rootInvocation: jest.fn().mockReturnValue(invocation),
  }
  entry.credentials.mockImplementation((newCred?: unknown) => {
    if (newCred === undefined) {
      return {
        switch:  () => ({ value: 1 }), // SOROBAN_CREDENTIALS_ADDRESS = 1
        address: () => ({
          address:                   () => ({}),
          nonce:                     () => 0n,
          signatureExpirationLedger: () => 0,
        }),
      }
    }
    // setter invocation — intentional no-op
  })
  return entry
}

const mockAssembled = { sign: jest.fn(), hash: () => Buffer.alloc(32, 7) }

// ── Constants ─────────────────────────────────────────────────────────────────

const CONTRACT_ADDRESS   = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4'
const FEE_PAYER_KP       = Keypair.random()
const RPC_URL            = 'https://soroban-testnet.stellar.org'
const NETWORK_PASSPHRASE = Networks.TESTNET

const FAKE_WEBAUTHN_SIG = {
  publicKey:      new Uint8Array(65),
  authData:       new Uint8Array(37),
  clientDataJSON: new Uint8Array(100),
  signature:      new Uint8Array(64),
}

// ── Suite ─────────────────────────────────────────────────────────────────────

describe('sweepContractBalance', () => {
  let mockServer: {
    simulateTransaction: jest.Mock
    sendTransaction:     jest.Mock
    getTransaction:      jest.Mock
    getAccount:          jest.Mock
    getLatestLedger:     jest.Mock
  }
  let mockSignAuthEntry: jest.Mock
  let delegateSimulate: jest.Mock

  beforeEach(() => {
    jest.clearAllMocks()

    delegateSimulate = jest.fn()
    const mockSimulate = jest.fn().mockImplementation(async (tx: any, ...args: any[]) => {
      let isProbe = false
      try {
        if (tx && tx.operations && tx.operations[0]) {
          const op = tx.operations[0]
          // Log details of the operation to see its structure
          console.log('[mockSimulate] op type:', op.type, 'func:', op.func?.invokeContract?.()?.functionName?.()?.toString())
          const fnName = op.func?.invokeContract?.()?.functionName?.()?.toString()
          isProbe = (fnName === 'get_nonce')
        }
      } catch (err) {
        console.log('[mockSimulate] error parsing op:', err)
      }

      if (isProbe) {
        return {
          latestLedger: 100,
          result: {
            retval: { _isNonce: true },
            auth: []
          }
        }
      }
      return delegateSimulate(tx, ...args)
    })

    // Forward mock methods to delegateSimulate so mockResolvedValueOnce works
    mockSimulate.mockResolvedValueOnce = (val: any) => {
      delegateSimulate.mockResolvedValueOnce(val)
      return mockSimulate as any
    }
    mockSimulate.mockResolvedValue = (val: any) => {
      delegateSimulate.mockResolvedValue(val)
      return mockSimulate as any
    }
    mockSimulate.mockImplementationOnce = (fn: any) => {
      delegateSimulate.mockImplementationOnce(fn)
      return mockSimulate as any
    }

    mockServer = {
      simulateTransaction: mockSimulate,
      sendTransaction:     jest.fn(),
      getTransaction:      jest.fn(),
      getLatestLedger:     jest.fn().mockResolvedValue({ sequence: 100 }),
      getAccount:          jest.fn().mockResolvedValue(
        new Account(FEE_PAYER_KP.publicKey(), '100')
      ),
    }
    MockServer.mockImplementation(() => mockServer)

    mockAssembleTransaction.mockReturnValue({
      build: jest.fn().mockReturnValue(mockAssembled),
    })
    mockAssembled.sign.mockClear()

    if (!global.crypto.subtle) {
      const { webcrypto } = require('crypto')
      Object.defineProperty(global.crypto, 'subtle', {
        value: webcrypto.subtle,
        configurable: true,
      })
    }

    mockSignAuthEntry = jest.fn().mockResolvedValue(FAKE_WEBAUTHN_SIG)
  })

  // ── 1. Balance = 0 ───────────────────────────────────────────────────────

  it('does not build or submit a transfer when contract balance is zero', async () => {
    mockServer.simulateTransaction.mockResolvedValueOnce(makeBalanceSim(0n))

    await expect(
      sweepContractBalance(CONTRACT_ADDRESS, FEE_PAYER_KP, mockSignAuthEntry, RPC_URL, NETWORK_PASSPHRASE)
    ).rejects.toThrow('Contract balance is zero')

    expect(mockServer.simulateTransaction).toHaveBeenCalledTimes(1)
    expect(mockServer.sendTransaction).not.toHaveBeenCalled()
  })

  // ── 2. Correct call + submission ─────────────────────────────────────────

  it('builds the correct SAC.transfer call and submits the transaction', async () => {
    mockServer.simulateTransaction
      .mockResolvedValueOnce(makeBalanceSim(5_000_000n))
      .mockResolvedValueOnce(makeTransferSim())

    mockServer.sendTransaction.mockResolvedValue({ status: 'PENDING', hash: 'txhash-abc' })
    mockServer.getTransaction.mockResolvedValue({ status: 'SUCCESS' })

    const hash = await sweepContractBalance(
      CONTRACT_ADDRESS, FEE_PAYER_KP, mockSignAuthEntry, RPC_URL, NETWORK_PASSPHRASE
    )

    expect(mockServer.simulateTransaction).toHaveBeenCalledTimes(4)
    expect(mockServer.sendTransaction).toHaveBeenCalledTimes(1)
    expect(hash).toBe('txhash-abc')
    expect(mockAssembled.sign).toHaveBeenCalledWith(FEE_PAYER_KP)
  })

  // ── 3. signAuthEntry called with 32-byte hash ────────────────────────────

  it('calls signAuthEntry with a 32-byte SHA-256 payload when an auth entry is present', async () => {
    const authEntry = makeMockAuthEntry()

    mockServer.simulateTransaction
      .mockResolvedValueOnce(makeBalanceSim(10_000_000n))
      .mockResolvedValueOnce(makeTransferSim([authEntry]))

    mockServer.sendTransaction.mockResolvedValue({ status: 'PENDING', hash: 'tx-signed' })
    mockServer.getTransaction.mockResolvedValue({ status: 'SUCCESS' })

    await sweepContractBalance(
      CONTRACT_ADDRESS, FEE_PAYER_KP, mockSignAuthEntry, RPC_URL, NETWORK_PASSPHRASE
    )

    expect(mockSignAuthEntry).toHaveBeenCalledTimes(1)

    const [payload] = mockSignAuthEntry.mock.calls[0] as [Uint8Array]
    expect(payload).toBeInstanceOf(Uint8Array)
    expect(payload.byteLength).toBe(32) // SHA-256 is always 32 bytes
  })

  // ── 4. Poll until SUCCESS ─────────────────────────────────────────────────

  it('polls getTransaction until SUCCESS and resolves with the hash', async () => {
    jest.useFakeTimers()

    mockServer.simulateTransaction
      .mockResolvedValueOnce(makeBalanceSim(1_000_000n))
      .mockResolvedValueOnce(makeTransferSim())

    mockServer.sendTransaction.mockResolvedValue({ status: 'PENDING', hash: 'polled-hash' })
    mockServer.getTransaction
      .mockResolvedValueOnce({ status: 'NOT_FOUND' })
      .mockResolvedValueOnce({ status: 'NOT_FOUND' })
      .mockResolvedValueOnce({ status: 'SUCCESS' })

    let settled = false
    const promise = sweepContractBalance(
      CONTRACT_ADDRESS, FEE_PAYER_KP, mockSignAuthEntry, RPC_URL, NETWORK_PASSPHRASE
    ).finally(() => { settled = true })

    // Advance the 1s retry waits one at a time until the sweep settles, rather
    // than a fixed count. Each advance flushes the awaited getTransaction and
    // lets the poll schedule its next timer; looping until `settled` avoids the
    // race where a fixed number of advances under-fires under CI load and the
    // final await deadlocks past the 5s test timeout. Bounded by the poll's own
    // max attempts, so it can't spin forever.
    for (let i = 0; i < 40 && !settled; i++) {
      await jest.advanceTimersByTimeAsync(1_000)
    }

    const hash = await promise
    expect(hash).toBe('polled-hash')
    expect(mockServer.getTransaction).toHaveBeenCalledTimes(3)

    jest.useRealTimers()
  })

  // ── 5. Simulation error ───────────────────────────────────────────────────

  it('throws when the transfer simulation returns an error', async () => {
    mockServer.simulateTransaction.mockResolvedValueOnce(makeBalanceSim(2_000_000n))
    mockServer.simulateTransaction.mockResolvedValueOnce(makeSimError('insufficient reserves'))

    await expect(
      sweepContractBalance(CONTRACT_ADDRESS, FEE_PAYER_KP, mockSignAuthEntry, RPC_URL, NETWORK_PASSPHRASE)
    ).rejects.toThrow(NOT_SENT_MESSAGE)

    expect(mockServer.sendTransaction).not.toHaveBeenCalled()
  })

  // ── 6. User cancels passkey ───────────────────────────────────────────────

  it('throws when the user cancels the passkey prompt (signAuthEntry returns null)', async () => {
    const authEntry = makeMockAuthEntry()

    mockServer.simulateTransaction
      .mockResolvedValueOnce(makeBalanceSim(3_000_000n))
      .mockResolvedValueOnce(makeTransferSim([authEntry]))

    mockSignAuthEntry.mockResolvedValue(null)

    await expect(
      sweepContractBalance(CONTRACT_ADDRESS, FEE_PAYER_KP, mockSignAuthEntry, RPC_URL, NETWORK_PASSPHRASE)
    ).rejects.toThrow('WebAuthn signing was cancelled')

    expect(mockServer.sendTransaction).not.toHaveBeenCalled()
  })

  // ── 7. Poll timeout ───────────────────────────────────────────────────────

  it('throws after the maximum number of poll attempts when the transaction stays NOT_FOUND', async () => {
    jest.useFakeTimers()

    mockServer.simulateTransaction
      .mockResolvedValueOnce(makeBalanceSim(7_000_000n))
      .mockResolvedValueOnce(makeTransferSim())

    mockServer.sendTransaction.mockResolvedValue({ status: 'PENDING', hash: 'slow-hash' })
    mockServer.getTransaction.mockResolvedValue({ status: 'NOT_FOUND' })

    let settled = false
    const promise = sweepContractBalance(
      CONTRACT_ADDRESS, FEE_PAYER_KP, mockSignAuthEntry, RPC_URL, NETWORK_PASSPHRASE
    )
    promise.catch(() => {}).finally(() => { settled = true })

    // Advance one retry wait at a time until the sweep settles (rejects after
    // its max attempts), rather than a fixed count that can under-fire under
    // CI load. Bounded by the poll's own attempt cap.
    // The cap comes from the wait itself, so this cannot fall behind it again.
    for (let i = 0; i < TX_WAIT_POLLS + 20 && !settled; i++) {
      await jest.advanceTimersByTimeAsync(1000)
    }

    await expect(promise).rejects.toThrow('did not go through in time')

    jest.useRealTimers()
  })
})
