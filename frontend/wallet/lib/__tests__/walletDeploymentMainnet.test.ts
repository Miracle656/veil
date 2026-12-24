/**
 * On mainnet, what relies on the wallet being there: it stops unless the
 * wallet is set up for this website. The network, and what it holds, is a
 * stand-in; the wallets on it have the settings real ones have.
 */
import { webcrypto } from 'crypto'
import { TextEncoder, TextDecoder } from 'util'

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { TextEncoder, TextDecoder })

import { Account, Horizon, Keypair, StrKey, rpc as SorobanRpc, scValToNative } from '@stellar/stellar-sdk'

// The wallet as it is served at app.useveilapp.xyz, on mainnet.
jest.mock('../network', () => {
  const real = jest.requireActual('../network')
  return {
    ...real,
    walletConfig: { ...real.walletConfig, rpId: 'app.useveilapp.xyz', origin: 'https://app.useveilapp.xyz' },
    getNetwork: () => ({ ...real.NETWORKS.mainnet, rpcUrl: 'https://rpc.invalid' }),
    getNetworkName: () => 'mainnet',
  }
})
jest.mock('../walletInvoke', () => ({ ...jest.requireActual('../walletInvoke'), invokeAsFeePayer: jest.fn() }))
jest.mock('../horizonSeen', () => ({ seenByHorizon: async () => {} }))
jest.mock('../sweepContractBalance', () => ({ sweepContractBalance: jest.fn() }))
// A call the wallet itself has to approve.
jest.mock('../connectInvoke', () => ({
  ...jest.requireActual('../connectInvoke'),
  readAuthEntries: () => ({ ok: true, approvals: [{ signer: 'wallet', calls: [] }], movements: [], allowances: [], digest: 'd' }),
}))

import { previewInvoke } from '../connectInvokeRun'
import { moveAssetToSpending, WALLET_NOT_SET_UP_MESSAGE } from '../moveToSpending'
import { topUpWalletUsdc } from '../namesPurchase'
import { walletConfig } from '../network'
import { WRONG_PLATFORM_ERROR_MESSAGE } from '../platformLimitation'
import { sweepContractBalance } from '../sweepContractBalance'
import {
  SETUP_ELSEWHERE_MESSAGE,
  SETUP_FAILED_MESSAGE,
  SETUP_NOT_SEEN_MESSAGE,
  WALLET_NOT_READ_MESSAGE,
  WalletNotActivatedError,
  WalletSettingsError,
  ensureWalletDeployed,
  getUsableDeployment,
  otherSettingsMessage,
} from '../walletDeployment'
import { invokeAsFeePayer } from '../walletInvoke'
import { walletLocal } from '../walletStorage'
import { androidSettings, bytes, contractAt, ledgerWith, newPasskey, websiteSettings, type Kept } from './fixtures/mainnetWallet'

const WALLET = StrKey.encodeContract(Buffer.alloc(32, 7))
const spending = Keypair.random()
const mine = newPasskey()
const elsewhere = (): Kept => ({ ...websiteSettings(mine), Origin: bytes('https://elsewhere.example') })

const transfer = invokeAsFeePayer as jest.MockedFunction<typeof invokeAsFeePayer>
const sweep = sweepContractBalance as jest.MockedFunction<typeof sweepContractBalance>
let reads: jest.SpyInstance
let deploy: jest.Mock

const holds = (kept: Kept | null) => ledgerWith(...(kept ? [contractAt(WALLET, kept)] : []))
/** What mainnet holds at the wallet's address from now on; null for nothing yet. */
const nowHolds = (kept: Kept | null) => { reads.mockImplementation(holds(kept)) }
const cannotBeRead = () => { reads.mockRejectedValue(new Error('fetch failed')) }
/** Setting the wallet up puts `kept` there. */
const setsUp = (kept: Kept) => { deploy.mockImplementation(async () => { nowHolds(kept) }) }

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  walletLocal.setItem('invisible_wallet_public_key', mine)
  walletLocal.setItem('veil_signer_secret', spending.secret())
  reads = jest.spyOn(SorobanRpc.Server.prototype, 'getLedgerEntries')
  jest.spyOn(Horizon.Server.prototype, 'loadAccount').mockResolvedValue({
    balances: [
      { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: 'GISSUER', balance: '0.0000000' },
      { asset_type: 'native', balance: '50.0000000', selling_liabilities: '0', buying_liabilities: '0' },
    ],
    subentry_count: 1,
    num_sponsoring: 0,
    num_sponsored: 0,
  } as never)
  deploy = jest.fn(async () => {})
  transfer.mockReset().mockResolvedValue('hash')
  sweep.mockReset().mockResolvedValue('hash')
})

