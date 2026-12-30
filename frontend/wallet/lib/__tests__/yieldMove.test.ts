/**
 * @jest-environment node
 *
 * Putting Blend's test USDC into a Blend pool or DeFindex's vault, taking all
 * of it out, and moving it from one to the other: the calls sent and their
 * minimums, the four ways a move ends, what lib/blendDeposits.ts keeps, and
 * how a transaction the network did not confirm is looked up later.
 *
 * The chain is played by a small model below, with the live numbers in
 * fixtures/yield-testnet.json, read on 18 December 2026.
 */
import {
  Account,
  Address,
  Keypair,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  rpc as SorobanRpc,
  scValToNative,
  xdr,
  type Operation,
  type Transaction,
} from '@stellar/stellar-sdk'

import fixtures from './fixtures/yield-testnet.json'
import { buildBlendSubmitXdr, loadPool } from '../blend'
import { depositedInto, recordDeposit } from '../blendDeposits'
import { getNetwork } from '../network'
import { UnconfirmedTransactionError } from '../txUnconfirmed'
import { BLEND_LENDING_POOLS_TESTNET, BLEND_TEST_USDC, DEFINDEX_USDC_VAULT_TESTNET } from '../yield/testnet'
import { halfMoveOf, keepHalfMove } from '../yield/unfinished'
import {
  finishMove,
  moveAll,
  putIn,
  readHeld,
  readVaultAssets,
  sentOutcome,
  supplyRequest,
  takeOutAll,
  vaultDepositInvested,
  vaultDepositXdr,
  vaultWithdrawXdr,
  type YieldPlace,
} from '../yield/move'

// The SDK ships as ES modules, which this test runner does not load; the
// numbers are the pool contract's own (`RequestType` in pool/src/pool/actions.rs).
jest.mock('@blend-capital/blend-sdk', () => ({
  PoolV1: {},
  PoolV2: {},
  PoolContractV1: class {},
  PoolContractV2: class {},
  RequestType: { Supply: 0, Withdraw: 1 },
}))
jest.mock('../network', () => {
  const testnet = {
    name: 'testnet',
    rpcUrl: 'https://rpc.invalid',
    horizonUrl: 'https://horizon.invalid',
    networkPassphrase: 'Test SDF Network ; September 2015',
  }
  return { getNetwork: jest.fn(() => testnet), getNetworkName: () => 'testnet' }
})
// Pools are read and built through the SDK, so those two are played below.
jest.mock('../blend', () => ({
  ...jest.requireActual('../blend'),
  loadPool: jest.fn(),
  buildBlendSubmitXdr: jest.fn(),
}))
const mockApprove = jest.fn()
jest.mock('../passkeyAuth', () => ({ requirePasskey: () => mockApprove() }))
const mockPayer = jest.fn()
jest.mock('../passkeySigner', () => ({ getFeePayerKeypair: () => mockPayer() }))
const mockSend = jest.fn()
// Its hash is given just before it is sent, as lib/sorobanTx.ts does: the model numbers its transactions.
jest.mock('../sorobanTx', () => ({
  signAndSubmitSorobanXdr: (given: { onSending?: (sent: object) => void }) => {
    given.onSending?.({ hash: hashOf(mockSend.mock.calls.length + 1), validUntil: VALID_UNTIL })
    return mockSend(given)
  },
}))

const PASSPHRASE = 'Test SDF Network ; September 2015'
const USDC = BLEND_TEST_USDC.contract
const [OLDER, NEWER] = BLEND_LENDING_POOLS_TESTNET
const POOL = NEWER.id
const VAULT = DEFINDEX_USDC_VAULT_TESTNET.id
const pool: YieldPlace = { kind: 'pool', id: POOL, asset: USDC }
/** TestnetV2: only to take money out of. */
const olderPool: YieldPlace = { kind: 'pool', id: OLDER.id, asset: USDC }
const vault: YieldPlace = { kind: 'vault', id: VAULT, asset: USDC }

const scval = (base64: string) => xdr.ScVal.fromXDR(base64, 'base64')
const i128 = (value: bigint) => nativeToScVal(value, { type: 'i128' })
const parse = (built: string) => TransactionBuilder.fromXDR(built, PASSPHRASE) as Transaction
/** The contract call a transaction makes. */
const callIn = (tx: Transaction) => (tx.operations[0] as Operation.InvokeHostFunction).func.invokeContract()
/** The plain values a transaction's contract call was given. */
const argsOf = (built: string) => callIn(parse(built)).args().map((arg) => scValToNative(arg))
/** The hash the model gives the nth transaction sent. */
const hashOf = (n: number) => n.toString(16).padStart(64, '0')
/** A contract id made up for a test, never one that is deployed. */
const madeUpContract = (fill: number) => StrKey.encodeContract(Buffer.alloc(32, fill))
/** One entry of a vault's get_assets answer: an asset, with no strategies. */
const holding = (asset: string) =>
  xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('address'), val: new Address(asset).toScVal() }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('strategies'), val: xdr.ScVal.scvVec([]) }),
  ])

