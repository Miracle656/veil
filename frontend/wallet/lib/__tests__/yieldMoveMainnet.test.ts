/**
 * @jest-environment node
 *
 * Yield with real money: what is sent on mainnet, what is refused before
 * anything is signed, and where the money is when something fails.
 *
 * Nothing here is stood in for but the network, the passkey prompt and Blend's
 * SDK: the transactions are built, simulated, checked, signed and sent by the
 * wallet's own code, and a small model of the two pools below takes them. The
 * browser is one that never saw the ?try=mainnet link, unless a test says so. A
 * deposit's simulated answer and its fee are what mainnet gave on 22 December
 * 2026 (docs/YIELD_ROUTER.md).
 */
import {
  Account,
  Address,
  Horizon,
  Keypair,
  SorobanDataBuilder,
  TransactionBuilder,
  nativeToScVal,
  rpc as SorobanRpc,
  scValToNative,
  xdr,
  type Operation,
  type Transaction,
} from '@stellar/stellar-sdk'

const mockPools = new Map<string, unknown>()
jest.mock('@blend-capital/blend-sdk', () => {
  const sdk = jest.requireActual('@stellar/stellar-sdk')
  const address = (id: string) => new sdk.Address(id).toScVal()
  /** The call blend-sdk's own PoolContractV2.submit encodes. */
  class PoolContractV2 {
    constructor(private readonly id: string) {}
    submit({ from, spender, to, requests }: { from: string; spender: string; to: string; requests: { request_type: number; address: string; amount: bigint }[] }) {
      const field = (name: string, val: unknown) => new sdk.xdr.ScMapEntry({ key: sdk.xdr.ScVal.scvSymbol(name), val })
      const list = requests.map((request) =>
        sdk.xdr.ScVal.scvMap([
          field('address', address(request.address)),
          field('amount', sdk.nativeToScVal(request.amount, { type: 'i128' })),
          field('request_type', sdk.xdr.ScVal.scvU32(request.request_type)),
        ]),
      )
      return new sdk.Contract(this.id)
        .call('submit', address(from), address(spender), address(to), sdk.xdr.ScVal.scvVec(list))
        .toXDR('base64')
    }
  }
  return {
    PoolV1: {
      load: async () => {
        throw new Error('Not a Blend v1 pool.')
      },
    },
    PoolV2: {
      load: async (_network: unknown, id: string) => {
        const pool = mockPools.get(id)
        if (!pool) throw new Error('did not answer')
        return pool
      },
    },
    PoolContractV1: class {},
    PoolContractV2,
    RequestType: { Supply: 0, Withdraw: 1 },
  }
})
const mockChosen = { name: 'mainnet' as 'mainnet' | 'testnet' }
jest.mock('../network', () => {
  const nets = {
    mainnet: {
      name: 'mainnet',
      displayName: 'Stellar Mainnet',
      rpcUrl: 'https://rpc-mainnet.invalid',
      horizonUrl: 'https://horizon-mainnet.invalid',
      networkPassphrase: 'Public Global Stellar Network ; September 2015',
    },
    testnet: {
      name: 'testnet',
      displayName: 'Stellar Testnet',
      rpcUrl: 'https://rpc-testnet.invalid',
      horizonUrl: 'https://horizon-testnet.invalid',
      networkPassphrase: 'Test SDF Network ; September 2015',
    },
  }
  return { getNetwork: () => nets[mockChosen.name], getNetworkName: () => mockChosen.name }
})
const mockApprove = jest.fn()
jest.mock('../passkeyAuth', () => ({ requirePasskey: () => mockApprove() }))
const mockPayer = jest.fn()
jest.mock('../passkeySigner', () => ({ getFeePayerKeypair: () => mockPayer() }))

/** Stands in for the line in lib/yield/openToAll.ts. Open to everyone, unless a test closes it. */
const mockLine = { open: true }
jest.mock('../yield/openToAll', () => ({
  get MAINNET_OPEN_TO_ALL() {
    return mockLine.open
  },
}))

import { depositedInto, interestEarned, recordDeposit } from '../blendDeposits'
import { BLEND_FIXED_V2, BLEND_FIXED_V21, MAINNET_USDC, MAINNET_XLM_CONTRACT } from '../yield/mainnet'
import { lookUpMove } from '../yield/lookUp'
import { finishMove, moveAll, putIn, readFee, takeOutAll, type YieldPlace } from '../yield/move'
import { rememberTry } from '../yield/open'
import { spendingFundsOf } from '../yield/spending'
import { BLEND_LENDING_POOLS_TESTNET, BLEND_TEST_USDC, DEFINDEX_USDC_VAULT_TESTNET } from '../yield/testnet'
import { forgetHalfMove, halfMoveOf, keepHalfMove } from '../yield/unfinished'

const MAINNET = 'Public Global Stellar Network ; September 2015'
const USDC = 10_000_000n
const XLM = 10_000_000n
const v21: YieldPlace = { kind: 'pool', id: BLEND_FIXED_V21.id, asset: MAINNET_USDC.contract }
const v2: YieldPlace = { kind: 'pool', id: BLEND_FIXED_V2.id, asset: MAINNET_USDC.contract }
/** Testnet v2.1, the pool that takes deposits there. */
const testnetPool: YieldPlace = { kind: 'pool', id: BLEND_LENDING_POOLS_TESTNET[1].id, asset: BLEND_TEST_USDC.contract }
const testnetVault: YieldPlace = { kind: 'vault', id: DEFINDEX_USDC_VAULT_TESTNET.id, asset: BLEND_TEST_USDC.contract }

/** What mainnet asked for a 5 USDC deposit into Fixed v2.1 on 22 December 2026, in stroops. */
const RESOURCE_FEE = 525_602n
const FEE = RESOURCE_FEE + 100_000n