afterEach(() => {
  jest.useRealTimers()
  jest.restoreAllMocks()
})

/** What the factory answers a repeat setup with, as the SDK passes it on. */
const REFUSED = 'Deploy failed to simulate: HostError: Error(Contract, #3)\n\nEvent log (newest first):'
const NOT_THIS_PASSKEY =
  "This browser's passkey is not one of this wallet's passkeys. Open Veil on the device you use for this wallet, or recover it here."

/** The wallets nothing may be moved to, and what is said about each. */
const stopped: [string, () => Kept, string][] = [
  ['settings that are not Veil’s', elsewhere, otherSettingsMessage(WALLET)],
  ['another passkey', () => websiteSettings(newPasskey()), NOT_THIS_PASSKEY],
  ['the Android app’s settings', () => androidSettings(mine), WRONG_PLATFORM_ERROR_MESSAGE],
]

it('says not to send money to an address with other settings, written in full', () => {
  expect(otherSettingsMessage(WALLET)).toContain(`Do not send money to ${WALLET}.`)
  expect(otherSettingsMessage(WALLET)).toContain('spending address')
})

describe('ensureWalletDeployed on mainnet', () => {
  it('goes on with a wallet that is set up for this website', async () => {
    nowHolds(websiteSettings(mine))
    await expect(ensureWalletDeployed(deploy, WALLET)).resolves.toBeUndefined()
    expect(deploy).not.toHaveBeenCalled()
  })

  it.each(stopped)('stops at a wallet with %s', async (_case, kept, message) => {
    nowHolds(kept())
    const err = await ensureWalletDeployed(deploy, WALLET).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(WalletSettingsError)
    expect((err as Error).message).toBe(message)
    expect(deploy).not.toHaveBeenCalled()
  })

  it('stops when the wallet cannot be read', async () => {
    cannotBeRead()
    await expect(ensureWalletDeployed(deploy, WALLET)).rejects.toThrow(WALLET_NOT_READ_MESSAGE)
    expect(deploy).not.toHaveBeenCalled()
  })

  it('sets a new wallet up, then reads it back before going on', async () => {
    nowHolds(null)
    setsUp(websiteSettings(mine))
    await expect(ensureWalletDeployed(deploy, WALLET)).resolves.toBeUndefined()
    expect(deploy).toHaveBeenCalledTimes(1)
    expect(deploy).toHaveBeenCalledWith(expect.objectContaining({ publicKey: spending.publicKey() }))
    expect(reads).toHaveBeenCalledTimes(2)
  })

  it.each(stopped)('stops when what it reads back has %s', async (_case, kept, message) => {
    nowHolds(null)
    setsUp(kept())
    await expect(ensureWalletDeployed(deploy, WALLET)).rejects.toThrow(message)
  })

  it('looks again for a setup that has not shown yet, and stops if it never does', async () => {
    jest.useFakeTimers()
    nowHolds(null)
    const late = ensureWalletDeployed(deploy, WALLET)
    await jest.advanceTimersByTimeAsync(2_000)
    nowHolds(websiteSettings(mine))
    await jest.advanceTimersByTimeAsync(2_000)
    await expect(late).resolves.toBeUndefined()

    nowHolds(null)
    const never = ensureWalletDeployed(deploy, WALLET).catch((e: unknown) => e)
    await jest.advanceTimersByTimeAsync(10_000)
    expect(((await never) as Error).message).toBe(SETUP_NOT_SEEN_MESSAGE)
  })

  it('reads the wallet again when setting it up fails, as it may be there already', async () => {
    const failsWith = (kept: Kept | null) =>
      deploy.mockImplementation(async () => {
        nowHolds(kept)
        throw new Error('Transaction failed with status: FAILED')
      })
    nowHolds(null)
    failsWith(websiteSettings(mine))
    await expect(ensureWalletDeployed(deploy, WALLET)).resolves.toBeUndefined()

    nowHolds(null)
    failsWith(elsewhere())
    await expect(ensureWalletDeployed(deploy, WALLET)).rejects.toThrow(otherSettingsMessage(WALLET))

    nowHolds(null)
    failsWith(null)
    await expect(ensureWalletDeployed(deploy, WALLET)).rejects.toThrow(SETUP_FAILED_MESSAGE)
  })

  // Breaks: a wallet set up a moment ago in another tab ends in the factory's raw error.
  it('waits for a wallet the factory says is there, until it can be read', async () => {
    jest.useFakeTimers()
    deploy.mockRejectedValue(new Error(REFUSED))

    nowHolds(null)
    const late = ensureWalletDeployed(deploy, WALLET)
    await jest.advanceTimersByTimeAsync(1_000)
    expect(reads).toHaveBeenCalledTimes(2)
    cannotBeRead()
    await jest.advanceTimersByTimeAsync(1_500)
    nowHolds(websiteSettings(mine))
    await jest.advanceTimersByTimeAsync(1_500)
    await expect(late).resolves.toBeUndefined()
    expect(deploy).toHaveBeenCalledTimes(1)

    nowHolds(null)
    const never = ensureWalletDeployed(deploy, WALLET).catch((e: unknown) => e)
    await jest.advanceTimersByTimeAsync(10_000)
    expect(((await never) as Error).message).toBe(SETUP_NOT_SEEN_MESSAGE)
  })

  it.each(stopped)('stops when the wallet the factory says is there has %s', async (_case, kept, message) => {
    nowHolds(null)
    deploy.mockImplementation(async () => {
      nowHolds(kept())
      throw new Error(REFUSED)
    })
    await expect(ensureWalletDeployed(deploy, WALLET)).rejects.toThrow(message)
  })

  it('does not take the same number in the event log for that refusal', async () => {
    const other = new Error('Deploy failed to simulate: HostError: Error(Contract, #2)\n\nEvent log (newest first):\n 0: topics:[error, Error(Contract, #3)]')
    nowHolds(null)
    deploy.mockRejectedValue(other)
    await expect(ensureWalletDeployed(deploy, WALLET)).rejects.toBe(other)
  })

  it('sets nothing up from a page that is not at app.useveilapp.xyz', async () => {
    nowHolds(null)
    const config = walletConfig as { rpId?: string; origin?: string }
    const { rpId, origin } = config
    try {
      for (const page of [{ rpId: 'localhost', origin }, { rpId, origin: 'http://localhost:3000' }, { rpId: undefined, origin: undefined }]) {
        Object.assign(config, page)
        await expect(ensureWalletDeployed(deploy, WALLET)).rejects.toThrow(SETUP_ELSEWHERE_MESSAGE)
      }
    } finally {
      Object.assign(config, { rpId, origin })
    }
    expect(deploy).not.toHaveBeenCalled()
  })
})