/** Shares a holder had in DeFindex's vault, and what get_asset_amounts_per_shares said they paid. */
const SHARES = scValToNative(scval(fixtures.vaultShares)) as bigint
const [WORTH] = scValToNative(scval(fixtures.vaultWorth)) as bigint[]
/** A TestnetV2 position read just before a withdraw-all, and what the withdrawal paid: a stroop less. */
const POOL_VALUE = BigInt(fixtures.poolValueBefore)
const POOL_PAID = BigInt(fixtures.poolPaid)

/** The chain as these tests play it, for one spending account. */
interface Chain {
  /** The spending account's Blend test USDC. */
  usdc: bigint
  /** Answers for the next reads of that balance, ahead of `usdc`: a stale one, or null for a read that fails. */
  balanceReads: (bigint | null)[]
  /** Its position in the pool, in USDC, and the pool's status number. */
  poolValue: bigint
  poolStatus: number
  /** Its vault shares, what they pay, and the vault's get_assets answer. */
  vaultShares: bigint
  vaultWorth: bigint
  vaultAssets: xdr.ScVal
  /** A payment from someone else that lands with a withdrawal. */
  incoming: bigint
  /** What the next deposit or withdrawal fails with, as lib/sorobanTx.ts throws it. */
  failDeposit: string | null
  failWithdraw: string | null
  /**
   * A deposit or withdrawal the network does not confirm (lib/txUnconfirmed.ts):
   * it throws as lib/sorobanTx.ts does after its wait, having gone through when
   * `landed`, or not yet when not.
   */
  unconfirmed: { step: 'deposit' | 'withdraw'; landed: boolean } | null
}

/** The last moment a transaction the model sends can go through, in Unix seconds. */
const VALID_UNTIL = 1_800_000_090
/** What lib/sorobanTx.ts throws when the network has not confirmed `hash` in time. */
const notConfirmed = (hash: string) =>
  new UnconfirmedTransactionError('Transaction timed out - check status manually', hash, VALID_UNTIL)

let chain: Chain
const chainWith = (change: Partial<Chain>): Chain => ({
  usdc: 0n,
  balanceReads: [],
  poolValue: 0n,
  poolStatus: 1,
  vaultShares: 0n,
  vaultWorth: 0n,
  vaultAssets: scval(fixtures.vaultAssets),
  incoming: 0n,
  failDeposit: null,
  failWithdraw: null,
  unconfirmed: null,
  ...change,
})

/** Answers every read as `chain` stands when it is asked. */
function readingChain(): void {
  jest.spyOn(SorobanRpc.Server.prototype, 'simulateTransaction').mockImplementation(async (tx) => {
    const call = callIn(tx as Transaction)
    const contract = Address.fromScAddress(call.contractAddress()).toString()
    const fn = call.functionName().toString()
    const args = call.args().map((arg) => scValToNative(arg))
    let retval: xdr.ScVal | null = null
    if (contract === USDC && fn === 'balance') {
      const read = chain.balanceReads.length > 0 ? chain.balanceReads.shift() : chain.usdc
      retval = read === null || read === undefined ? null : i128(read)
    } else if (contract === VAULT && fn === 'get_assets') {
      retval = chain.vaultAssets
    } else if (contract === VAULT && fn === 'balance') {
      retval = i128(chain.vaultShares)
    } else if (contract === VAULT && fn === 'get_asset_amounts_per_shares' && args[0] === chain.vaultShares) {
      retval = xdr.ScVal.scvVec([i128(chain.vaultWorth)])
    }
    // A Stellar asset contract refuses the balance of an account without a trustline with #13.
    return (retval ? { transactionData: {}, result: { retval } } : { error: 'HostError: Error(Contract, #13)' }) as never
  })
  jest.spyOn(SorobanRpc.Server.prototype, 'getAccount').mockImplementation(async (address: string) => new Account(address, '10'))
  jest.mocked(loadPool).mockImplementation(
    async () =>
      ({
        id: POOL,
        metadata: { status: chain.poolStatus },
        reserves: new Map([[USDC, { assetId: USDC }]]),
        loadUser: async () => ({ getSupply: () => chain.poolValue }),
      }) as never,
  )
}

