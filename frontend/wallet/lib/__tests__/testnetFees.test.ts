/**
 * @jest-environment node
 */

/** Testnet's fees: room for rent to move, a fee too large for one transaction, and a fee payer that fills itself up. */
import {
  Account,
  FeeBumpTransaction,
  Keypair,
  Networks,
  Operation,
  SorobanDataBuilder,
  Transaction,
  TransactionBuilder,
  StrKey,
  rpc,
  xdr,
} from '@stellar/stellar-sdk'

import { assembleCall, feeFits, mostItCosts, roomFor, signCall } from '@veil/testnet-fees'

import { signAndSubmitSorobanXdr } from '../sorobanTx'
import { MAX_TESTNET_FEE_STROOPS } from '../testnetPayer'
import { storageIsDear } from '../testnetStorage'
import { feeOf } from '../yield/ready'
import type { VeilNetwork } from '../network'

const XLM = 10_000_000
const key = Keypair.random()
const contract = StrKey.encodeContract(Buffer.alloc(32, 3))

const raw = (networkPassphrase: string = Networks.TESTNET) =>
  new TransactionBuilder(new Account(key.publicKey(), '7'), { fee: '100', networkPassphrase })
    .addOperation(Operation.invokeContractFunction({ contract, function: 'open', args: [] }))
    .setTimeout(60)
    .build()

const simulated = (resourceFee: number) =>
  ({
    _parsed: true,
    id: '1',
    latestLedger: 1,
    events: [],
    transactionData: new SorobanDataBuilder().setResources(5, 6, 7).setResourceFee(resourceFee),
    minResourceFee: String(resourceFee),
    result: { auth: [], retval: xdr.ScVal.scvVoid() },
  }) as unknown as rpc.Api.SimulateTransactionSuccessResponse

const resourceFeeOf = (tx: Transaction) => Number(tx.toEnvelope().v1().tx().ext().sorobanData().resourceFee().toString())

// Breaks: at ten times the rent of 22 December 2026 a call fails for want of room, or needs more than an account or
// Veil's own fee payer has. See roomFor for the figures.
it('leaves room for what rises while a call waits, at that day’s rent and at ten times it', () => {
  for (const times of [1, 10]) {
    // 36 ledgers more to pay for, in a call that asked next to nothing.
    expect(roomFor(6_000)).toBeGreaterThan(36 * 160_000 * times)
    // Two steps up of the price itself, in the dearest call.
    const dearest = 175 * XLM * times
    expect(roomFor(dearest)).toBeGreaterThan(dearest * 0.025)
    expect(dearest + roomFor(dearest)).toBeLessThan(MAX_TESTNET_FEE_STROOPS)
  }
})

describe('a testnet transaction', () => {
  // Breaks: closing a perps trade fails on chain with INSUFFICIENT_REFUNDABLE_FEE, as on 22 December 2026.
  it('offers more than the simulation found, so rent may rise on the way', () => {
    const tx = assembleCall(raw(), simulated(21_057))
    expect(resourceFeeOf(tx)).toBe(21_057 + 10 * XLM + 2_106)
    expect(mostItCosts(tx)).toBe(21_057 + 10 * XLM + 2_106 + 100)
    expect(tx.toEnvelope().v1().tx().ext().sorobanData().resources().instructions()).toBe(5)
    expect(tx.source).toBe(key.publicKey())
    expect(tx.sequence).toBe('8')
    const signed = signCall(tx, key)
    expect(signed).toBe(tx)
    expect(signed.signatures).toHaveLength(1)
  })

  // Breaks: at ten times the rent of 22 December 2026 an agent's first payment cannot even be written.
  it.each([95 * XLM, 500 * XLM, 3_000 * XLM])('can be signed and written at a fee of %i stroops', (resourceFee) => {
    const tx = assembleCall(raw(), simulated(resourceFee))
    expect(resourceFeeOf(tx)).toBe(resourceFee + roomFor(resourceFee))
    const signed = signCall(tx, key)
    const back = TransactionBuilder.fromXDR(signed.toEnvelope().toXDR('base64'), Networks.TESTNET)
    const large = resourceFee > 429 * XLM
    expect(back instanceof FeeBumpTransaction).toBe(large)
    expect(Number(back.fee)).toBe(mostItCosts(tx))
    expect(Number(back.fee)).toBe(resourceFee + roomFor(resourceFee) + (large ? 200 : 100))
    if (back instanceof FeeBumpTransaction) {
      expect(back.feeSource).toBe(key.publicKey())
      expect(key.verify(back.innerTransaction.hash(), back.innerTransaction.signatures[0].signature())).toBe(true)
    }
    expect(key.verify(back.hash(), back.signatures[0].signature())).toBe(true)
  })

  it('is assembled the same again from its own envelope, as Yield does with what it built', () => {
    for (const fee of [2 * XLM, 950 * XLM]) {
      const once = assembleCall(raw(), simulated(fee))
      const again = assembleCall(new Transaction(once.toEnvelope(), Networks.TESTNET), simulated(fee))
      expect(again.toXDR()).toBe(once.toXDR())
      expect(feeOf(once.toXDR(), { networkPassphrase: Networks.TESTNET } as VeilNetwork)).toBe(BigInt(mostItCosts(once)))
    }
  })

  it('knows a fee that does not fit', () => {
    expect(feeFits(simulated(429 * XLM))).toBe(true)
    expect(feeFits(simulated(430 * XLM))).toBe(false)
  })
})