describe('getUsableDeployment on mainnet', () => {
  it('tells a new wallet from one that could not be read', async () => {
    nowHolds(null)
    await expect(getUsableDeployment(WALLET)).resolves.toBe('undeployed')
    cannotBeRead()
    await expect(getUsableDeployment(WALLET)).resolves.toBe('unknown')
    await expect(getUsableDeployment(null)).resolves.toBe('unknown')
  })
})

// Names and Veil-ians both top the wallet up through this.
describe('topping the wallet up with USDC on mainnet', () => {
  const topUp = () => topUpWalletUsdc({ walletAddress: WALLET, feePayerKeypair: spending, amountStroops: 50_000_000n, deploy })

  it('sets the wallet up and reads it back before any USDC moves', async () => {
    nowHolds(null)
    setsUp(websiteSettings(mine))
    await expect(topUp()).resolves.toBe('hash')

    expect(deploy).toHaveBeenCalledTimes(1)
    expect(reads).toHaveBeenCalledTimes(2)
    expect(transfer).toHaveBeenCalledTimes(1)
    const moved = transfer.mock.invocationCallOrder[0]
    expect(deploy.mock.invocationCallOrder[0]).toBeLessThan(moved)
    expect(reads.mock.invocationCallOrder[1]).toBeLessThan(moved)
    const { method, args } = transfer.mock.calls[0][0]
    expect([method, ...args.map((arg) => scValToNative(arg))]).toEqual(['transfer', spending.publicKey(), WALLET, 50_000_000n])
  })

  it('moves USDC straight away to a wallet that is set up', async () => {
    nowHolds(websiteSettings(mine))
    await expect(topUp()).resolves.toBe('hash')
    expect(deploy).not.toHaveBeenCalled()
  })

  it.each(stopped)('moves nothing to a wallet with %s', async (_case, kept, message) => {
    nowHolds(kept())
    await expect(topUp()).rejects.toThrow(message)
    nowHolds(null)
    setsUp(kept())
    await expect(topUp()).rejects.toThrow(message)
    expect(transfer).not.toHaveBeenCalled()
  })

  it('waits for a wallet the factory says is there before any USDC moves', async () => {
    jest.useFakeTimers()
    nowHolds(null)
    deploy.mockRejectedValue(new Error(REFUSED))
    const moved = topUp()
    await jest.advanceTimersByTimeAsync(1_000)
    expect(transfer).not.toHaveBeenCalled()
    nowHolds(websiteSettings(mine))
    await jest.advanceTimersByTimeAsync(1_500)
    await expect(moved).resolves.toBe('hash')
    expect(transfer).toHaveBeenCalledTimes(1)
  })

  it('moves nothing when the wallet cannot be read, or cannot be set up', async () => {
    cannotBeRead()
    await expect(topUp()).rejects.toThrow(WALLET_NOT_READ_MESSAGE)
    nowHolds(null)
    deploy.mockRejectedValue(new Error('insufficient balance'))
    await expect(topUp()).rejects.toBeInstanceOf(WalletNotActivatedError)
    expect(transfer).not.toHaveBeenCalled()
  })
})