/** Takes each transaction sent as the chain would, and answers getTransaction with what each returned. */
function sendingToChain(): void {
  const returned = new Map<string, xdr.ScVal>()
  // A pool submit, as the stand-in for buildBlendSubmitXdr writes it.
  jest.mocked(buildBlendSubmitXdr).mockImplementation(async ({ requests }) =>
    JSON.stringify({ type: requests[0].request_type, amount: requests[0].amount.toString() }),
  )
  mockSend.mockImplementation(async ({ xdr: built }: { xdr: string }) => {
    const hash = hashOf(mockSend.mock.calls.length)
    /** Before the step: the error it fails with, or an unconfirmed one that has not landed. */
    const before = (step: 'deposit' | 'withdraw') => {
      const failed = step === 'deposit' ? chain.failDeposit : chain.failWithdraw
      if (failed) throw new Error(failed)
      if (chain.unconfirmed?.step === step && !chain.unconfirmed.landed) throw notConfirmed(hash)
    }
    /** After it: an unconfirmed one that landed still throws, as the network never said. */
    const after = (step: 'deposit' | 'withdraw') => {
      if (chain.unconfirmed?.step === step) throw notConfirmed(hash)
      return hash
    }
    if (built.startsWith('{')) {
      const request = JSON.parse(built) as { type: number; amount: string }
      if (request.type === 0) {
        before('deposit')
        chain.usdc -= BigInt(request.amount)
        chain.poolValue += BigInt(request.amount)
        returned.set(hash, scval(fixtures.poolSupply))
        return after('deposit')
      }
      before('withdraw')
      // A stroop less than the value read just before, as TestnetV2 paid.
      chain.usdc += chain.poolValue - 1n + chain.incoming
      chain.poolValue = 0n
      returned.set(hash, scval(fixtures.poolWithdrawAll))
      return after('withdraw')
    }
    const call = callIn(parse(built))
    const args = call.args().map((arg) => scValToNative(arg))
    if (call.functionName().toString() === 'deposit') {
      before('deposit')
      const [amount] = args[0] as bigint[]
      chain.usdc -= amount
      chain.vaultShares += amount
      chain.vaultWorth += amount
      returned.set(hash, scval(fixtures.vaultDeposit))
      return after('deposit')
    }
    before('withdraw')
    const paid = chain.vaultWorth
    chain.usdc += paid + chain.incoming
    chain.vaultShares = 0n
    chain.vaultWorth = 0n
    returned.set(hash, xdr.ScVal.scvVec([i128(paid)]))
    return after('withdraw')
  })
  jest.spyOn(SorobanRpc.Server.prototype, 'getTransaction').mockImplementation(async (hash: string) => {
    const returnValue = returned.get(hash)
    return (
      returnValue
        ? { status: SorobanRpc.Api.GetTransactionStatus.SUCCESS, returnValue }
        : { status: SorobanRpc.Api.GetTransactionStatus.NOT_FOUND }
    ) as never
  })
}

// Enough of window.localStorage for lib/blendDeposits.ts: its keys are its own properties, as in a browser.
const stored: Record<string, string> = {}
beforeAll(() => {
  const methods = {
    getItem: (name: string) => stored[name] ?? null,
    setItem: (name: string, value: string) => void (stored[name] = value),
    removeItem: (name: string) => void delete stored[name],
  }
  const localStorage = Object.setPrototypeOf(stored, methods) as Storage
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage } })
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: localStorage })
})
afterAll(() => {
  delete (globalThis as { window?: unknown }).window
})

let payer: Keypair
let owner: string

beforeEach(() => {
  for (const name of Object.keys(stored)) delete stored[name]
  payer = Keypair.random()
  owner = payer.publicKey()
  chain = chainWith({})
  mockPayer.mockReset().mockReturnValue(payer)
  mockApprove.mockReset().mockResolvedValue(undefined)
  mockSend.mockReset()
  jest.mocked(loadPool).mockReset()
  jest.mocked(buildBlendSubmitXdr).mockReset()
  readingChain()
  sendingToChain()
})
afterEach(() => jest.restoreAllMocks())