describe('signAndSubmitSorobanXdr', () => {
  const send = (networkPassphrase: string, resourceFee: number) => {
    const server = rpc.Server.prototype
    jest.spyOn(server, 'simulateTransaction').mockResolvedValue(simulated(resourceFee))
    jest.spyOn(server, 'getTransaction').mockResolvedValue({ status: 'SUCCESS' } as never)
    const sent = jest.spyOn(server, 'sendTransaction').mockResolvedValue({ status: 'PENDING', hash: 'ab' } as never)
    const done = signAndSubmitSorobanXdr({
      xdr: raw(networkPassphrase).toXDR(), signerSecret: key.secret(), rpcUrl: 'https://rpc.example.com', networkPassphrase,
    })
    return { done, sent }
  }
  afterEach(() => jest.restoreAllMocks())

  it('pays what testnet asks, in a fee bump when it must', async () => {
    const { done, sent } = send(Networks.TESTNET, 950 * XLM)
    expect(await done).toBe('ab')
    expect(sent.mock.calls[0][0]).toBeInstanceOf(FeeBumpTransaction)
  })

  // Breaks: a mainnet transaction offers more than its simulation asked for, with real money.
  it('offers mainnet exactly what the simulation found, and never a fee as large as testnet’s', async () => {
    const { done, sent } = send(Networks.PUBLIC, 660_000)
    await done
    expect((sent.mock.calls[0][0] as Transaction).fee).toBe('660100')
    jest.restoreAllMocks()
    const large = send(Networks.PUBLIC, 950 * XLM)
    await expect(large.done).rejects.toThrow()
    expect(large.sent).not.toHaveBeenCalled()
  })
})

describe('refillWhenLow', () => {
  const realFetch = global.fetch
  const holding = (xlm: number) => ({ getAccountEntry: jest.fn(async () => ({ balance: () => BigInt(xlm * XLM) })) })
  /** A fresh copy each time: it remembers for a minute that Friendbot did not help. */
  const fresh = () => {
    let refill!: typeof import('../testnetPayer').refillWhenLow
    jest.isolateModules(() => {
      refill = (jest.requireActual('../testnetPayer') as typeof import('../testnetPayer')).refillWhenLow
    })
    return refill
  }
  const friendbot = (status: number) => {
    const stub = jest.fn(async (_url: string) => new Response('{}', { status }))
    global.fetch = stub as unknown as typeof fetch
    return stub
  }
  beforeEach(() => jest.spyOn(console, 'warn').mockImplementation(() => undefined))
  afterEach(() => {
    global.fetch = realFetch
    jest.restoreAllMocks()
  })

  it('asks Friendbot for more below 5,000 XLM, and not above', async () => {
    const stub = friendbot(200)
    const refill = fresh()
    await refill(holding(5_000) as never, key.publicKey())
    expect(stub).not.toHaveBeenCalled()
    await refill(holding(4_999) as never, key.publicKey())
    expect(stub.mock.calls.map(([url]) => url)).toEqual([`https://friendbot.stellar.org/?addr=${key.publicKey()}`])
  })

  // Breaks: every call waits on a Friendbot that is down, or fails with it while the account still has money.
  it('goes on without Friendbot, and leaves it alone for a minute', async () => {
    const stub = friendbot(503)
    const refill = fresh()
    await refill(holding(10) as never, key.publicKey())
    await refill(holding(10) as never, key.publicKey())
    expect(stub).toHaveBeenCalledTimes(1)
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000)
    await refill(holding(10) as never, key.publicKey())
    expect(stub).toHaveBeenCalledTimes(2)
  })
})

describe('storageIsDear', () => {
  const network = (gigabytes: number) => {
    const cost = new xdr.ConfigSettingContractLedgerCostV0({
      ledgerMaxDiskReadEntries: 1, ledgerMaxDiskReadBytes: 1, ledgerMaxWriteLedgerEntries: 1, ledgerMaxWriteBytes: 1,
      txMaxDiskReadEntries: 1, txMaxDiskReadBytes: 1, txMaxWriteLedgerEntries: 1, txMaxWriteBytes: 1,
      feeDiskReadLedgerEntry: new xdr.Int64(1), feeWriteLedgerEntry: new xdr.Int64(1), feeDiskRead1Kb: new xdr.Int64(1),
      sorobanStateTargetSizeBytes: new xdr.Int64(7_000_000_000),
      rentFee1KbSorobanStateSizeLow: new xdr.Int64(-17_000),
      rentFee1KbSorobanStateSizeHigh: new xdr.Int64(10_000),
      sorobanStateRentFeeGrowthFactor: 5_000,
    })
    const size = new xdr.Uint64(gigabytes * 1e9)
    const entries = [
      { val: xdr.LedgerEntryData.configSetting(xdr.ConfigSettingEntry.configSettingContractLedgerCostV0(cost)) },
      { val: xdr.LedgerEntryData.configSetting(xdr.ConfigSettingEntry.configSettingLiveSorobanStateSizeWindow([size, size])) },
    ]
    return { getLedgerEntries: async () => ({ latestLedger: 1, entries }) } as unknown as rpc.Server
  }

  it('is so above the target size, and not below it', async () => {
    expect(await storageIsDear(network(7.102))).toBe(true)
    expect(await storageIsDear(network(6.9))).toBe(false)
    expect(await storageIsDear(network(3))).toBe(false)
  })

  it('is not claimed when it cannot be read', async () => {
    const down = { getLedgerEntries: async () => Promise.reject(new Error('offline')) } as unknown as rpc.Server
    expect(await storageIsDear(down)).toBe(false)
  })
})