// Send and Cash out, which leave the setting up to the dashboard.
describe('moving USDC out of the wallet on mainnet, from a screen that cannot set it up', () => {
  const move = () => moveAssetToSpending({ code: 'USDC', issuer: 'GISSUER', balance: '5' } as never, WALLET)

  it('moves it out of a wallet that is set up', async () => {
    nowHolds(websiteSettings(mine))
    await expect(move()).resolves.toBe('hash')
  })

  it.each(stopped)('stops at a wallet with %s', async (_case, kept, message) => {
    nowHolds(kept())
    await expect(move()).rejects.toThrow(message)
    expect(sweep).not.toHaveBeenCalled()
  })

  it('still says when the wallet is not set up yet', async () => {
    nowHolds(null)
    await expect(move()).rejects.toThrow(WALLET_NOT_SET_UP_MESSAGE)
    expect(sweep).not.toHaveBeenCalled()
  })
})

describe('a call another app asks for, on mainnet', () => {
  const preview = () =>
    previewInvoke({ type: 'invoke', contract: StrKey.encodeContract(Buffer.alloc(32, 9)), method: 'go', args: [] } as never, WALLET, {
      id: 'app',
      name: 'App',
      origins: [],
    })
  beforeEach(() => {
    const server = SorobanRpc.Server.prototype
    jest.spyOn(server, 'getAccount').mockImplementation(async () => new Account(spending.publicKey(), '1'))
    jest.spyOn(server, 'getLatestLedger').mockResolvedValue({ sequence: 66_122_771 } as never)
    jest.spyOn(server, 'simulateTransaction').mockResolvedValue({ minResourceFee: '100', result: { auth: [] } } as never)
  })

  it('asks for setup only when the wallet is not there', async () => {
    nowHolds(websiteSettings(mine))
    expect((await preview()).needsSetup).toBe(false)
    nowHolds(null)
    expect((await preview()).needsSetup).toBe(true)
  })

  it.each(stopped)('stops before anything is approved, at a wallet with %s', async (_case, kept, message) => {
    nowHolds(kept())
    await expect(preview()).rejects.toThrow(message)
  })
})