describe('the calls', () => {
  it('reads the vault as it answered on testnet: Blend’s test USDC alone, and what the shares pay', async () => {
    expect(await readVaultAssets(VAULT)).toEqual([USDC])
    chain = chainWith({ vaultShares: SHARES, vaultWorth: WORTH })
    expect(await readHeld(vault, owner)).toBe(WORTH)
    // On testnet the vault paid exactly what get_asset_amounts_per_shares said.
    expect(scValToNative(scval(fixtures.vaultWithdraw))).toEqual([WORTH])
  })

  it('deposits into the vault with invest true, and the whole amount as the minimum', () => {
    const call = callIn(parse(vaultDepositXdr(new Account(owner, '1'), VAULT, 100_000_000n)))
    expect(Address.fromScAddress(call.contractAddress()).toString()).toBe(VAULT)
    expect(call.functionName().toString()).toBe('deposit')
    expect(call.args().map((arg) => arg.switch().name)).toEqual(['scvVec', 'scvVec', 'scvAddress', 'scvBool'])
    expect(call.args().map((arg) => scValToNative(arg))).toEqual([[100_000_000n], [100_000_000n], owner, true])
  })

  it('withdraws shares for at least what they pay less 1%: 249999999 gives 247499999', () => {
    const call = callIn(parse(vaultWithdrawXdr(new Account(owner, '1'), VAULT, SHARES, WORTH)))
    expect(Address.fromScAddress(call.contractAddress()).toString()).toBe(VAULT)
    expect(call.functionName().toString()).toBe('withdraw')
    expect(call.args().map((arg) => arg.switch().name)).toEqual(['scvI128', 'scvVec', 'scvAddress'])
    expect(call.args().map((arg) => scValToNative(arg))).toEqual([SHARES, [247_499_999n], owner])
  })

  it('supplies a pool with request type 0', () => {
    expect(supplyRequest(USDC, 100_000_000n)).toEqual({ request_type: 0, address: USDC, amount: 100_000_000n })
  })

  it('reads from a vault deposit’s answer whether the vault passed it on to its strategy', () => {
    // On testnet the strategy held nothing, so the deposit stayed idle in the vault.
    expect(vaultDepositInvested(scValToNative(scval(fixtures.vaultDeposit)))).toBe(false)
    const strategy = madeUpContract(9)
    expect(
      vaultDepositInvested([[5n], 5n, [{ asset: USDC, strategy_allocations: [{ amount: 5n, paused: false, strategy_address: strategy }] }]]),
    ).toBe(true)
    expect(vaultDepositInvested([[5n], 5n, [{ asset: USDC, strategy_allocations: [null] }]])).toBe(false)
    expect(vaultDepositInvested([[5n], 5n, null])).toBe(false)
    // A pool answers with positions, not this.
    expect(vaultDepositInvested(scValToNative(scval(fixtures.poolSupply)))).toBeNull()
    expect(vaultDepositInvested('5')).toBeNull()
  })
})