interface Pool {
  status: number | null
  supplied: bigint
  borrowed: bigint
  mine: bigint
}
interface Chain {
  pools: Record<string, Pool>
  usdc: bigint
  /** The spending account has a trustline to USDC. */
  canHold: boolean
  /** Its XLM, all of it: 1 is locked, and 0.5 more for a trustline. */
  xlm: bigint
  horizonUp: boolean
  /** A deposit's transaction fails on chain, or is sent and never confirmed. */
  deposits: 'work' | 'fail' | 'unconfirmed'
  /** Of its reserves, how many somebody else pays. */
  sponsored: number
  /** Someone else's payment that arrives with a withdrawal. */
  incoming: bigint
  /** Changes the authorisation the simulation answers with. */
  tamper: ((entry: xdr.SorobanAuthorizationEntry) => xdr.SorobanAuthorizationEntry) | null
}
let chain: Chain
let payer: Keypair
let owner: string
/** Every transaction sent to the network, in order. */
let sent: Transaction[]
/** Runs before the nth transaction is taken. */
let beforeSend: (n: number) => void

const calls = () => sent.map((tx) => requestIn(tx))
const callIn = (tx: Transaction) => (tx.operations[0] as Operation.InvokeHostFunction).func.invokeContract()
function requestIn(tx: Transaction) {
  if (tx.operations[0].type !== 'invokeHostFunction') return tx.operations[0].type
  const call = callIn(tx)
  const [request] = scValToNative(call.args()[3]) as { request_type: number; amount: bigint }[]
  return [Address.fromScAddress(call.contractAddress()).toString(), request.request_type === 0 ? 'in' : 'out', request.amount]
}

/** A pool as blend-sdk loads it. */
function loaded(id: string) {
  const at = () => chain.pools[id]
  const reserve = { assetId: MAINNET_USDC.contract, totalSupply: () => at().supplied, totalLiabilities: () => at().borrowed }
  return {
    id,
    get metadata() {
      return { status: at().status }
    },
    reserves: new Map([[MAINNET_USDC.contract, reserve]]),
    loadUser: async () => ({ getSupply: () => at().mine }),
  }
}

const invocation = (contract: string, fn: string, args: xdr.ScVal[], subs: xdr.SorobanAuthorizedInvocation[] = []) =>
  new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({ contractAddress: new Address(contract).toScAddress(), functionName: fn, args }),
    ),
    subInvocations: subs,
  })

/** Whether the pool would take a request now, as its contract's error number; null when it would. */
function refusal(poolId: string, type: number, amount: bigint): number | null {
  const pool = chain.pools[poolId]
  if (!pool) return 1
  if (type === 0) return (pool.status ?? 0) > 3 ? 1206 : !chain.canHold ? 13 : chain.usdc < amount ? 10 : null
  if (!chain.canHold) return 13
  const left = pool.supplied - (amount > pool.mine ? pool.mine : amount)
  return pool.borrowed > 0n && (left <= 0n || (pool.borrowed * USDC + left - 1n) / left >= USDC) ? 1207 : null
}

/** The part of a failed transaction's record that says which contract error stopped it. */
const refusedOnChain = (code: number) => {
  const topics = [xdr.ScVal.scvSymbol('error'), xdr.ScVal.scvError(xdr.ScError.sceContract(code))]
  const event = { event: () => ({ body: () => ({ v0: () => ({ topics: () => topics }) }) }) }
  return { switch: () => ({ name: 'transactionMetaV4' }), v4: () => ({ sorobanMeta: () => ({ diagnosticEvents: () => [event] }) }) }
}

function answerNetwork(): void {
  const failed = (code: number) => ({ _parsed: true, id: '1', latestLedger: 1, events: [], error: `HostError: Error(Contract, #${code})` })
  jest.spyOn(SorobanRpc.Server.prototype, 'getAccount').mockImplementation(async (id: string) => new Account(id, '10'))
  jest.spyOn(SorobanRpc.Server.prototype, 'simulateTransaction').mockImplementation(async (given) => {
    const tx = given as Transaction
    const call = callIn(tx)
    const contract = Address.fromScAddress(call.contractAddress()).toString()
    const answer = (retval: xdr.ScVal, auth: xdr.SorobanAuthorizationEntry[]) => ({
      _parsed: true,
      id: '1',
      latestLedger: 66_126_190,
      events: [],
      transactionData: new SorobanDataBuilder().setResourceFee(RESOURCE_FEE.toString()),
      minResourceFee: RESOURCE_FEE.toString(),
      result: { auth, retval },
    })
    if (call.functionName().toString() === 'balance') {
      const who = scValToNative(call.args()[0]) as string
      if (contract !== MAINNET_USDC.contract) return failed(1) as never
      if (who !== owner) return answer(nativeToScVal(chain.pools[who]?.supplied ?? 0n, { type: 'i128' }), []) as never
      return (chain.canHold ? answer(nativeToScVal(chain.usdc, { type: 'i128' }), []) : failed(13)) as never
    }
    const [request] = scValToNative(call.args()[3]) as { request_type: number; amount: bigint }[]
    const refused = refusal(contract, request.request_type, request.amount)
    if (refused !== null) return failed(refused) as never
    const pays =
      request.request_type === 0
        ? [invocation(MAINNET_USDC.contract, 'transfer', [
            new Address(owner).toScVal(),
            new Address(contract).toScVal(),
            nativeToScVal(request.amount, { type: 'i128' }),
          ])]
        : []
    const entry = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
      rootInvocation: invocation(contract, 'submit', call.args(), pays),
    })
    return answer(xdr.ScVal.scvVoid(), [chain.tamper ? chain.tamper(entry) : entry]) as never
  })

  const outcome = new Map<string, 'SUCCESS' | 'FAILED'>()
  jest.spyOn(SorobanRpc.Server.prototype, 'sendTransaction').mockImplementation(async (given) => {
    const tx = given as Transaction
    beforeSend(sent.length + 1)
    sent.push(tx)
    const hash = tx.hash().toString('hex')
    const [poolId, action, amount] = requestIn(tx) as [string, string, bigint]
    const pool = chain.pools[poolId]
    if (action === 'in') {
      if (chain.deposits === 'unconfirmed') throw new Error('socket closed')
      outcome.set(hash, chain.deposits === 'fail' ? 'FAILED' : 'SUCCESS')
      if (chain.deposits === 'fail') return { status: 'PENDING', hash } as never
      chain.usdc -= amount
      pool.mine += amount
      pool.supplied += amount
    } else {
      const paid = amount > pool.mine ? pool.mine : amount
      pool.mine -= paid
      pool.supplied -= paid
      chain.usdc += paid + chain.incoming
      outcome.set(hash, 'SUCCESS')
    }
    return { status: 'PENDING', hash } as never
  })
  jest.spyOn(SorobanRpc.Server.prototype, 'getTransaction').mockImplementation(async (hash: string) => {
    const status = outcome.get(hash) ?? 'NOT_FOUND'
    return { status, ...(status === 'FAILED' && { resultMetaXdr: refusedOnChain(1206) }) } as never
  })

  jest.spyOn(Horizon.Server.prototype, 'loadAccount').mockImplementation(async (id: string) => {
    if (!chain.horizonUp) throw new Error('Horizon did not answer')
    const text = (units: bigint) => `${units / USDC}.${(units % USDC).toString().padStart(7, '0')}`
    const account = new Account(id, '10')
    return Object.assign(account, {
      subentry_count: chain.canHold ? 1 : 0,
      num_sponsoring: 0,
      num_sponsored: chain.sponsored,
      balances: [
        ...(chain.canHold ? [{ asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: MAINNET_USDC.issuer, balance: text(chain.usdc) }] : []),
        { asset_type: 'native', balance: text(chain.xlm) },
      ],
    }) as never
  })
  jest.spyOn(Horizon.Server.prototype, 'submitTransaction').mockImplementation(async (given) => {
    const tx = given as Transaction
    sent.push(tx)
    chain.canHold = true
    return { hash: tx.hash().toString('hex') } as never
  })
}

// Enough of a browser's storage: its keys are its own properties.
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

beforeEach(() => {
  for (const name of Object.keys(stored)) delete stored[name]
  mockChosen.name = 'mainnet'
  payer = Keypair.random()
  owner = payer.publicKey()
  sent = []
  beforeSend = () => {}
  chain = {
    pools: {
      [v21.id]: { status: 0, supplied: 13_720_000n * USDC, borrowed: 11_820_000n * USDC, mine: 0n },
      [v2.id]: { status: 3, supplied: 9_800_000n * USDC, borrowed: 21_000n * USDC, mine: 0n },
    },
    usdc: 0n,
    canHold: true,
    xlm: 3n * XLM,
    horizonUp: true,
    deposits: 'work',
    sponsored: 0,
    incoming: 0n,
    tamper: null,
  }
  mockPools.clear()
  for (const id of [v21.id, v2.id]) mockPools.set(id, loaded(id))
  mockPayer.mockReset().mockReturnValue(payer)
  mockApprove.mockReset().mockResolvedValue(undefined)
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  answerNetwork()
  mockLine.open = true
})
afterEach(() => jest.restoreAllMocks())

/** Nothing was signed, sent or asked of the passkey. */
function nothingHappened(): void {
  expect(mockApprove).not.toHaveBeenCalled()
  expect(sent).toEqual([])
}
/** A quick wait: balance reads that have not caught up are asked again after a moment. */
const quick = () => jest.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void) => { queueMicrotask(run); return 0 }) as never)