describe('putting money in', () => {
  it('supplies a pool from the spending account after one approval, and records what went in', async () => {
    chain = chainWith({ usdc: 500_000_000n })
    expect(await putIn(pool, 100_000_000n)).toEqual({ hash: hashOf(1), amount: 100_000_000n, invested: null })
    expect(mockApprove).toHaveBeenCalledTimes(1)
    expect(jest.mocked(buildBlendSubmitXdr)).toHaveBeenCalledWith({
      poolId: POOL,
      sourceAddress: owner,
      fromAddress: owner,
      toAddress: owner,
      spenderAddress: owner,
      requests: [{ request_type: 0, address: USDC, amount: 100_000_000n }],
    })
    expect(mockSend).toHaveBeenCalledTimes(1)
    expect(mockSend).toHaveBeenCalledWith(
      expect.objectContaining({ signerSecret: payer.secret(), rpcUrl: 'https://rpc.invalid', networkPassphrase: PASSPHRASE }),
    )
    expect(chain).toMatchObject({ usdc: 400_000_000n, poolValue: 100_000_000n })
    expect(depositedInto(owner, POOL, USDC)).toBe(100_000_000n)
  })

  it('records a pool position that already held money this device did not see as unknown', async () => {
    chain = chainWith({ usdc: 500_000_000n, poolValue: 40_000_000n })
    await putIn(pool, 100_000_000n)
    expect(depositedInto(owner, POOL, USDC)).toBeNull()
  })

  it('deposits into the vault, and says the vault left it idle', async () => {
    chain = chainWith({ usdc: 500_000_000n })
    expect(await putIn(vault, 100_000_000n)).toEqual({ hash: hashOf(1), amount: 100_000_000n, invested: false })
    expect(mockSend).toHaveBeenCalledTimes(1)
    expect(callIn(parse(mockSend.mock.calls[0][0].xdr)).functionName().toString()).toBe('deposit')
    expect(argsOf(mockSend.mock.calls[0][0].xdr)).toEqual([[100_000_000n], [100_000_000n], owner, true])
    // A vault's shares say what they are worth, so nothing is kept for one.
    expect(depositedInto(owner, VAULT, USDC)).toBeNull()
  })

  it('refuses before the passkey: more than the account holds, an unreadable balance, a frozen pool, a vault holding anything else', async () => {
    chain = chainWith({ usdc: 5n })
    await expect(putIn(pool, 100n)).rejects.toThrow('Your spending account holds 0.0000005 USDC (Blend test), less than 0.00001.')
    chain = chainWith({ usdc: 500_000_000n, balanceReads: [null] })
    await expect(putIn(pool, 100n)).rejects.toThrow(
      "Could not read your spending account's USDC (Blend test). It may hold none yet. Nothing was sent.",
    )
    chain = chainWith({ usdc: 500_000_000n, poolStatus: 4 })
    await expect(putIn(pool, 100n)).rejects.toThrow('This pool is frozen. It is not taking deposits or lending.')
    const other = madeUpContract(7)
    chain = chainWith({ usdc: 500_000_000n, vaultAssets: xdr.ScVal.scvVec([holding(other)]) })
    await expect(putIn(vault, 100n)).rejects.toThrow('This vault does not hold USDC (Blend test) alone, so Veil does not use it.')
    chain = chainWith({ usdc: 500_000_000n, vaultAssets: xdr.ScVal.scvVec([holding(USDC), holding(other)]) })
    await expect(putIn(vault, 100n)).rejects.toThrow('This vault does not hold USDC (Blend test) alone, so Veil does not use it.')
    await expect(putIn(pool, 0n)).rejects.toThrow('Enter how much to put in.')
    expect(mockApprove).not.toHaveBeenCalled()
    expect(mockSend).not.toHaveBeenCalled()
  })

  // Breaks: a tab still open on the older screen, or a kept choice, puts new money into TestnetV2.
  it('puts nothing into TestnetV2, straight or by a move, and says what can still be done there', async () => {
    const closed = 'Veil no longer puts money into TestnetV2. You can take money out of it, or move it.'
    chain = chainWith({ usdc: 500_000_000n, vaultShares: SHARES, vaultWorth: WORTH })
    await expect(putIn(olderPool, 100_000_000n)).rejects.toThrow(closed)
    await expect(moveAll(vault, olderPool)).rejects.toThrow(closed)
    // A move into it that this browser kept half done is not offered again: its money is in the spending account.
    const half = { fromName: 'DeFindex USDC vault', to: olderPool, toName: OLDER.name, amount: 100_000_000n, withdrawHash: hashOf(9), first: null, error: '', sent: null }
    expect(keepHalfMove(owner, half)).toBe(true)
    expect(halfMoveOf(owner)).toBeNull()
    await expect(finishMove({ to: olderPool, amount: 100_000_000n })).rejects.toThrow('Nothing was sent.')
    expect(mockApprove).not.toHaveBeenCalled()
    expect(mockSend).not.toHaveBeenCalled()
  })

  it('sends nothing when the passkey is cancelled', async () => {
    chain = chainWith({ usdc: 500_000_000n })
    mockApprove.mockRejectedValue(new Error('The passkey prompt was closed.'))
    await expect(putIn(pool, 100_000_000n)).rejects.toThrow('The passkey prompt was closed.')
    expect(mockSend).not.toHaveBeenCalled()
    expect(depositedInto(owner, POOL, USDC)).toBeNull()
  })
})