describe('putting money in', () => {
  it('sends one deposit into Fixed v2.1, for the amount shown, signed for mainnet after one approval', async () => {
    chain.usdc = 20n * USDC
    const put = await putIn(v21, 5n * USDC)
    expect(mockApprove).toHaveBeenCalledTimes(1)
    expect(calls()).toEqual([[v21.id, 'in', 5n * USDC]])
    expect(put).toEqual({ hash: sent[0].hash().toString('hex'), amount: 5n * USDC, invested: null })
    expect(sent[0].networkPassphrase).toBe(MAINNET)
    expect(payer.verify(sent[0].hash(), sent[0].signatures[0].signature())).toBe(true)
    expect(BigInt(sent[0].fee)).toBe(FEE)
    expect(depositedInto(owner, v21.id, MAINNET_USDC.contract)).toBe(5n * USDC)
  })

  it('refuses a testnet pool, the testnet vault, and testnet’s USDC in a mainnet pool', async () => {
    chain.usdc = 20n * USDC
    for (const place of [testnetPool, testnetVault, { ...v21, asset: BLEND_TEST_USDC.contract }, { ...v21, asset: MAINNET_XLM_CONTRACT }]) {
      await expect(putIn(place, 5n * USDC)).rejects.toThrow('That is not a place Veil uses on Stellar Mainnet.')
    }
    nothingHappened()
  })

  it('refuses a mainnet pool while the wallet is on testnet', async () => {
    mockChosen.name = 'testnet'
    for (const place of [v21, v2]) await expect(putIn(place, 5n * USDC)).rejects.toThrow('That is not a place Veil uses on Stellar Testnet.')
    nothingHappened()
  })

  it('signs nothing when the network is switched while the passkey is asked for', async () => {
    chain.usdc = 20n * USDC
    mockApprove.mockImplementation(async () => {
      mockChosen.name = 'testnet'
    })
    await expect(putIn(v21, 5n * USDC)).rejects.toThrow('The wallet’s network changed, so nothing more was sent.')
    expect(sent).toEqual([])
  })

  it('never puts anything into Fixed V2', async () => {
    chain.usdc = 20n * USDC
    chain.pools[v2.id].status = 0
    await expect(putIn(v2, 5n * USDC)).rejects.toThrow('Veil no longer puts money into Fixed V2.')
    nothingHappened()
  })

  it.each([2, 3, 4, 5, 6, null])('refuses, before the passkey, a pool whose status is %p', async (status) => {
    chain.usdc = 20n * USDC
    chain.pools[v21.id].status = status
    await expect(putIn(v21, 5n * USDC)).rejects.toThrow()
    nothingHappened()
  })

  it('reads the status again just before signing, and signs nothing when it changed', async () => {
    chain.usdc = 20n * USDC
    // On ice: the pool's own contract would still take it.
    mockApprove.mockImplementation(async () => {
      chain.pools[v21.id].status = 3
    })
    await expect(putIn(v21, 5n * USDC)).rejects.toThrow('This pool has paused new borrowing, so Veil puts nothing into it for now.')
    expect(sent).toEqual([])
  })

  it('takes 1 to 100 USDC', async () => {
    chain.usdc = 500n * USDC
    for (const amount of [1n * USDC - 1n, 100n * USDC + 1n]) {
      await expect(putIn(v21, amount)).rejects.toThrow('While Yield is new on mainnet, a deposit is 1 to 100 USDC.')
    }
    nothingHappened()
    await putIn(v21, 1n * USDC)
    await putIn(v21, 100n * USDC)
    expect(sent).toHaveLength(2)
  })

  it('is closed to the public while the line is false, but not in a browser that asked to try it', async () => {
    mockLine.open = false
    chain.usdc = 20n * USDC
    await expect(putIn(v21, 5n * USDC)).rejects.toThrow('Putting money in is closed on mainnet for now. You can still take money out.')
    nothingHappened()
    rememberTry('?try=mainnet')
    await putIn(v21, 5n * USDC)
    expect(calls()).toEqual([[v21.id, 'in', 5n * USDC]])
  })

  it('needs XLM for its own fee and for the one that takes the money out again', async () => {
    chain.usdc = 20n * USDC
    // 1.5 XLM is locked: two base reserves and the trustline.
    chain.xlm = 15_000_000n + 2n * FEE - 1n
    await expect(putIn(v21, 5n * USDC)).rejects.toThrow(
      'This needs 0.1251204 XLM free: the network fee now, and one to take the money out again. Your spending account has 0.1251203 free.',
    )
    nothingHappened()
    chain.xlm += 10n
    await putIn(v21, 5n * USDC)
    expect(sent).toHaveLength(1)
  })

  it('says why an account without a USDC trustline has nothing to put in', async () => {
    chain.canHold = false
    await expect(putIn(v21, 5n * USDC)).rejects.toThrow('Your spending account cannot hold USDC yet, so there is none to put in.')
    nothingHappened()
  })

  it('counts only Circle’s USDC, never another asset called USDC', () => {
    const look = (issuer: string) =>
      spendingFundsOf({ balances: [{ asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: issuer, balance: '50.0000000' }] })
    expect(look(MAINNET_USDC.issuer)).toMatchObject({ canHold: true, usdc: 50n * USDC })
    expect(look(BLEND_TEST_USDC.issuer)).toMatchObject({ canHold: false, usdc: 0n })
    expect(look(owner)).toMatchObject({ canHold: false, usdc: 0n })
  })

  it('refuses more than the account holds', async () => {
    chain.usdc = 4n * USDC
    await expect(putIn(v21, 5n * USDC)).rejects.toThrow('Your spending account holds 4 USDC, less than 5.')
    nothingHappened()
  })

  it('signs nothing when the simulation asks for more than the person’s own deposit', async () => {
    chain.usdc = 20n * USDC
    chain.tamper = (entry) => {
      const [transfer] = entry.rootInvocation().subInvocations()
      entry.rootInvocation().subInvocations([transfer, transfer])
      return entry
    }
    await expect(putIn(v21, 5n * USDC)).rejects.toThrow('The transaction was not the one shown, so it was not signed and nothing was sent.')
    expect(sent).toEqual([])
  })
})

describe('a pool’s refusal', () => {
  it('says nothing was sent only when nothing was', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    chain.usdc = 20n * USDC
    chain.deposits = 'fail'
    await expect(putIn(v21, 5n * USDC)).rejects.toThrow(
      'This pool is not taking deposits now. The transaction failed on the network, so no USDC moved.',
    )
    expect(sent).toHaveLength(1)

    sent = []
    chain.pools[v2.id].mine = 5n * USDC
    mockApprove.mockImplementation(async () => {
      jest.spyOn(SorobanRpc.Server.prototype, 'simulateTransaction').mockImplementation(async () =>
        ({ _parsed: true, id: '1', latestLedger: 1, events: [], error: 'HostError: Error(Contract, #1207)' }) as never)
    })
    await expect(takeOutAll(v2)).rejects.toThrow('The pool has less free to pay out now than that: the rest is lent out. Take out less, or try again later. Nothing was sent.')
    expect(sent).toEqual([])
  })
})

describe('taking money out', () => {
  it.each([
    ['Fixed v2.1', v21],
    ['Fixed V2', v2],
  ])('empties %s, whatever the switch and the limits say', async (_name, place) => {
    mockLine.open = false
    chain.pools[place.id].mine = 5_000n * USDC
    recordDeposit(owner, place.id, place.asset, 4_900n * USDC, 0n)
    expect(await takeOutAll(place)).toEqual({ hash: sent[0].hash().toString('hex'), amount: 5_000n * USDC })
    expect(calls()).toEqual([[place.id, 'out', 10_000n * USDC]])
    expect(chain.usdc).toBe(5_000n * USDC)
    expect(depositedInto(owner, place.id, place.asset)).toBeNull()
  })

  it.each([0, 1, 2, 3, 4, 5, 6, null])('is never stopped by a pool’s status: %p', async (status) => {
    chain.pools[v21.id].mine = 5n * USDC
    chain.pools[v21.id].status = status
    await takeOutAll(v21)
    expect(chain.usdc).toBe(5n * USDC)
  })

  it('takes what there is when the pool has less free than the person has in it, and says what stays', async () => {
    chain.pools[v21.id] = { status: 0, supplied: 100_000n * USDC, borrowed: 99_000n * USDC, mine: 5_000n * USDC }
    recordDeposit(owner, v21.id, v21.asset, 4_000n * USDC, 0n)
    const out = await takeOutAll(v21)
    const [[, , asked]] = calls() as [string, string, bigint][]
    // 1,000 less what must stay under 100% lent out, less a thousandth.
    expect(asked).toBeGreaterThan(998n * USDC)
    expect(asked).toBeLessThan(1_000n * USDC)
    expect(out).toEqual({ hash: expect.any(String), amount: asked, left: 5_000n * USDC - asked })
    expect(depositedInto(owner, v21.id, v21.asset)).toBe(4_000n * USDC - asked)
  })

  it('says so before the passkey when everything in the pool is lent out', async () => {
    chain.pools[v21.id] = { status: 0, supplied: 100n * USDC, borrowed: 100n * USDC, mine: 5n * USDC }
    await expect(takeOutAll(v21)).rejects.toThrow('Everything in Fixed v2.1 is lent out just now')
    nothingHappened()
  })

  it('goes on when Horizon does not answer: a check that could not be read stops nothing', async () => {
    chain.pools[v2.id].mine = 5n * USDC
    chain.horizonUp = false
    await takeOutAll(v2)
    expect(chain.usdc).toBe(5n * USDC)
  })

  it('counts an entry somebody else sponsors as not locked, as the network does', async () => {
    const holding = (xlm: string, more: object) =>
      spendingFundsOf({ balances: [{ asset_type: 'native', balance: xlm }], subentry_count: 1, ...more }).xlm
    expect(holding('1.2000000', {})).toBe(0n)
    expect(holding('1.2000000', { num_sponsored: 1 })).toBe(2_000_000n)
    expect(holding('3.0000000', { num_sponsoring: 2 })).toBe(5_000_000n)

    // 1.2 XLM with a sponsored trustline: 0.2 is free, and the withdrawal goes through.
    chain.pools[v21.id].mine = 40n * USDC
    chain.xlm = 12_000_000n
    chain.sponsored = 1
    await takeOutAll(v21)
    expect(chain.usdc).toBe(40n * USDC)
  })

  it('says how much XLM it needs when the account is known to have less', async () => {
    chain.pools[v2.id].mine = 5n * USDC
    chain.xlm = 15_000_000n + FEE - 1n
    await expect(takeOutAll(v2)).rejects.toThrow('This needs 0.0625602 XLM free for the network fee. Your spending account has 0.0625601 free.')
    nothingHappened()
  })

  it('first lets an account without a USDC trustline hold it, under the same approval', async () => {
    chain.pools[v2.id].mine = 5n * USDC
    chain.canHold = false
    const out = await takeOutAll(v2)
    expect(out).toMatchObject({ trustlineHash: sent[0].hash().toString('hex'), hash: sent[1].hash().toString('hex') })
    expect(mockApprove).toHaveBeenCalledTimes(1)
    expect(calls()).toEqual(['changeTrust', [v2.id, 'out', 10n * USDC]])
    expect(sent[0].operations[0]).toMatchObject({ line: { code: 'USDC', issuer: MAINNET_USDC.issuer } })
    expect(chain.usdc).toBe(5n * USDC)
  })

  it('does not say that nothing was sent when the trustline was, and the withdrawal then was not', async () => {
    chain.pools[v2.id].mine = 5n * USDC
    chain.canHold = false
    jest.spyOn(Horizon.Server.prototype, 'submitTransaction').mockImplementation(async (given) => {
      sent.push(given as Transaction)
      chain.canHold = true
      chain.pools[v2.id].borrowed = chain.pools[v2.id].supplied
      return { hash: 'a'.repeat(64) } as never
    })
    const failed = await takeOutAll(v2).then(() => '', (e: Error) => e.message)
    expect(failed).toMatch(/^Your spending account can hold USDC now, which locks 0\.5 XLM\. The withdrawal itself did not go through/)
    expect(failed).not.toContain('Nothing was sent')
    expect(calls()).toEqual(['changeTrust'])
  })

  it('says what a trustline locks when there is not enough XLM for it', async () => {
    chain.pools[v2.id].mine = 5n * USDC
    chain.canHold = false
    chain.xlm = 15_000_000n
    await expect(takeOutAll(v2)).rejects.toThrow('0.5 locked so it can hold USDC')
    nothingHappened()
  })

  it('refuses a testnet place on mainnet, and signs nothing after a switch', async () => {
    await expect(takeOutAll(testnetPool)).rejects.toThrow('That is not a place Veil uses on Stellar Mainnet.')
    nothingHappened()
    chain.pools[v2.id].mine = 5n * USDC
    mockApprove.mockImplementation(async () => {
      mockChosen.name = 'testnet'
    })
    await expect(takeOutAll(v2)).rejects.toThrow('The wallet’s network changed, so nothing more was sent.')
    expect(sent).toEqual([])
  })
})

const half = (to: YieldPlace, amount: bigint | null = 40n * USDC) => ({
  fromName: 'Fixed V2',
  to,
  toName: 'Fixed v2.1',
  amount,
  withdrawHash: 'a'.repeat(64),
  first: null,
  error: 'It did not go through.',
  sent: null,
})