describe('taking everything out', () => {
  it('withdraws a whole pool position with twice the value read just before, and forgets what went in', async () => {
    chain = chainWith({ poolValue: POOL_VALUE })
    recordDeposit(owner, POOL, USDC, 120_000_000n, 0n)
    expect(await takeOutAll(pool)).toEqual({ hash: hashOf(1), amount: POOL_PAID })
    expect(jest.mocked(buildBlendSubmitXdr).mock.calls.map(([params]) => params.requests)).toEqual([
      [{ request_type: 1, address: USDC, amount: 242_818_918n }],
    ])
    expect(mockApprove).toHaveBeenCalledTimes(1)
    expect(chain.poolValue).toBe(0n)
    expect(depositedInto(owner, POOL, USDC)).toBeNull()
  })

  it('takes everything out of TestnetV2 too', async () => {
    chain = chainWith({ poolValue: POOL_VALUE })
    expect(await takeOutAll(olderPool)).toEqual({ hash: hashOf(1), amount: POOL_PAID })
    expect(jest.mocked(buildBlendSubmitXdr).mock.calls.map(([params]) => [params.poolId, params.requests])).toEqual([
      [OLDER.id, [{ request_type: 1, address: USDC, amount: 242_818_918n }]],
    ])
  })

  it('withdraws every vault share, and takes what the vault paid from its answer', async () => {
    // 1,000 more arrive from elsewhere with the withdrawal: the balance change would count them.
    chain = chainWith({ vaultShares: SHARES, vaultWorth: WORTH, incoming: 1_000n })
    expect(await takeOutAll(vault)).toEqual({ hash: hashOf(1), amount: WORTH })
    expect(mockSend).toHaveBeenCalledTimes(1)
    expect(callIn(parse(mockSend.mock.calls[0][0].xdr)).functionName().toString()).toBe('withdraw')
    expect(argsOf(mockSend.mock.calls[0][0].xdr)).toEqual([SHARES, [247_499_999n], owner])
  })

  it('refuses, before the passkey, a place that holds nothing of the account’s, and a vault that holds anything else', async () => {
    await expect(takeOutAll(pool)).rejects.toThrow('Nothing of yours is in that place.')
    await expect(takeOutAll(vault)).rejects.toThrow('Nothing of yours is in that place.')
    chain = chainWith({ vaultShares: SHARES, vaultWorth: WORTH, vaultAssets: xdr.ScVal.scvVec([holding(USDC), holding(madeUpContract(6))]) })
    await expect(takeOutAll(vault)).rejects.toThrow('This vault does not hold USDC (Blend test) alone, so Veil does not use it.')
    expect(mockApprove).not.toHaveBeenCalled()
    expect(mockSend).not.toHaveBeenCalled()
  })
})