describe('moving from Fixed V2 to Fixed v2.1', () => {
  it('is two transactions after one approval: all of it out, then what arrived in', async () => {
    chain.pools[v2.id].mine = 40n * USDC
    const moved = await moveAll(v2, v21)
    expect(mockApprove).toHaveBeenCalledTimes(1)
    expect(calls()).toEqual([[v2.id, 'out', 80n * USDC], [v21.id, 'in', 40n * USDC]])
    expect(moved).toMatchObject({ status: 'moved', amount: 40n * USDC })
    expect(chain.pools[v21.id].mine).toBe(40n * USDC)
  })

  it('never goes the other way, nor between networks', async () => {
    chain.pools[v21.id].mine = 40n * USDC
    chain.pools[v2.id].status = 0
    await expect(moveAll(v21, v2)).rejects.toThrow('Veil no longer puts money into Fixed V2.')
    await expect(moveAll(v21, { ...testnetPool, asset: v21.asset })).rejects.toThrow('That is not a place Veil uses on Stellar Mainnet.')
    await expect(moveAll(testnetPool, testnetVault)).rejects.toThrow('That is not a place Veil uses on Stellar Mainnet.')
    nothingHappened()
  })

  it('moves up to 100 USDC at a time, and leaves the rest where it is', async () => {
    chain.pools[v2.id].mine = 250n * USDC
    recordDeposit(owner, v2.id, v2.asset, 240n * USDC, 0n)
    await expect(moveAll(v2, v21)).rejects.toThrow('While Yield is new on mainnet, a deposit is 1 to 100 USDC.')
    nothingHappened()
    expect(await moveAll(v2, v21, 100n * USDC)).toMatchObject({ status: 'moved', amount: 100n * USDC })
    expect(calls()).toEqual([[v2.id, 'out', 100n * USDC], [v21.id, 'in', 100n * USDC]])
    expect(chain.pools[v2.id].mine).toBe(150n * USDC)
    expect(depositedInto(owner, v2.id, v2.asset)).toBe(140n * USDC)
  })

  it('puts in the most a deposit may be when interest carries what comes out a little past it', async () => {
    chain.pools[v2.id].mine = 100n * USDC
    beforeSend = (n) => {
      if (n === 1) chain.pools[v2.id].mine += 5n
    }
    expect(await moveAll(v2, v21)).toMatchObject({ status: 'moved', amount: 100n * USDC })
    expect(chain.usdc).toBe(5n)
  })

  it('puts in only what came out, when someone else’s payment arrives with it', async () => {
    chain.pools[v2.id].mine = 40n * USDC
    chain.incoming = 30n * USDC
    expect(await moveAll(v2, v21)).toMatchObject({ status: 'moved', amount: 40n * USDC })
    expect(chain.usdc).toBe(30n * USDC)
  })

  it('takes nothing out when the pool it would go to is not active', async () => {
    chain.pools[v2.id].mine = 40n * USDC
    chain.pools[v21.id].status = 4
    await expect(moveAll(v2, v21)).rejects.toThrow('This pool is frozen.')
    nothingHappened()
  })

  it('takes nothing out when the pool it is in has less free than the move', async () => {
    chain.pools[v2.id] = { status: 3, supplied: 1_000n * USDC, borrowed: 980n * USDC, mine: 40n * USDC }
    await expect(moveAll(v2, v21)).rejects.toThrow('less than the 40 to move')
    nothingHappened()
  })

  it('takes nothing out without the XLM for both fees, and for taking it out again', async () => {
    chain.pools[v2.id].mine = 40n * USDC
    chain.xlm = 15_000_000n + 3n * FEE - 1n
    await expect(moveAll(v2, v21)).rejects.toThrow('This needs 0.1876806 XLM free')
    nothingHappened()
  })

  it('is closed to the public while the line is false', async () => {
    mockLine.open = false
    chain.pools[v2.id].mine = 40n * USDC
    await expect(moveAll(v2, v21)).rejects.toThrow('Putting money in is closed on mainnet for now.')
    nothingHappened()
  })

  it.each<[string, () => void]>([
    ['its transaction fails', () => { chain.deposits = 'fail' }],
    ['the pool freezes between the two', () => { beforeSend = () => { chain.pools[v21.id].status = 4 } }],
    ['the pool goes on ice between the two', () => { beforeSend = () => { chain.pools[v21.id].status = 2 } }],
    ['the pool stops answering between the two', () => { beforeSend = () => { mockPools.delete(v21.id) } }],
    ['the network is switched between the two', () => { beforeSend = () => { mockChosen.name = 'testnet' } }],
  ])('when the second does not go in because %s, the money is in the spending account and the move can be finished', async (_why, breaks) => {
    quick()
    chain.pools[v2.id].mine = 40n * USDC
    breaks()
    const stopped = await moveAll(v2, v21)
    expect(stopped).toMatchObject({ status: 'deposit-failed', unfinished: { to: v21, amount: 40n * USDC }, sent: null })
    expect(chain.usdc).toBe(40n * USDC)
    expect([chain.pools[v2.id].mine, chain.pools[v21.id].mine]).toEqual([0n, 0n])

    if (stopped.status !== 'deposit-failed') throw new Error('It should have stopped halfway.')
    beforeSend = () => {}
    chain.deposits = 'work'
    chain.pools[v21.id].status = 0
    mockPools.set(v21.id, loaded(v21.id))
    mockChosen.name = 'mainnet'
    await finishMove(stopped.unfinished)
    expect(chain.pools[v21.id].mine).toBe(40n * USDC)
    expect(chain.usdc).toBe(0n)
  })

  it('when the second is not confirmed, carries its hash, to be checked before anything more goes in', async () => {
    chain.pools[v2.id].mine = 40n * USDC
    chain.deposits = 'unconfirmed'
    const stopped = await moveAll(v2, v21)
    expect(stopped).toMatchObject({
      status: 'deposit-failed',
      unfinished: { amount: 40n * USDC },
      sent: { hash: sent[1].hash().toString('hex') },
    })
  })

  it.each([
    ['went through', true],
    ['has not', false],
  ])('when the first, for a part, is not confirmed and %s, says where the money is and sends nothing else', async (_what, landed) => {
    quick()
    chain.pools[v2.id].mine = 250n * USDC
    chain.usdc = 7n * USDC
    beforeSend = () => {
      if (landed) {
        chain.pools[v2.id].mine -= 100n * USDC
        chain.usdc += 100n * USDC
      }
      throw new Error('socket closed')
    }
    const stopped = await moveAll(v2, v21, 100n * USDC)
    if (landed) expect(stopped).toMatchObject({ status: 'deposit-failed', unfinished: { to: v21, amount: 100n * USDC }, sent: null })
    else expect(stopped).toMatchObject({ status: 'withdraw-unconfirmed', sent: { hash: expect.any(String) } })
    expect(sent).toEqual([])
  })

  it('when the first does not go through, nothing moved', async () => {
    chain.pools[v2.id].mine = 40n * USDC
    mockApprove.mockImplementation(async () => {
      chain.pools[v2.id].borrowed = chain.pools[v2.id].supplied
    })
    expect(await moveAll(v2, v21)).toMatchObject({ status: 'withdraw-failed' })
    expect(sent).toEqual([])
    expect(chain.pools[v2.id].mine).toBe(40n * USDC)
  })

  it('finishes a move that came out a stroop under the least, and never one over the most', async () => {
    chain.usdc = 500n * USDC
    keepHalfMove(owner, half(v21, 1n * USDC - 1n))
    await finishMove({ to: v21, amount: 1n * USDC - 1n })
    expect(sent).toHaveLength(1)
    keepHalfMove(owner, half(v21, 100n * USDC + 1n))
    await expect(finishMove({ to: v21, amount: 100n * USDC + 1n })).rejects.toThrow('a deposit is 1 to 100 USDC')
    // An amount the person typed is held to both.
    keepHalfMove(owner, half(v21, null))
    await expect(finishMove({ to: v21, amount: null }, 1n * USDC - 1n)).rejects.toThrow('a deposit is 1 to 100 USDC')
    expect(sent).toHaveLength(1)
  })
})

describe('a half-done move kept in storage', () => {
  it('is offered again on mainnet when it was going to Fixed v2.1', () => {
    keepHalfMove(owner, half(v21))
    expect(halfMoveOf(owner)).toEqual(half(v21))
  })

  it.each<[string, YieldPlace]>([
    ['a testnet pool', testnetPool],
    ['a testnet pool, with mainnet’s USDC', { ...testnetPool, asset: v21.asset }],
    ['Fixed V2', v2],
    ['Fixed v2.1 with testnet’s USDC', { ...v21, asset: BLEND_TEST_USDC.contract }],
  ])('is not offered when it says it was going to %s, and cannot be finished', async (_what, to) => {
    chain.usdc = 500n * USDC
    keepHalfMove(owner, half(to))
    expect(halfMoveOf(owner)).toBeNull()
    await expect(finishMove({ to, amount: 40n * USDC })).rejects.toThrow()
    nothingHappened()
  })

  it('stays on the network it was made on', () => {
    keepHalfMove(owner, half(v21))
    mockChosen.name = 'testnet'
    expect(halfMoveOf(owner)).toBeNull()
    keepHalfMove(owner, half(testnetPool))
    expect(halfMoveOf(owner)?.to).toEqual(testnetPool)
    mockChosen.name = 'mainnet'
    expect(halfMoveOf(owner)?.to).toEqual(v21)
  })
})