describe('moving everything from one place to another', () => {
  it('moves the vault’s USDC into a pool after one approval, putting in what the vault paid', async () => {
    // 7 stroops were in the spending account already, and 1,000 more arrive from elsewhere with the withdrawal.
    chain = chainWith({ usdc: 7n, vaultShares: SHARES, vaultWorth: WORTH, incoming: 1_000n })
    expect(await moveAll(vault, pool)).toEqual({
      status: 'moved',
      amount: WORTH,
      withdrawHash: hashOf(1),
      depositHash: hashOf(2),
      invested: null,
    })
    expect(mockApprove).toHaveBeenCalledTimes(1)
    expect(mockSend).toHaveBeenCalledTimes(2)
    expect(callIn(parse(mockSend.mock.calls[0][0].xdr)).functionName().toString()).toBe('withdraw')
    expect(jest.mocked(buildBlendSubmitXdr).mock.calls.map(([params]) => params.requests)).toEqual([
      [{ request_type: 0, address: USDC, amount: WORTH }],
    ])
    expect(chain).toMatchObject({ usdc: 1_007n, poolValue: WORTH, vaultShares: 0n })
    expect(depositedInto(owner, POOL, USDC)).toBe(WORTH)
  })

  it('moves a pool position into the vault, putting in the balance change, since a pool answers with positions', async () => {
    chain = chainWith({ poolValue: POOL_VALUE })
    recordDeposit(owner, POOL, USDC, 120_000_000n, 0n)
    expect(await moveAll(pool, vault)).toEqual({
      status: 'moved',
      amount: POOL_PAID,
      withdrawHash: hashOf(1),
      depositHash: hashOf(2),
      invested: false,
    })
    expect(mockApprove).toHaveBeenCalledTimes(1)
    expect(argsOf(mockSend.mock.calls[1][0].xdr)).toEqual([[POOL_PAID], [POOL_PAID], owner, true])
    expect(chain).toMatchObject({ usdc: 0n, poolValue: 0n, vaultWorth: POOL_PAID })
    expect(depositedInto(owner, POOL, USDC)).toBeNull()
  })

  it('moves everything out of TestnetV2 into the pool that takes deposits', async () => {
    chain = chainWith({ poolValue: POOL_VALUE })
    expect(await moveAll(olderPool, pool)).toMatchObject({ status: 'moved', amount: POOL_PAID })
    expect(jest.mocked(buildBlendSubmitXdr).mock.calls.map(([params]) => [params.poolId, params.requests[0].request_type])).toEqual([
      [OLDER.id, 1],
      [POOL, 0],
    ])
  })

  it('when the first fails, nothing moved: nothing else is sent, and the record stays', async () => {
    chain = chainWith({ poolValue: POOL_VALUE, failWithdraw: 'Transaction failed: txFAILED' })
    recordDeposit(owner, POOL, USDC, 120_000_000n, 0n)
    expect(await moveAll(pool, vault)).toEqual({ status: 'withdraw-failed', error: 'Transaction failed: txFAILED' })
    expect(mockSend).toHaveBeenCalledTimes(1)
    expect(chain).toMatchObject({ usdc: 0n, poolValue: POOL_VALUE })
    expect(depositedInto(owner, POOL, USDC)).toBe(120_000_000n)
  })

  it('when the second fails, the money waits in the spending account, with the deposit still to make', async () => {
    chain = chainWith({ poolValue: POOL_VALUE, failDeposit: 'Simulation failed: HostError: Error(Contract, #118)' })
    recordDeposit(owner, POOL, USDC, 120_000_000n, 0n)
    const result = await moveAll(pool, vault)
    expect(result).toEqual({
      status: 'deposit-failed',
      withdrawHash: hashOf(1),
      error: 'Simulation failed: HostError: Error(Contract, #118)',
      unfinished: { to: vault, amount: POOL_PAID },
      sent: null,
    })
    // The deposit it tried was for what arrived.
    expect(mockSend).toHaveBeenCalledTimes(2)
    expect(argsOf(mockSend.mock.calls[1][0].xdr)).toEqual([[POOL_PAID], [POOL_PAID], owner, true])
    expect(chain).toMatchObject({ usdc: POOL_PAID, poolValue: 0n, vaultWorth: 0n })
    expect(depositedInto(owner, POOL, USDC)).toBeNull()

    // Later the screen finishes it: one more approval, one deposit.
    if (result.status !== 'deposit-failed') throw new Error('The deposit should have failed.')
    chain.failDeposit = null
    expect(await finishMove(result.unfinished)).toEqual({ hash: hashOf(3), amount: POOL_PAID, invested: false })
    expect(mockApprove).toHaveBeenCalledTimes(2)
    expect(chain).toMatchObject({ usdc: 0n, vaultWorth: POOL_PAID })
  })

  it('when the network does not confirm the first and the place still holds the money, it may still go through: nothing else is sent', async () => {
    chain = chainWith({ poolValue: POOL_VALUE, unconfirmed: { step: 'withdraw', landed: false } })
    recordDeposit(owner, POOL, USDC, 120_000_000n, 0n)
    expect(await moveAll(pool, vault)).toEqual({
      status: 'withdraw-unconfirmed',
      error: 'Transaction timed out - check status manually',
      sent: { hash: hashOf(1), validUntil: VALID_UNTIL },
    })
    expect(mockSend).toHaveBeenCalledTimes(1)
    expect(chain).toMatchObject({ usdc: 0n, poolValue: POOL_VALUE })
    // Whether it is still in is not known, so neither is what went in.
    expect(depositedInto(owner, POOL, USDC)).toBeNull()
  })

  it('when the first was not confirmed but the money has left the place, it went through: the deposit is left to make', async () => {
    chain = chainWith({ vaultShares: SHARES, vaultWorth: WORTH, unconfirmed: { step: 'withdraw', landed: true } })
    expect(await moveAll(vault, pool)).toEqual({
      status: 'deposit-failed',
      withdrawHash: hashOf(1),
      error: 'The network did not confirm the first transaction in time, so the second was not sent.',
      unfinished: { to: pool, amount: WORTH },
      sent: null,
    })
    // Nothing is put in after a transaction the network did not confirm until the person asks.
    expect(mockSend).toHaveBeenCalledTimes(1)
    expect(chain).toMatchObject({ usdc: WORTH, vaultShares: 0n, poolValue: 0n })
  })

  it('when the network does not confirm the second, the half move carries its hash, to check before anything more goes in', async () => {
    chain = chainWith({ poolValue: POOL_VALUE, unconfirmed: { step: 'deposit', landed: false } })
    expect(await moveAll(pool, vault)).toEqual({
      status: 'deposit-failed',
      withdrawHash: hashOf(1),
      error: 'Transaction timed out - check status manually',
      unfinished: { to: vault, amount: POOL_PAID },
      sent: { hash: hashOf(2), validUntil: VALID_UNTIL },
    })
    expect(mockSend).toHaveBeenCalledTimes(2)
  })

  it('reads the balance again when it has not caught up with the withdrawal', async () => {
    // The first read after the withdrawal still shows the balance before it.
    chain = chainWith({ poolValue: POOL_VALUE, balanceReads: [0n, 0n] })
    expect(await moveAll(pool, vault)).toMatchObject({ status: 'moved', amount: POOL_PAID })
  })

  it('puts nothing in when what arrived cannot be read, and says so', async () => {
    chain = chainWith({ poolValue: POOL_VALUE, balanceReads: [0n, null] })
    const result = await moveAll(pool, vault)
    expect(result).toEqual({
      status: 'deposit-failed',
      withdrawHash: hashOf(1),
      error: 'It came out, but how much arrived could not be read, so none of it was put in.',
      unfinished: { to: vault, amount: null },
      sent: null,
    })
    expect(mockSend).toHaveBeenCalledTimes(1)
    if (result.status !== 'deposit-failed') throw new Error('The deposit should have failed.')
    await expect(finishMove(result.unfinished)).rejects.toThrow('Enter how much to put in.')
  })

  it('takes nothing out of a pool when the balance before cannot be read', async () => {
    chain = chainWith({ poolValue: POOL_VALUE, balanceReads: [null] })
    expect(await moveAll(pool, vault)).toEqual({
      status: 'withdraw-failed',
      error: "Could not read your spending account's USDC (Blend test) just now. Nothing was sent.",
    })
    expect(mockSend).not.toHaveBeenCalled()
    expect(chain.poolValue).toBe(POOL_VALUE)
  })

  it('throws before anything is sent: a cancelled passkey, nothing to move, a frozen pool, the same place, another asset, mainnet', async () => {
    chain = chainWith({ poolValue: POOL_VALUE })
    mockApprove.mockRejectedValueOnce(new Error('The passkey prompt was closed.'))
    await expect(moveAll(pool, vault)).rejects.toThrow('The passkey prompt was closed.')
    await expect(moveAll(vault, pool)).rejects.toThrow('Nothing of yours is in that place.')
    chain = chainWith({ vaultShares: SHARES, vaultWorth: WORTH, poolStatus: 4 })
    await expect(moveAll(vault, pool)).rejects.toThrow('This pool is frozen.')
    await expect(moveAll(pool, pool)).rejects.toThrow('Choose a different place to move it to.')
    await expect(moveAll(pool, { ...vault, asset: madeUpContract(8) })).rejects.toThrow(
      'A move is between two places for the same asset.',
    )
    jest.mocked(getNetwork).mockReturnValueOnce({ name: 'mainnet', displayName: 'Stellar Mainnet' } as never)
    await expect(moveAll(vault, pool)).rejects.toThrow('That is not a place Veil uses on Stellar Mainnet.')
    expect(mockApprove).toHaveBeenCalledTimes(1)
    expect(mockSend).not.toHaveBeenCalled()
  })
})

describe('asking the network about a transaction it did not confirm', () => {
  const sent = { hash: hashOf(9), validUntil: VALID_UNTIL }
  /** getTransaction answering `value`, or failing with it. */
  const answer = (value: object | Error) =>
    jest.spyOn(SorobanRpc.Server.prototype, 'getTransaction').mockImplementation(async () => {
      if (value instanceof Error) throw value
      return value as never
    })
  /** Not found, with the close times of the newest and oldest ledgers the network remembers. */
  const missing = (latest: number | string, oldest: number | string) => ({
    status: SorobanRpc.Api.GetTransactionStatus.NOT_FOUND,
    latestLedgerCloseTime: latest,
    oldestLedgerCloseTime: oldest,
  })

  it('says it went through, or did not, when the network has it', async () => {
    answer({ status: SorobanRpc.Api.GetTransactionStatus.SUCCESS })
    expect(await sentOutcome(sent)).toBe('went-through')
    answer({ status: SorobanRpc.Api.GetTransactionStatus.FAILED })
    expect(await sentOutcome(sent)).toBe('did-not')
  })

  it('says it can still go through while no ledger has closed after its time bounds', async () => {
    answer(missing(VALID_UNTIL, VALID_UNTIL - 86_400))
    expect(await sentOutcome(sent)).toBe('not-yet')
  })

  it('says it did not go through once its time bounds ran out, by the ledgers the network still remembers', async () => {
    // The RPC gives these times as strings.
    answer(missing(String(VALID_UNTIL + 6), String(VALID_UNTIL - 86_400)))
    expect(await sentOutcome(sent)).toBe('did-not')
  })

  it('cannot say when the network no longer remembers every ledger that could have taken it, or does not answer', async () => {
    answer(missing(VALID_UNTIL + 6, VALID_UNTIL - 60))
    expect(await sentOutcome(sent)).toBe('unknown')
    answer(new Error('Service Unavailable'))
    expect(await sentOutcome(sent)).toBe('unknown')
    // Without time bounds, not found never means never.
    answer(missing(VALID_UNTIL + 6, VALID_UNTIL - 86_400))
    expect(await sentOutcome({ ...sent, validUntil: null })).toBe('unknown')
  })
})