describe('a move is kept from before its first transaction until both are through', () => {
  const hashOf = (n: number) => sent[n].hash().toString('hex')

  it('is there, with the hash, when each transaction is sent, and gone when the move is done', async () => {
    chain.pools[v2.id].mine = 40n * USDC
    const kept: unknown[] = []
    beforeSend = () => void kept.push(halfMoveOf(owner))
    await moveAll(v2, v21)
    expect(kept).toEqual([
      { ...half(v21), withdrawHash: hashOf(0), first: { validUntil: expect.any(Number) }, error: '' },
      { ...half(v21), withdrawHash: hashOf(0), first: null, error: '', sent: { hash: hashOf(1), validUntil: expect.any(Number) } },
    ])
    expect(halfMoveOf(owner)).toBeNull()
  })

  it('is not started when this browser keeps nothing', async () => {
    chain.pools[v2.id].mine = 40n * USDC
    const { setItem } = localStorage
    Object.getPrototypeOf(stored).setItem = () => {
      throw new Error('blocked')
    }
    const stopped = await moveAll(v2, v21).finally(() => { Object.getPrototypeOf(stored).setItem = setItem })
    expect(stopped).toMatchObject({ status: 'withdraw-failed', error: expect.stringContaining('was not started') })
    expect(sent).toEqual([])
  })

  it('is forgotten when the first did not go through', async () => {
    chain.pools[v2.id].mine = 40n * USDC
    jest.spyOn(console, 'error').mockImplementation(() => {})
    jest.spyOn(SorobanRpc.Server.prototype, 'getTransaction').mockImplementation(async () => ({ status: 'FAILED', resultMetaXdr: refusedOnChain(1207) }) as never)
    expect(await moveAll(v2, v21)).toMatchObject({ status: 'withdraw-failed' })
    expect(halfMoveOf(owner)).toBeNull()
  })

  it('stops any other move, and any deposit into the same pool, and never a withdrawal', async () => {
    chain.usdc = 200n * USDC
    chain.pools[v2.id].mine = 250n * USDC
    for (const waiting of [half(v21), { ...half(v21), first: { validUntil: null } }, { ...half(v21), sent: { hash: 'b'.repeat(64), validUntil: null } }]) {
      keepHalfMove(owner, waiting)
      await expect(moveAll(v2, v21, 100n * USDC)).rejects.toThrow('Your last move is not finished.')
      await expect(putIn(v21, 5n * USDC)).rejects.toThrow('A move into Fixed v2.1 is not finished.')
      expect(halfMoveOf(owner)).toEqual(waiting)
    }
    nothingHappened()
    await takeOutAll(v2)
    expect(calls()).toEqual([[v2.id, 'out', 500n * USDC]])
  })

  it('stops them too when another window begins a move while the passkey is asked for', async () => {
    chain.usdc = 200n * USDC
    chain.pools[v2.id].mine = 40n * USDC
    mockApprove.mockImplementation(async () => void keepHalfMove(owner, half(v21)))
    await expect(putIn(v21, 5n * USDC)).rejects.toThrow('A move into Fixed v2.1 is not finished.')
    forgetHalfMove(owner)
    expect(await moveAll(v2, v21)).toMatchObject({ status: 'withdraw-failed', error: expect.stringContaining('Your last move is not finished.') })
    expect(sent).toEqual([])
    expect(halfMoveOf(owner)).toEqual(half(v21))
  })

  it('is finished once: not again from another window, nor while its deposit is unconfirmed', async () => {
    chain.usdc = 200n * USDC
    keepHalfMove(owner, half(v21))
    await finishMove(half(v21))
    await expect(finishMove(half(v21))).rejects.toThrow('That move is no longer waiting to be finished.')
    keepHalfMove(owner, { ...half(v21), sent: { hash: 'b'.repeat(64), validUntil: null } })
    await expect(finishMove(half(v21))).rejects.toThrow('That move is no longer waiting to be finished.')
    expect(sent).toHaveLength(1)
  })

  it('keeps the hash of a deposit that finishes it and is not confirmed', async () => {
    chain.usdc = 200n * USDC
    chain.deposits = 'unconfirmed'
    keepHalfMove(owner, half(v21))
    await expect(finishMove(half(v21))).rejects.toThrow('did not answer')
    expect(halfMoveOf(owner)?.sent).toEqual({ hash: hashOf(0), validUntil: expect.any(Number) })
  })

  describe('looked up later', () => {
    const answer = (value: object) => jest.spyOn(SorobanRpc.Server.prototype, 'getTransaction').mockImplementation(async () => value as never)
    const first = { ...half(v21), first: { validUntil: 1_800_000_000 }, error: '' }
    const second = { ...half(v21), error: '', sent: { hash: 'b'.repeat(64), validUntil: 1_800_000_000 } }
    const gone = { status: 'NOT_FOUND', latestLedgerCloseTime: 1_800_000_100, oldestLedgerCloseTime: 1_799_000_000 }

    it('says the money is in the spending account when the first went through', async () => {
      keepHalfMove(owner, first)
      answer({ status: 'SUCCESS' })
      expect(await lookUpMove(owner)).toMatchObject({ which: 'first', outcome: 'went-through' })
      expect(halfMoveOf(owner)).toEqual({ ...half(v21), error: 'The second transaction was not sent.' })
      chain.usdc = 40n * USDC
      await finishMove(halfMoveOf(owner)!)
      expect(chain.pools[v21.id].mine).toBe(40n * USDC)
    })

    it('never offers more than one deposit may be', async () => {
      keepHalfMove(owner, { ...first, amount: 100n * USDC + 7n })
      answer({ status: 'SUCCESS' })
      await lookUpMove(owner)
      expect(halfMoveOf(owner)?.amount).toBe(100n * USDC)
    })

    it.each([['first', first], ['second', second]])('settles or keeps the %s, as the network says', async (which, move) => {
      keepHalfMove(owner, move)
      answer({ ...gone, latestLedgerCloseTime: 1_799_999_999 })
      expect(await lookUpMove(owner)).toMatchObject({ which, outcome: 'not-yet' })
      expect(halfMoveOf(owner)).toEqual(move)
      answer(gone)
      expect(await lookUpMove(owner)).toMatchObject({ which, outcome: 'did-not' })
      // Nothing left the pool, or it is in the spending account to put in.
      if (which === 'first') expect(halfMoveOf(owner)).toBeNull()
      else expect(halfMoveOf(owner)).toEqual({ ...second, error: 'The second transaction did not go through.', sent: null })
    })

    it('is done when the second went through', async () => {
      keepHalfMove(owner, second)
      answer({ status: 'SUCCESS' })
      expect(await lookUpMove(owner)).toMatchObject({ which: 'second', outcome: 'went-through' })
      expect(halfMoveOf(owner)).toBeNull()
      expect(await lookUpMove(owner)).toBeNull()
    })
  })
})

describe('what went in, when a transaction is not confirmed', () => {
  it('is not known, so a deposit that landed unseen is never shown as interest', async () => {
    chain.usdc = 100n * USDC
    await putIn(v21, 10n * USDC)
    beforeSend = () => {
      chain.usdc -= 50n * USDC
      chain.pools[v21.id].mine += 50n * USDC
      throw new Error('socket closed')
    }
    await expect(putIn(v21, 50n * USDC)).rejects.toThrow('did not answer')
    expect(interestEarned(chain.pools[v21.id].mine, depositedInto(owner, v21.id, v21.asset))).toBeNull()
    // Emptied, it starts again.
    beforeSend = () => {}
    await takeOutAll(v21)
    await putIn(v21, 5n * USDC)
    expect(depositedInto(owner, v21.id, v21.asset)).toBe(5n * USDC)
  })

  it('stays as it was when the transaction is known not to have gone through', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    chain.usdc = 100n * USDC
    await putIn(v21, 10n * USDC)
    chain.deposits = 'fail'
    await expect(putIn(v21, 50n * USDC)).rejects.toThrow('no USDC moved')
    expect(depositedInto(owner, v21.id, v21.asset)).toBe(10n * USDC)
  })

  it('is not known from before it is sent, so closing the page then leaves no wrong figure', async () => {
    chain.usdc = 100n * USDC
    await putIn(v21, 10n * USDC)
    let during: bigint | null = 1n
    beforeSend = () => void (during = depositedInto(owner, v21.id, v21.asset))
    await putIn(v21, 20n * USDC)
    expect(during).toBeNull()
    expect(depositedInto(owner, v21.id, v21.asset)).toBe(30n * USDC)
  })
})

it('works out what a deposit and a withdrawal would cost, and signs nothing', async () => {
  chain.usdc = 20n * USDC
  chain.pools[v2.id].mine = 5n * USDC
  expect(await readFee('put', v21, owner, 5n * USDC)).toBe(FEE)
  expect(await readFee('out', v2, owner, null)).toBe(FEE)
  nothingHappened()
})
