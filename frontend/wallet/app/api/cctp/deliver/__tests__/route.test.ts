/**
 * @jest-environment node
 */

/**
 * The delivery route's answers: off, malformed, Circle not ready, and messages
 * Veil must not deliver, on testnet and on mainnet, then deliveries against a
 * faked Stellar. Circle's attestation service is replaced by a stub, and
 * Stellar RPC by spies. Delivering for real is shown against testnet by
 * spikes/cctpDeliver.manual.ts (docs/CCTP_DEPOSIT.md).
 */

import { randomBytes } from 'crypto'

import { p256 } from '@noble/curves/nist'
import {
  Account,
  Address,
  Asset,
  Keypair,
  Networks,
  SorobanDataBuilder,
  StrKey,
  rpc,
  xdr,
  type Operation,
  type Transaction,
} from '@stellar/stellar-sdk'
import { computeWalletAddress } from '@veil/utils'

import {
  CCTP_STELLAR_MAINNET,
  CCTP_STELLAR_TESTNET,
  MAINNET_SOURCE_CHAINS,
  MAINNET_WALLET_FACTORY,
  SOURCE_CHAINS,
  V1_WALLET_WASM_HASH,
  VEIL_ANDROID_ORIGIN,
  bytesToHex,
  forwarderHookData,
  hexToBytes,
} from '@/lib/cctp'
import { USDC_MAINNET_ISSUER } from '@/lib/assets'
import fixture from '@/lib/__tests__/fixtures/cctp-base-sepolia-to-stellar.json'
import mainnetFixture from '@/lib/__tests__/fixtures/cctp-base-to-stellar-mainnet.json'

import { mainnetUpstreams } from '@/lib/rpcFailover'

import { GET, POST } from '../route'

const KEY = 'CCTP_RELAYER_SECRET_KEY'
const MAINNET_VAR = 'CCTP_MAINNET_RELAYER_SECRET_KEY'
const CHAINS_VAR = 'CCTP_MAINNET_CHAINS'
/** Where the route finds mainnet RPCs (lib/rpcFailover.ts), put back as they were after each test. */
const RPC_VARS = ['MAINNET_RPC_URL', 'SOROBAN_MAINNET_RPC_URL', 'MAINNET_RPC_URLS', 'MAINNET_RPC_PUBLIC_FALLBACK']
const rpcEnv = RPC_VARS.map((name): [string, string | undefined] => [name, process.env[name]])
const relayer = Keypair.random()
/** A new account in each test that sets it, so a balance the route keeps for one test is not used in another. */
let mainnetPayer = Keypair.random()
const BURN = '0x' + 'ab'.repeat(32)
const FEES = [{ finalityThreshold: 1000, minimumFee: 1.3 }, { finalityThreshold: 2000, minimumFee: 0 }]
const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS
const realFetch = global.fetch

/**
 * The route's clock. It stands still unless a test moves it, and each test
 * starts days after the one before, as somebody else: what the route counted
 * and kept for one test is not left for the next.
 */
let clock = Date.parse('2026-12-22T00:00:00Z')
const pass = (ms: number) => {
  clock += ms
}
let caller = ''
/** The page that asks, as a browser names it. The web wallet's own, unless a test says otherwise. */
const WEB = 'https://app.useveilapp.xyz'
let page: string | null = WEB

const post = (body: unknown, query = '') => {
  const headers: Record<string, string> = { 'x-forwarded-for': caller }
  if (page !== null) headers.origin = page
  return POST(new Request(`http://localhost/api/cctp/deliver${query}`, { method: 'POST', headers, body: JSON.stringify(body) }))
}
const get = (query: string) => GET(new Request(`http://localhost/api/cctp/deliver${query}`))

/** Circle's attestation service, answering `status` with `body`. */
function circleAnswers(status: number, body: unknown) {
  const stub = jest.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(body), { status }))
  global.fetch = stub as unknown as typeof fetch
  return stub
}

/** The real message with `bytes` written at `offset`. */
function edited(offset: number, bytes: number[]): string {
  const message = hexToBytes(fixture.message)
  message.set(bytes, offset)
  return bytesToHex(message)
}

/** 32 bytes holding `n`, as CCTP writes a number. */
const word = (n: bigint) => hexToBytes('0x' + n.toString(16).padStart(64, '0'))
/** A transfer's own nonce, so what the route remembers about one transfer is not about another. */
const freshNonce = () => bytesToHex(randomBytes(32))

/** Both fee payers' keys set, mainnet's for a new account. */
function bothKeys() {
  mainnetPayer = Keypair.random()
  process.env[KEY] = relayer.secret()
  process.env[MAINNET_VAR] = mainnetPayer.secret()
}

const nodeEnv = process.env.NODE_ENV
beforeEach(() => {
  page = WEB
  pass(3 * DAY_MS)
  caller = [...randomBytes(4)].join('.')
  jest.spyOn(Date, 'now').mockImplementation(() => clock)
})

afterEach(() => {
  delete process.env[KEY]
  delete process.env[MAINNET_VAR]
  delete process.env[CHAINS_VAR]
  Object.assign(process.env, { NODE_ENV: nodeEnv })
  for (const [name, value] of rpcEnv) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  global.fetch = realFetch
  jest.restoreAllMocks()
})

describe('without a fee payer key', () => {
  it('says Veil is not delivering here, to both GET and POST', async () => {
    expect((await get('')).status).toBe(503)
    expect((await post({ sourceDomain: 6, transactionHash: BURN })).status).toBe(503)
  })

  it('treats a key that is not a secret key as no key', async () => {
    process.env[KEY] = 'not-a-key'
    expect((await get('')).status).toBe(503)
  })
})

// ── Stellar, faked ──────────────────────────────────────────────────────────

const LATEST = 1_000
/** A Veil wallet on mainnet, for the hook to name. */
const VEIL_WALLET = StrKey.encodeContract(Buffer.alloc(32, 9))
const SENT = 'cd'.repeat(32)
/** A new passkey as the wallet keeps it: 65 bytes as hex, no 0x. */
const newPasskey = () => bytesToHex(p256.getPublicKey(p256.utils.randomSecretKey(), false)).slice(2)

/** A contract on mainnet: the wasm it runs, and what a Veil wallet keeps. */
type Kept = { wasm: string; rpId: string; origin: string; signers: string[] }
/** A wallet as Veil's web app makes it, or with something else in it. */
const veilWallet = (other: Partial<Kept> = {}): Kept => ({
  wasm: V1_WALLET_WASM_HASH,
  rpId: 'app.useveilapp.xyz',
  origin: 'https://app.useveilapp.xyz',
  signers: [newPasskey()],
  ...other,
})
const ELSEWHERE = 'https://elsewhere.example'

/** The instance entry of the contract `key` asks for, holding `kept`. */
function walletInstance(key: xdr.LedgerKey, { wasm, rpId, origin, signers }: Kept) {
  const under = (name: string, val: xdr.ScVal) => new xdr.ScMapEntry({ key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(name)]), val })
  const bytes = (value: Buffer) => xdr.ScVal.scvBytes(value)
  const signersMap = signers.map(
    (signer, i) => new xdr.ScMapEntry({ key: xdr.ScVal.scvU32(i), val: bytes(Buffer.from(signer, 'hex')) }),
  )
  return xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: new xdr.ExtensionPoint(0),
      contract: key.contractData().contract(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent(),
      val: xdr.ScVal.scvContractInstance(
        new xdr.ScContractInstance({
          executable: xdr.ContractExecutable.contractExecutableWasm(Buffer.from(wasm, 'hex')),
          storage: [
            under('Origin', bytes(Buffer.from(origin))),
            under('RpId', bytes(Buffer.from(rpId))),
            under('Signers', xdr.ScVal.scvMap(signersMap)),
          ],
        }),
      ),
    }),
  )
}

/** The account `key` names, holding `stroops` of XLM. */
function accountHolding(key: xdr.LedgerKey, stroops: bigint) {
  return xdr.LedgerEntryData.account(
    new xdr.AccountEntry({
      accountId: key.account().accountId(),
      balance: new xdr.Int64(stroops),
      seqNum: new xdr.Int64(1),
      numSubEntries: 0,
      inflationDest: null,
      flags: 0,
      homeDomain: '',
      thresholds: Buffer.from([1, 0, 0, 0]),
      signers: [],
      ext: new xdr.AccountEntryExt(0),
    }),
  )
}

/** How a spending account takes Circle's USDC: whole USDC under its limit, and whether it is authorised. Null: it has no trustline. */
type Line = { room: number; authorised?: boolean } | null
/** The USDC trustline `key` names, as `line` has it. */
function usdcLine(key: xdr.LedgerKey, { room, authorised = true }: NonNullable<Line>) {
  return xdr.LedgerEntryData.trustline(
    new xdr.TrustLineEntry({
      accountId: key.trustLine().accountId(),
      asset: key.trustLine().asset(),
      balance: new xdr.Int64(0),
      limit: new xdr.Int64(BigInt(room) * 10_000_000n),
      flags: authorised ? 1 : 0,
      ext: new xdr.TrustLineEntryExt(0),
    }),
  )
}

/** A call the route had simulated: the function, its contract, who sent it, on which network, and how. */
type Simulated = { fn: string; contract: string; source: string; passphrase: string; mode?: string }
/** An entry the route read from the ledger: its kind, and the RPC it asked. */
type Read = { type: string; host: string }

type Faked = {
  /** What is_nonce_used answers. */
  used?: boolean
  /** The contract at any address asked about; null when there is none. */
  wallet?: Kept | null
  /** Contracts at addresses of their own, whatever `wallet` says. */
  at?: Record<string, Kept>
  /** The spending accounts there are, and how each takes Circle's USDC; 'gone' for one that is not on Stellar. */
  spending?: Record<string, Line | 'gone'>
  /** Why simulating a delivery fails. */
  deliveryError?: string
  /** The resource fee of a delivery, or of setting a wallet up. */
  resourceFee?: number
  /** The latest ledger. */
  latest?: number
  /** The mainnet fee payer's XLM, in stroops; null when its account does not exist. */
  payerStroops?: bigint | null
  /** What cannot be read, as when the RPC is down: a kind of entry ('account', 'contractData') or 'simulate'. */
  offline?: string[]
  /** The hosts of the RPCs that answer nothing at all. */
  down?: string[]
  /** Why simulating a wallet's setup fails, the signatures it asks for, and an address it answers with instead. */
  setupError?: string
  setupAuth?: xdr.SorobanAuthorizationEntry[]
  setupAddress?: string
  /** How the network takes a transaction sent to it, and why it refuses one. */
  sendStatus?: rpc.Api.SendTransactionStatus
  sendError?: xdr.TransactionResultResult
  /** How a transaction ends on chain. */
  outcome?: 'SUCCESS' | 'FAILED' | 'NOT_FOUND'
  /** Run when the route reaches that point: something happens elsewhere meanwhile. */
  onAccount?: () => void | Promise<void>
  onSetupSimulated?: () => void
  onDeliverySimulated?: () => void
  onPoll?: (host: string) => void | Promise<void>
}

/** The account an account or trustline entry is of. */
const ownerOf = (key: xdr.LedgerKey) =>
  StrKey.encodeEd25519PublicKey((key.switch().name === 'account' ? key.account() : key.trustLine()).accountId().ed25519())
/** Where the ledger keeps how `account` holds Circle's mainnet USDC. */
const circlesLine = (account: string) =>
  xdr.LedgerKey.trustline(
    new xdr.LedgerKeyTrustLine({
      accountId: Keypair.fromPublicKey(account).xdrAccountId(),
      asset: new Asset('USDC', USDC_MAINNET_ISSUER).toTrustLineXDRObject(),
    }),
  )

/** Stellar RPC, faked. `state` may be changed during a test. */
function stellar(faked: Faked = {}) {
  const state = {
    used: false,
    wallet: veilWallet() as Kept | null,
    at: {} as Record<string, Kept>,
    spending: {} as Record<string, Line | 'gone'>,
    resourceFee: 150_000,
    latest: LATEST,
    payerStroops: 1_000_000_000n as bigint | null,
    offline: [] as string[],
    down: [] as string[],
    sendStatus: 'PENDING' as rpc.Api.SendTransactionStatus,
    outcome: 'SUCCESS',
    ...faked,
  }
  const simulated: Simulated[] = []
  const reads: Read[] = []
  const hostOf = (server: rpc.Server) => new URL(String(server.serverURL)).host
  const callOf = (tx: Transaction) => (tx.operations[0] as Operation.InvokeHostFunction).func.invokeContract()
  const answer = (retval: xdr.ScVal, fee: number, auth: xdr.SorobanAuthorizationEntry[] = []) =>
    ({
      _parsed: true,
      id: '1',
      latestLedger: state.latest,
      events: [],
      // As a real simulation: the fee is the inclusion fee plus this resource fee.
      transactionData: new SorobanDataBuilder().setResourceFee(fee),
      minResourceFee: String(fee),
      result: { auth, retval },
    }) as unknown as rpc.Api.SimulateTransactionResponse
  /** The wallet the factory makes for the key in a deploy call. */
  const madeBy = (call: xdr.InvokeContractArgs) => computeWalletAddress(MAINNET_WALLET_FACTORY, call.args()[0].bytes(), Networks.PUBLIC)
  const simulate = jest.spyOn(rpc.Server.prototype, 'simulateTransaction').mockImplementation(async (tx, _resources, mode) => {
    if (state.offline.includes('simulate')) throw new Error('offline')
    const { source, networkPassphrase } = tx as Transaction
    const call = callOf(tx as Transaction)
    const fn = call.functionName().toString()
    const contract = Address.fromScAddress(call.contractAddress()).toString()
    simulated.push({ fn, contract, source, passphrase: networkPassphrase, mode })
    if (fn === 'is_nonce_used') return answer(xdr.ScVal.scvBool(state.used), 0)
    const failing = (error: string) =>
      ({ _parsed: true, id: '1', latestLedger: state.latest, events: [], error }) as unknown as rpc.Api.SimulateTransactionResponse
    if (fn !== 'deploy') {
      state.onDeliverySimulated?.()
      return state.deliveryError ? failing(state.deliveryError) : answer(xdr.ScVal.scvVoid(), state.resourceFee)
    }
    state.onSetupSimulated?.()
    if (state.setupError) return failing(state.setupError)
    return answer(new Address(state.setupAddress ?? madeBy(call)).toScVal(), state.resourceFee, state.setupAuth)
  })
  // Answers by the kind of entry asked for, as Stellar RPC does: the fee payer's account, or a contract's instance.
  const ledger = jest
    .spyOn(rpc.Server.prototype, 'getLedgerEntries')
    .mockImplementation(async function (this: rpc.Server, ...keys: xdr.LedgerKey[]) {
      const types = keys.map((key): string => key.switch().name)
      reads.push(...types.map((type) => ({ type, host: hostOf(this) })))
      if (state.down.includes(hostOf(this)) || types.some((type) => state.offline.includes(type))) throw new Error('offline')
      return {
        latestLedger: state.latest,
        entries: keys.flatMap((key) => {
          const type = key.switch().name
          const line = type === 'account' || type === 'trustline' ? state.spending[ownerOf(key)] : undefined
          if (line === 'gone') return []
          if (type === 'trustline') {
            const circles = key.toXDR('base64') === circlesLine(ownerOf(key)).toXDR('base64')
            return line && circles ? [{ key, val: usdcLine(key, line) }] : []
          }
          if (type === 'account' && state.payerStroops !== null) return [{ key, val: accountHolding(key, state.payerStroops) }]
          if (type !== 'contractData') return []
          const kept = state.at[Address.fromScAddress(key.contractData().contract()).toString()] ?? state.wallet
          return kept ? [{ key, val: walletInstance(key, kept) }] : []
        }),
      }
    })
  /** Read before testnet's fee payer sends, to fill it up from Friendbot when it runs low. */
  const topUpRead = jest.spyOn(rpc.Server.prototype, 'getAccountEntry').mockImplementation(async (id) =>
    accountHolding(xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(id).xdrAccountId() })), 100_000_000_000n).account(),
  )
  const account = jest.spyOn(rpc.Server.prototype, 'getAccount').mockImplementation(async (id) => {
    await state.onAccount?.()
    return new Account(id, '100')
  })
  const send = jest.spyOn(rpc.Server.prototype, 'sendTransaction').mockImplementation(async () => {
    const { sendStatus, sendError } = state
    const refusal =
      sendError && new xdr.TransactionResult({ feeCharged: new xdr.Int64(100), result: sendError, ext: new xdr.TransactionResultExt(0) })
    return { status: sendStatus, hash: SENT, errorResult: refusal } as never
  })
  jest.spyOn(rpc.Server.prototype, 'pollTransaction').mockImplementation(async function (this: rpc.Server) {
    const { outcome } = state
    const call = callOf(send.mock.calls[send.mock.calls.length - 1][0] as Transaction)
    // A wallet that was set up is there from now on, with the key and settings it was sent.
    if (outcome === 'SUCCESS' && call.functionName().toString() === 'deploy') {
      const [signer, rpId, origin] = call.args().map((arg) => Buffer.from(arg.bytes()))
      state.wallet = veilWallet({ signers: [signer.toString('hex')], rpId: rpId.toString(), origin: origin.toString() })
    }
    await state.onPoll?.(hostOf(this))
    return { status: outcome, resultXdr: { feeCharged: () => ({ toString: () => '253765' }) } } as never
  })
  return { simulated, simulate, ledger, reads, topUpRead, account, send, state }
}

/** What the route handed to Stellar to send. */
const sentTransaction = (send: ReturnType<typeof stellar>['send']) => send.mock.calls[0][0] as Transaction
const kindsRead = (reads: Read[]) => reads.map((read) => read.type)

describe('with a fee payer key', () => {
  beforeEach(() => {
    process.env[KEY] = relayer.secret()
  })

  it("gives the fee payer address, the source chains and Circle's Fast fee for each, and never the key", async () => {
    const stub = circleAnswers(200, FEES)
    const res = await get('')
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toEqual({
      relayer: relayer.publicKey(),
      network: 'testnet',
      sources: SOURCE_CHAINS.map(({ name, domain, fast }) => ({ name, domain, fastFeeBps: fast ? 1.3 : null })),
    })
    expect(JSON.stringify(body)).not.toContain(relayer.secret())

    // Circle limits how often it is asked, so a second visit is answered from the first.
    const asked = stub.mock.calls.length
    expect(asked).toBe(SOURCE_CHAINS.filter((c) => c.fast).length)
    expect((await (await get('')).json()).sources).toEqual(body.sources)
    expect(stub).toHaveBeenCalledTimes(asked)
  })

  it.each([
    ['no body', undefined],
    ['a source chain it does not deliver from', { sourceDomain: 5, transactionHash: BURN }],
    ['a hash that is not one', { sourceDomain: 6, transactionHash: '0x1234' }],
    ['a missing hash', { sourceDomain: 6 }],
  ])('refuses %s', async (_case, body) => {
    const stub = circleAnswers(200, {})
    expect((await post(body)).status).toBe(400)
    expect(stub).not.toHaveBeenCalled()
  })

  it('asks Circle about the burn on the right chain', async () => {
    const stub = circleAnswers(404, {})
    await post({ sourceDomain: 6, transactionHash: BURN })
    expect(stub).toHaveBeenCalledWith(
      `https://iris-api-sandbox.circle.com/v2/messages/6?transactionHash=${BURN}`,
      expect.objectContaining({ cache: 'no-store' }),
    )
  })

  it('waits while Circle has not seen the burn', async () => {
    circleAnswers(404, {})
    const res = await post({ sourceDomain: 6, transactionHash: BURN })
    expect(res.status).toBe(202)
    expect(await res.json()).toEqual({ status: 'waiting', detail: 'Circle has not seen this Base Sepolia transaction yet.' })
  })

  it('waits while Circle is still attesting, and says why', async () => {
    circleAnswers(200, { messages: [{ status: 'pending_confirmations', message: '0x', attestation: 'PENDING', delayReason: 'insufficient_fee' }] })
    const res = await post({ sourceDomain: 6, transactionHash: BURN })
    expect(res.status).toBe(202)
    expect((await res.json()).detail).toBe('Circle is waiting: insufficient_fee.')
  })

  // Breaks: Veil would spend its fee payer's XLM on messages the forwarder cannot pass on.
  it.each([
    ['going to another chain', edited(8, [0, 0, 0, 6]), /not going to Stellar/],
    ['minted to someone other than the forwarder', edited(148 + 36, Array(32).fill(7)), /forwarder/],
    ['not a burn message', '0x' + '00'.repeat(100), /not a CCTP V2 USDC transfer/],
  ])('refuses a message %s, before touching Stellar', async (_case, message, reason) => {
    circleAnswers(200, { messages: [{ status: 'complete', message, attestation: fixture.attestation }] })
    const res = await post({ sourceDomain: 6, transactionHash: BURN })
    expect(res.status).toBe(422)
    expect((await res.json()).error).toMatch(reason)
  })

  it('says so when Circle cannot be reached', async () => {
    global.fetch = jest.fn(async () => {
      throw new Error('offline')
    }) as unknown as typeof fetch
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    const res = await post({ sourceDomain: 6, transactionHash: BURN })
    expect(res.status).toBe(502)
    expect((await res.json()).error).toMatch(/attestation service could not be reached/)
  })

  it('answers ?network=testnet as it answers no network', async () => {
    circleAnswers(200, FEES)
    const res = await get('?network=testnet')
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ relayer: relayer.publicKey(), network: 'testnet' })
  })

  it("delivers through Circle's testnet forwarder, signed by the testnet fee payer, asking nothing of the recipient", async () => {
    const { simulated, reads, topUpRead, send } = stellar()
    circleAnswers(200, { messages: [{ status: 'complete', message: fixture.message, attestation: fixture.attestation }] })
    const res = await post({ sourceDomain: 6, transactionHash: BURN })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      status: 'delivered',
      hash: SENT,
      recipient: 'GCMEXYK6J6PKCMTOPZ4E3T3W45CRVMZ3BTZXIJYH5D4HM5ADIONBPQNB',
      amount: '25.000001',
      feeXlm: 0.0253765,
    })
    expect(simulated.map(({ fn, contract }) => [fn, contract])).toEqual([
      ['is_nonce_used', CCTP_STELLAR_TESTNET.messageTransmitter],
      ['mint_and_forward', CCTP_STELLAR_TESTNET.forwarder],
    ])
    expect(reads).toEqual([])
    expect(topUpRead.mock.calls).toEqual([[relayer.publicKey()]])
    const sent = sentTransaction(send)
    expect(sent.networkPassphrase).toBe(Networks.TESTNET)
    expect(relayer.verify(sent.hash(), sent.signatures[0].signature())).toBe(true)
  })

  // Breaks: deliveries stop when testnet's storage gets dear, or one of them empties the fee payer.
  // Testnet's fees get 10 XLM and a tenth on top, in case rent rises on the way (@veil/testnet-fees).
  it.each([
    [220_000_000, 200],
    [18_090_908_909, 200],
    [18_090_908_910, 422],
  ])('pays at most 2,000 XLM for a testnet delivery: a resource fee of %i answers %i', async (resourceFee, status) => {
    const { send } = stellar({ resourceFee })
    circleAnswers(200, { messages: [{ status: 'complete', message: fixture.message, attestation: fixture.attestation }] })
    const res = await post({ sourceDomain: 6, transactionHash: BURN })
    expect(res.status).toBe(status)
    expect(send).toHaveBeenCalledTimes(status === 200 ? 1 : 0)
  })
})

describe('the network asked for', () => {
  it.each(['public', 'MAINNET', '', 'testnet,mainnet'])('refuses ?network=%s, to GET and POST, before asking anyone', async (network) => {
    process.env[KEY] = relayer.secret()
    process.env[MAINNET_VAR] = mainnetPayer.secret()
    const stub = circleAnswers(200, FEES)
    const query = `?network=${network}`
    for (const res of [await get(query), await post({ sourceDomain: 6, transactionHash: BURN }, query)]) {
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({ error: 'Ask with ?network=testnet or ?network=mainnet.', code: 'bad-network' })
    }
    expect(stub).not.toHaveBeenCalled()
  })
})


// ── Mainnet ─────────────────────────────────────────────────────────────────

const ON_MAINNET = '?network=mainnet'
const MAINNET_CLOSED = {
  error: 'Veil is not delivering cross-chain USDC to Stellar mainnet on this server.',
  network: 'mainnet',
  code: 'closed',
}
const BUSY = { error: 'Veil is busy just now. Try again in a few seconds.', code: 'busy' }
const NOT_A_WALLET = 'This address is not a Veil wallet, so on mainnet Veil does not deliver to it.'
const WRONG_SETTINGS = 'This wallet has settings Veil cannot sign for, so money sent to it could not be moved.'
const WRONG_PASSKEY = 'This wallet does not answer to the passkey sent with it, so money sent to it could not be moved from here.'
const MADE_IN_THE_APP = 'This wallet was set up by the Veil app on Android, so its USDC is spent from the app, not from this website.'
const NOT_SET_UP = 'This wallet is not set up on Stellar mainnet yet.'
const NOBODY_THERE = 'There is no Veil wallet at this address on Stellar mainnet yet.'

/**
 * The real mainnet transfer, made out to `recipient` for `amount` (6-decimal
 * units), with its own `nonce`, and expiring at ledger `expiration` when given.
 */
function mainnetMessage({ recipient = VEIL_WALLET, amount = 54_932_918n, nonce = freshNonce(), expiration = null as bigint | null } = {}): string {
  const real = hexToBytes(mainnetFixture.message)
  // The hook comes last, and is longer for an M… address.
  const message = Uint8Array.from([...real.subarray(0, 148 + 228), ...forwarderHookData(recipient)])
  message.set(hexToBytes(nonce), 12)
  message.set(word(amount), 148 + 68)
  if (expiration !== null) message.set(word(expiration), 148 + 196)
  return bytesToHex(message)
}

const attestation = (message: string) => ({ messages: [{ status: 'complete', message, attestation: mainnetFixture.attestation }] })
/** Circle, having attested `message`. */
const attested = (message: string) => circleAnswers(200, attestation(message))
/** Circle, asked about anything by `answer`. */
function circle(answer: (url: string) => Response) {
  const stub = jest.fn(async (url: string, _init?: RequestInit) => answer(url))
  global.fetch = stub as unknown as typeof fetch
  return stub
}
const isReattest = (url: string) => url.includes('/v2/reattest/')

/** Ask mainnet to deliver the burn. */
const deliver = async (more: Record<string, unknown> = {}) => {
  const res = await post({ sourceDomain: 6, transactionHash: BURN, ...more }, ON_MAINNET)
  return { status: res.status, body: await res.json() }
}
/** Ask, before a burn, whether Veil delivers to `recipient`. */
const check = async (recipient: string, more: Record<string, unknown> = {}) => {
  const res = await post({ action: 'check-recipient', recipient, ...more }, ON_MAINNET)
  return { status: res.status, body: await res.json() }
}
/** What a transfer from a chain Veil knows and has not open is answered. */
const closedChain = (name: string) => ({
  status: 503,
  body: {
    error:
      `Veil is not delivering from ${name} right now. Nothing is lost: Circle keeps your transfer, and Veil can ` +
      `deliver it once ${name} is open again.`,
    code: 'chain-closed',
  },
})
const setUp = async (walletKey: unknown, more: Record<string, unknown> = {}) => {
  const res = await post({ action: 'set-up-wallet', walletKey, ...more }, ON_MAINNET)
  return { status: res.status, body: await res.json() }
}

/** A new passkey, and the address of the mainnet wallet it makes. */
function newWallet() {
  const passkey = newPasskey()
  return { passkey, address: computeWalletAddress(MAINNET_WALLET_FACTORY, Buffer.from(passkey, 'hex'), Networks.PUBLIC) }
}
/** Leave the server's log out of the test's output. */
const quiet = (level: 'error' | 'warn' = 'error') => jest.spyOn(console, level).mockImplementation(() => undefined)

describe('mainnet, without its fee payer key', () => {
  it('is not offered, and says it is mainnet that is not, while testnet answers as before', async () => {
    process.env[KEY] = relayer.secret()
    const stub = circleAnswers(200, FEES)
    const res = await get(ON_MAINNET)
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual(MAINNET_CLOSED)
    expect(stub).not.toHaveBeenCalled()
    expect((await get('')).status).toBe(200)
  })

  it('says nothing about a recipient, and sets no wallet up', async () => {
    const { send, reads } = stellar({ wallet: null })
    const { passkey, address } = newWallet()
    expect(await check(address, { walletKey: passkey })).toEqual({ status: 503, body: MAINNET_CLOSED })
    expect(await setUp(passkey)).toEqual({ status: 503, body: MAINNET_CLOSED })
    expect(reads).toEqual([])
    expect(send).not.toHaveBeenCalled()
  })

  it('still says a transfer was delivered already, read from mainnet without the key', async () => {
    const { simulated, account } = stellar({ used: true })
    attested(mainnetMessage())
    expect(await deliver()).toEqual({
      status: 200,
      body: { status: 'already-delivered', recipient: VEIL_WALLET, amount: '54.925777' },
    })
    expect(simulated).toEqual([
      {
        fn: 'is_nonce_used',
        contract: CCTP_STELLAR_MAINNET.messageTransmitter,
        // Nobody's account: a read needs no signer.
        source: StrKey.encodeEd25519PublicKey(Buffer.alloc(32)),
        passphrase: Networks.PUBLIC,
        mode: undefined,
      },
    ])
    expect(account).not.toHaveBeenCalled()
  })

  // Breaks: a server that delivers nothing would keep sending expired transfers back to Circle.
  it.each([
    ['still to deliver', null],
    ['that has expired', BigInt(LATEST - 1)],
  ])('is not offered for a transfer %s, once the checks that need no key pass', async (_case, expiration) => {
    const { reads, send } = stellar()
    const stub = attested(mainnetMessage({ expiration }))
    expect(await deliver()).toEqual({ status: 503, body: MAINNET_CLOSED })
    // The recipient was read; no fee payer's balance, as there is no fee payer.
    expect(kindsRead(reads)).toEqual(['contractData'])
    expect(stub.mock.calls.filter(([url]) => isReattest(url))).toEqual([])
    expect(send).not.toHaveBeenCalled()
  })
})

describe('mainnet, with its fee payer key', () => {
  beforeEach(bothKeys)

  it("gives the mainnet fee payer, Base only, and Circle's mainnet Fast fee, and never a key", async () => {
    const stub = circleAnswers(200, FEES)
    stellar()
    const res = await get(ON_MAINNET)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toEqual({ relayer: mainnetPayer.publicKey(), network: 'mainnet', sources: [{ name: 'Base', domain: 6, fastFeeBps: 1.3 }] })
    expect(stub).toHaveBeenCalledWith('https://iris-api.circle.com/v2/burn/USDC/fees/6/27', expect.anything())
    expect(JSON.stringify(body)).not.toContain(mainnetPayer.secret())
    expect(JSON.stringify(body)).not.toContain(relayer.secret())
  })

  it("asks Circle's mainnet service about a burn on Base, and only Base", async () => {
    const stub = circleAnswers(404, {})
    stellar()
    expect(await deliver()).toEqual({
      status: 202,
      body: { status: 'waiting', detail: 'Circle has not seen this Base transaction yet.' },
    })
    expect(stub).toHaveBeenCalledWith(
      `https://iris-api.circle.com/v2/messages/6?transactionHash=${BURN}`,
      expect.objectContaining({ cache: 'no-store' }),
    )
    expect(await deliver({ sourceDomain: 0 })).toEqual(closedChain('Ethereum'))
    expect(await deliver({ sourceDomain: 5 })).toEqual({
      status: 400,
      body: { error: 'Send { sourceDomain, transactionHash }. The domains are 6 (Base).' },
    })
    expect(stub).toHaveBeenCalledTimes(1)
  })

  // Breaks: Veil's XLM would pay to deliver dust.
  it('refuses a transfer below 1 USDC, before asking Stellar about it', async () => {
    const { simulate, reads } = stellar()
    attested(mainnetMessage({ amount: 999_999n }))
    expect(await deliver()).toEqual({
      status: 422,
      body: { error: 'On mainnet Veil delivers transfers of 1 USDC or more.', code: 'below-minimum' },
    })
    expect(simulate).not.toHaveBeenCalled()
    expect(kindsRead(reads)).toEqual(['account'])
  })

  it("refuses a testnet transfer, as mainnet's contracts did not make it", async () => {
    const { simulate } = stellar()
    attested(fixture.message)
    expect((await deliver()).status).toBe(422)
    expect(simulate).not.toHaveBeenCalled()
  })

  it("delivers through Circle's mainnet contracts, on mainnet, signed by the mainnet fee payer", async () => {
    const { simulated, topUpRead, send } = stellar()
    attested(mainnetMessage())
    expect(await deliver()).toEqual({
      status: 200,
      body: { status: 'delivered', hash: SENT, recipient: VEIL_WALLET, amount: '54.925777', feeXlm: 0.0253765 },
    })
    expect(simulated.map(({ fn, contract }) => [fn, contract])).toEqual([
      ['is_nonce_used', CCTP_STELLAR_MAINNET.messageTransmitter],
      ['is_nonce_used', CCTP_STELLAR_MAINNET.messageTransmitter],
      ['mint_and_forward', CCTP_STELLAR_MAINNET.forwarder],
    ])
    expect(simulated[2]).toMatchObject({ source: mainnetPayer.publicKey(), passphrase: Networks.PUBLIC, mode: 'enforce' })
    const sent = sentTransaction(send)
    expect(sent.networkPassphrase).toBe(Networks.PUBLIC)
    expect(sent.source).toBe(mainnetPayer.publicKey())
    expect(mainnetPayer.verify(sent.hash(), sent.signatures[0].signature())).toBe(true)
    // Mainnet refuses the 100-stroop minimum bid, so the route bids what the wallet bids there.
    expect(Number(sent.fee)).toBe(100_000 + 150_000)
    // Friendbot and testnet's extra room are testnet's alone.
    expect(topUpRead).not.toHaveBeenCalled()
  })

  // Breaks: one delivery could spend more of Veil's XLM than it means to pay.
  it.each([
    [1_900_000, 200],
    [1_900_001, 422],
  ])('pays at most 0.2 XLM for a mainnet delivery, bid included: a resource fee of %i answers %i', async (resourceFee, status) => {
    const { send } = stellar({ resourceFee })
    attested(mainnetMessage())
    expect((await deliver()).status).toBe(status)
    expect(send).toHaveBeenCalledTimes(status === 200 ? 1 : 0)
  })
})

describe('who Veil delivers to on mainnet', () => {
  beforeEach(bothKeys)

  it("says yes, before and after the burn, to a wallet with Veil's settings and the passkey sent", async () => {
    const mine = newPasskey()
    stellar({ wallet: veilWallet({ signers: [newPasskey(), mine] }) })
    expect(await check(VEIL_WALLET, { walletKey: mine })).toEqual({
      status: 200,
      body: { network: 'mainnet', recipient: { address: VEIL_WALLET, ok: true } },
    })
    attested(mainnetMessage())
    expect(await deliver({ walletKey: mine })).toMatchObject({ status: 200, body: { status: 'delivered' } })
  })

  // Breaks: USDC is sent to a wallet this website cannot move it from, or one already on its way is not delivered.
  it('refuses a wallet made in the Android app before the burn, and still delivers what is on its way to it', async () => {
    const mine = newPasskey()
    const { send } = stellar({ wallet: veilWallet({ signers: [mine], origin: VEIL_ANDROID_ORIGIN }) })
    const recipient = { address: VEIL_WALLET, ok: false, reason: MADE_IN_THE_APP, code: 'android-wallet' }
    expect(await check(VEIL_WALLET, { walletKey: mine })).toEqual({ status: 200, body: { network: 'mainnet', recipient } })
    // The code the page may go on with is only for the passkey's own wallet.
    const without = [await check(VEIL_WALLET, {}), await check(VEIL_WALLET, { walletKey: newPasskey() })]
    expect(without.map(({ body }) => [body.recipient.ok, body.recipient.code])).toEqual([[false, 'no-passkey'], [false, undefined]])
    expect(send).not.toHaveBeenCalled()
    for (const walletKey of [mine, undefined]) {
      attested(mainnetMessage())
      expect(await deliver({ walletKey })).toMatchObject({ status: 200, body: { status: 'delivered', recipient: VEIL_WALLET, android: true } })
      pass(3_000)
    }
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('says a transfer arrived in a wallet made in the Android app, or just that it arrived when that cannot be read', async () => {
    const { state } = stellar({ used: true, wallet: veilWallet({ origin: VEIL_ANDROID_ORIGIN }) })
    attested(mainnetMessage())
    const arrived = { status: 'already-delivered', recipient: VEIL_WALLET, amount: '54.925777' }
    expect(await deliver()).toEqual({ status: 200, body: { ...arrived, android: true } })
    state.offline = ['contractData']
    expect(await deliver()).toEqual({ status: 200, body: arrived })
  })

  // Breaks: USDC would go, at Veil's cost, to a contract that is not a Veil wallet, or that has other settings.
  const refusedWallets: [string, () => Kept, string][] = [
    ['another contract', () => veilWallet({ wasm: '11'.repeat(32) }), NOT_A_WALLET],
    ["a wallet with another site's settings", () => veilWallet({ rpId: 'elsewhere.example' }), WRONG_SETTINGS],
    ['a wallet with another origin', () => veilWallet({ origin: ELSEWHERE }), WRONG_SETTINGS],
  ]
  it.each(refusedWallets)('refuses %s, before and after the burn, and sends nothing', async (_case, wallet, reason) => {
    const { account, send } = stellar({ wallet: wallet() })
    expect((await check(VEIL_WALLET)).body.recipient).toEqual({ address: VEIL_WALLET, ok: false, reason })
    attested(mainnetMessage())
    expect(await deliver()).toEqual({ status: 422, body: { error: reason, code: 'recipient-refused', recipient: VEIL_WALLET } })
    expect(account).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  it('refuses a wallet that does not answer to the passkey sent, before and after the burn', async () => {
    const { send } = stellar()
    const walletKey = newPasskey()
    expect((await check(VEIL_WALLET, { walletKey })).body.recipient).toEqual({ address: VEIL_WALLET, ok: false, reason: WRONG_PASSKEY })
    attested(mainnetMessage())
    expect(await deliver({ walletKey })).toMatchObject({ status: 422, body: { error: WRONG_PASSKEY, code: 'recipient-refused' } })
    expect(send).not.toHaveBeenCalled()
  })

  // Breaks: a browser without the wallet's passkey sends USDC to a wallet it cannot move it from.
  it('asks for the passkey before the burn, and not to deliver what is on its way', async () => {
    const { send } = stellar()
    expect((await check(VEIL_WALLET)).body.recipient).toEqual({
      address: VEIL_WALLET,
      ok: false,
      reason: 'This browser has no passkey for this wallet. Recover the wallet here first, then try again.',
      code: 'no-passkey',
    })
    expect(send).not.toHaveBeenCalled()
    attested(mainnetMessage())
    expect(await deliver()).toMatchObject({ status: 200, body: { status: 'delivered', recipient: VEIL_WALLET } })
  })

  // Breaks: money would go to an address before Veil knows what will be there.
  it('refuses a wallet that is not there yet, before and after the burn, and says Veil can set it up', async () => {
    const { send } = stellar({ wallet: null })
    const { passkey: walletKey, address } = newWallet()
    expect((await check(address, { walletKey })).body.recipient).toEqual({ address, ok: false, reason: NOT_SET_UP, setup: true })
    attested(mainnetMessage({ recipient: address }))
    expect(await deliver({ walletKey })).toEqual({
      status: 422,
      body: { error: NOT_SET_UP, code: 'recipient-refused', recipient: address, setup: true },
    })
    expect(send).not.toHaveBeenCalled()
  })

  it.each([
    ['no passkey', () => undefined, NOBODY_THERE],
    ["another wallet's passkey", newPasskey, 'This address is not the Veil wallet of the passkey sent with it.'],
    ['a passkey that is not one', () => '04abc', "Veil could not read this wallet's passkey, so it cannot tell this is a Veil wallet's address."],
  ])('does not offer to set up an address with nothing there, with %s', async (_case, passkey, reason) => {
    stellar({ wallet: null })
    const { address } = newWallet()
    expect((await check(address, { walletKey: passkey() })).body.recipient).toEqual({ address, ok: false, reason })
  })

  // Breaks: the passkey would be written into every log that keeps addresses.
  it('reads the passkey from the body only, and answers nothing about a recipient to GET', async () => {
    circleAnswers(200, FEES)
    stellar({ wallet: null })
    const { passkey, address } = newWallet()
    const res = await post({ action: 'check-recipient', recipient: address }, `${ON_MAINNET}&walletKey=${passkey}`)
    expect((await res.json()).recipient).toEqual({ address, ok: false, reason: NOBODY_THERE })
    const got = await get(`${ON_MAINNET}&recipient=${address}&walletKey=${passkey}`)
    expect(await got.json()).not.toHaveProperty('recipient')
  })

  it('refuses to check a recipient that is not a Stellar address', async () => {
    const { reads } = stellar()
    for (const recipient of ['0x2fD58815305AAe7A561bcf01f9262972531f7B13', '', 7 as unknown as string]) {
      expect(await check(recipient)).toEqual({ status: 400, body: { error: 'That recipient is not a Stellar address.' } })
    }
    // Only the fee payer's balance, read for every mainnet question.
    expect(kindsRead(reads)).toEqual(['account'])
  })

  describe('a spending account', () => {
    const OFF = 'This spending account does not take USDC. Turn USDC on in Assets: 0.5 XLM is set aside for it.'
    const KEPT = 'Nothing is lost: Circle keeps your transfer, and Veil can deliver it once the account can take it.'
    const ALONE = 'On mainnet Veil delivers to a spending account (G…) only when the Veil wallet it goes with asks for it.'
    /** A person's wallet and spending account, and what the page sends with every question of its own. */
    const person = (line: Line | 'gone' = { room: 1_000 }, wallet: Partial<Kept> = {}) => {
      const account = Keypair.random().publicKey()
      const walletKey = newPasskey()
      return { account, own: { wallet: VEIL_WALLET, walletKey }, there: { wallet: veilWallet({ signers: [walletKey], ...wallet }), spending: { [account]: line } } }
    }

    // Breaks: a deposit made on the website cannot be used there by somebody whose wallet the Android app set up.
    it('is paid when it can take USDC and the request names a Veil wallet and its passkey', async () => {
      for (const origin of [WEB, VEIL_ANDROID_ORIGIN]) {
        const { account, own, there } = person(undefined, { origin })
        const { send } = stellar(there)
        const android = origin === VEIL_ANDROID_ORIGIN ? true : undefined
        expect((await check(account, { ...own, sourceDomain: 6 })).body.recipient).toEqual({ address: account, ok: true, android })
        attested(mainnetMessage({ recipient: account }))
        // Whoever has the account's key moves it, wherever the wallet was made, so the app is not said to be where it is spent.
        expect(await deliver(own)).toEqual({
          status: 200,
          body: { status: 'delivered', hash: SENT, recipient: account, amount: '54.925777', feeXlm: 0.0253765 },
        })
        expect(send).toHaveBeenCalledTimes(1)
        jest.restoreAllMocks()
        pass(3_000)
        jest.spyOn(Date, 'now').mockImplementation(() => clock)
      }
    })

    // Breaks: Veil delivers to an account that comes with no Veil wallet. The wallet and the passkey named are public,
    // so they do not prove that the account is that wallet's own: the route cannot tell, and does not say it can.
    it('is refused, unread, without a wallet to go with it, and to a wallet that is not the passkey’s', async () => {
      const { account, own, there } = person()
      const { reads, send } = stellar(there)
      expect((await check(account)).body.recipient).toEqual({ address: account, ok: false, reason: ALONE })
      attested(mainnetMessage({ recipient: account }))
      expect(await deliver()).toEqual({ status: 422, body: { error: ALONE, code: 'recipient-refused', recipient: account } })
      expect(kindsRead(reads)).toEqual(['account'])
      expect(await deliver({ ...own, walletKey: newPasskey() })).toMatchObject({ status: 422, body: { error: WRONG_PASSKEY, code: 'recipient-refused' } })
      expect(await deliver({ wallet: own.wallet })).toMatchObject({ status: 422, body: { code: 'no-passkey' } })
      expect(send).not.toHaveBeenCalled()
    })

    // Breaks: the forwarder's payment fails at Veil's cost, and the person is not told what would let it through.
    it.each([
      ['has not turned USDC on', null, 'usdc-off', /^This spending account does not take USDC\. Turn USDC on in Assets/],
      ['is not authorised', { room: 1_000, authorised: false }, 'usdc-blocked', /may not receive USDC now/],
      ['is full', { room: 50 }, 'usdc-full', /no room for (100|54\.925777) more USDC/],
      ['has been merged', 'gone', 'no-account', /is not on Stellar/],
    ] as [string, Line | 'gone', string, RegExp][])('is refused, before and after the burn, when it %s, and can be paid once that has changed', async (_case, line, code, words) => {
      const { account, own, there } = person(line)
      const { send, state } = stellar(there)
      const before = (await check(account, own)).body.recipient
      expect(before).toMatchObject({ address: account, ok: false, code })
      expect(before.reason).toMatch(words)
      attested(mainnetMessage({ recipient: account }))
      const after = await deliver(own)
      expect(after).toMatchObject({ status: 422, body: { code, recipient: account } })
      expect(after.body.error).toMatch(words)
      expect(after.body.error).toContain(KEPT)
      expect(send).not.toHaveBeenCalled()

      state.spending = { [account]: { room: 55 } }
      expect(await deliver(own)).toMatchObject({ status: 200, body: { status: 'delivered', recipient: account } })
    })

    // Breaks: USDC is turned off between Veil's look and its delivery, and the person reads the network's own words for it.
    it('is told what to turn on when the delivery cannot be simulated because of it, and nothing is sent', async () => {
      const { account, own, there } = person()
      const { send, state } = stellar({ ...there, deliveryError: 'HostError: Error(Contract, #13)' })
      state.onDeliverySimulated = () => {
        state.spending = { [account]: null }
      }
      attested(mainnetMessage({ recipient: account }))
      expect(await deliver(own)).toEqual({ status: 422, body: { error: `${OFF} ${KEPT}`, code: 'usdc-off', recipient: account } })
      expect(send).not.toHaveBeenCalled()
      // It can take it, so the reason is another.
      state.onDeliverySimulated = undefined
      state.spending = { [account]: { room: 1_000 } }
      expect((await deliver(own)).body.error).toMatch(/^The network refused the delivery/)
    })

    // Breaks: they turn USDC on as told, ask again, and only then hear that Veil waits an hour, or will not try at all.
    it('is told the same when the delivery then fails on Stellar, with when Veil tries again, and that it will not after a second one', async () => {
      const { account, own, there } = person()
      const { send, state } = stellar({ ...there, outcome: 'FAILED' })
      const turnOff = () => {
        state.spending = { [account]: null }
      }
      const turnOn = () => {
        state.spending = { [account]: { room: 1_000 } }
      }
      state.onPoll = turnOff
      quiet()
      attested(mainnetMessage({ recipient: account }))
      const once = {
        status: 422,
        body: {
          error: `Veil tried to deliver this transfer and it failed on Stellar. ${OFF} ${KEPT}`,
          code: 'usdc-off',
          recipient: account,
          retryAt: new Date(clock + HOUR_MS).toISOString(),
        },
      }
      expect(await deliver(own)).toEqual(once)
      // Asked again with it still off, and with it on.
      expect(await deliver(own)).toEqual(once)
      turnOn()
      expect(await deliver(own)).toMatchObject({ status: 409, body: { code: 'delivery-failed', retryAt: once.body.retryAt } })
      expect(send).toHaveBeenCalledTimes(1)

      // The hour is over: only the account stands in the way.
      pass(HOUR_MS)
      turnOff()
      expect(await deliver(own)).toEqual({ status: 422, body: { error: `${OFF} ${KEPT}`, code: 'usdc-off', recipient: account } })
      turnOn()
      const twice = {
        status: 422,
        body: {
          error:
            'Veil tried twice to deliver this transfer and it failed on Stellar both times, so Veil will not try it again by itself. ' +
            `${OFF} Circle keeps your transfer.`,
          code: 'usdc-off',
          recipient: account,
        },
      }
      expect(await deliver(own)).toEqual(twice)
      expect(await deliver(own)).toEqual(twice)
      turnOn()
      expect(await deliver(own)).toMatchObject({ status: 409, body: { code: 'delivery-failed-twice' } })
      expect(send).toHaveBeenCalledTimes(2)
    })

    it('is said to have been paid already whoever asks, without being read', async () => {
      const { account } = person()
      const { reads } = stellar({ used: true })
      attested(mainnetMessage({ recipient: account }))
      expect(await deliver()).toEqual({ status: 200, body: { status: 'already-delivered', recipient: account, amount: '54.925777' } })
      expect(kindsRead(reads)).toEqual(['account'])
    })

    it('needs the wallet it goes with to be there', async () => {
      const { account, there } = person()
      const { passkey, address } = newWallet()
      stellar({ ...there, wallet: null })
      expect((await check(account, { wallet: address, walletKey: passkey })).body.recipient).toEqual({ address: account, ok: false, reason: NOT_SET_UP, setup: true })
    })
  })

  it('refuses a muxed address, before and after the burn, without reading it', async () => {
    const { reads, send } = stellar()
    const muxed = StrKey.encodeMed25519PublicKey(Buffer.alloc(40, 3))
    const own = { wallet: VEIL_WALLET, walletKey: newPasskey() }
    const reason = 'On mainnet Veil delivers to Veil wallets (C…) and their spending accounts (G…), not to an M… address.'
    expect((await check(muxed, own)).body.recipient).toEqual({ address: muxed, ok: false, reason })
    attested(mainnetMessage({ recipient: muxed }))
    expect(await deliver(own)).toEqual({ status: 422, body: { error: reason, code: 'recipient-refused', recipient: muxed } })
    expect(kindsRead(reads)).toEqual(['account'])
    expect(send).not.toHaveBeenCalled()
  })

  it('says so when mainnet cannot be read', async () => {
    stellar({ offline: ['contractData'] })
    quiet()
    expect(await check(VEIL_WALLET)).toEqual({ status: 502, body: { error: 'The network could not be reached. Try again.' } })
  })

  it('answers too many questions about recipients from one place with 429', async () => {
    stellar()
    const person = Keypair.random().publicKey()
    for (let asked = 0; asked < 1_200; asked += 1) {
      expect((await check(person)).status).toBe(200)
      pass(1_000)
    }
    expect(await check(person)).toEqual({ status: 429, body: { error: 'Too many requests from here. Try again within the hour.' } })
  }, 30_000)

  it('is not asked on testnet, which answers these questions as it always has', async () => {
    const { reads, send } = stellar({ wallet: null })
    const { passkey, address } = newWallet()
    for (const body of [{ action: 'check-recipient', recipient: address }, { action: 'set-up-wallet', walletKey: passkey }]) {
      const res = await post(body)
      expect(res.status).toBe(400)
      expect((await res.json()).error).toMatch(/^Send \{ sourceDomain, transactionHash \}\. The domains are 6 \(Base Sepolia\), 0 /)
    }
    expect(reads).toEqual([])
    expect(send).not.toHaveBeenCalled()
  })
})

describe('where mainnet is asked from', () => {
  beforeEach(bothKeys)

  const wrongSite = {
    status: 403,
    body: { error: 'On mainnet, Veil brings USDC in only at https://app.useveilapp.xyz.', code: 'wrong-site' },
  }
  const inProduction = () => Object.assign(process.env, { NODE_ENV: 'production' })

  // Breaks: a page at another address has a wallet set up for the web wallet's own, and burns USDC to it.
  it.each([
    ['another site', ELSEWHERE],
    ['a page at an address that only starts as Veil’s does', 'https://app.useveilapp.xyz.elsewhere.example'],
    ['no page', null],
    ['a localhost page, in production', 'http://localhost:3000'],
  ])('answers nothing about a wallet, and sets none up, for %s', async (_case, from) => {
    inProduction()
    const { reads, send, simulate } = stellar({ wallet: null })
    const { passkey, address } = newWallet()
    page = from
    expect(await check(address, { walletKey: passkey })).toEqual(wrongSite)
    expect(await setUp(passkey)).toEqual(wrongSite)
    expect(kindsRead(reads)).toEqual(['account'])
    expect(simulate).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  it("answers the web wallet's own address in production, and a localhost page only outside it", async () => {
    stellar()
    expect((await check(VEIL_WALLET)).status).toBe(200)
    page = 'http://localhost:3000'
    expect((await check(VEIL_WALLET)).status).toBe(200)
    inProduction()
    expect(await check(VEIL_WALLET)).toEqual(wrongSite)
    page = WEB
    expect((await check(VEIL_WALLET)).status).toBe(200)
  })

  it('delivers what is on its way whoever asks', async () => {
    inProduction()
    stellar()
    attested(mainnetMessage())
    page = ELSEWHERE
    expect((await deliver()).body.status).toBe('delivered')
  })
})

// ── Setting a wallet up ─────────────────────────────────────────────────────

describe('setting up a mainnet wallet', () => {
  beforeEach(bothKeys)

  /** What a simulation on mainnet asked for on 22 December 2026. */
  const SETUP_FEE = 756_819
  const failed = { error: 'Veil could not set your wallet up on Stellar. Try again in a few minutes.', code: 'setup-failed' }
  const paused = { error: 'Veil is not setting up new wallets on Stellar mainnet right now. Try again later.', code: 'setup-closed' }
  const nothingThere = (more: Faked = {}) => stellar({ wallet: null, resourceFee: SETUP_FEE, ...more })

  // Breaks: a wallet would be set up with settings other than Veil's.
  it("deploys the passkey's own wallet with Veil's settings, whatever else is sent, and reads it back", async () => {
    const { simulated, send, reads } = nothingThere()
    const { passkey, address } = newWallet()
    expect(await setUp(passkey, { rpId: 'elsewhere.example', origin: ELSEWHERE, recipient: VEIL_WALLET })).toEqual({
      status: 200,
      body: { status: 'ready', address, created: true, hash: SENT, feeXlm: 0.0253765 },
    })
    expect(simulated).toEqual([
      { fn: 'deploy', contract: MAINNET_WALLET_FACTORY, source: mainnetPayer.publicKey(), passphrase: Networks.PUBLIC, mode: 'enforce' },
    ])
    const sent = sentTransaction(send)
    const args = (sent.operations[0] as Operation.InvokeHostFunction).func.invokeContract().args()
    expect(args.map((arg) => arg.bytes().toString('hex'))).toEqual([
      passkey,
      Buffer.from('app.useveilapp.xyz').toString('hex'),
      Buffer.from('https://app.useveilapp.xyz').toString('hex'),
    ])
    expect(Number(sent.fee)).toBe(100_000 + SETUP_FEE)
    expect(mainnetPayer.verify(sent.hash(), sent.signatures[0].signature())).toBe(true)
    // Before, at its turn in the queue, and after it landed.
    expect(kindsRead(reads).filter((kind) => kind === 'contractData')).toHaveLength(3)
    // And the wallet can now be paid.
    expect((await check(address, { walletKey: passkey })).body.recipient).toEqual({ address, ok: true })
  })

  it('leaves a wallet that is there already as it is, even when no more are set up', async () => {
    const { passkey, address } = newWallet()
    quiet('warn')
    const { send } = stellar({ wallet: veilWallet({ signers: [passkey] }), payerStroops: 60_000_000n })
    expect(await setUp(passkey)).toEqual({ status: 200, body: { status: 'ready', address, created: false } })
    expect(send).not.toHaveBeenCalled()
  })

  it('says a wallet that is there with other settings is not ready', async () => {
    const { passkey, address } = newWallet()
    const { send } = stellar({ wallet: veilWallet({ signers: [passkey], origin: ELSEWHERE }) })
    expect(await setUp(passkey)).toEqual({ status: 422, body: { error: WRONG_SETTINGS, code: 'recipient-refused', recipient: address } })
    expect(send).not.toHaveBeenCalled()
  })

  // Breaks: Veil would call a wallet ready without looking at it.
  type Meanwhile = [string, (passkey: string) => Partial<Kept>, number, Record<string, unknown>]
  const meanwhile: Meanwhile[] = [
    ["Veil's settings", () => ({}), 200, { status: 'ready', created: false }],
    ['other settings', () => ({ origin: ELSEWHERE }), 422, { error: WRONG_SETTINGS, code: 'recipient-refused' }],
    ["the Android app's settings", () => ({ origin: VEIL_ANDROID_ORIGIN }), 422, { error: MADE_IN_THE_APP, code: 'android-wallet' }],
  ]
  it.each(meanwhile)('looks again when the wallet appeared meanwhile, with %s', async (_case, other, status, body) => {
    const { passkey } = newWallet()
    const found = veilWallet({ signers: [passkey], ...other(passkey) })
    quiet()

    // Seen when the setup is simulated: nothing is sent.
    const before = nothingThere({ setupError: 'HostError: Error(Contract, #3)' })
    before.state.onSetupSimulated = () => {
      before.state.wallet = found
    }
    expect(await setUp(passkey)).toMatchObject({ status, body })
    expect(before.send).not.toHaveBeenCalled()

    // Seen only when Veil's own transaction fails.
    const after = nothingThere({ outcome: 'FAILED' })
    after.state.onPoll = () => {
      after.state.wallet = found
    }
    expect(await setUp(passkey)).toMatchObject({ status, body })
    expect(after.send.mock.calls.length).toBeGreaterThan(0)
  })

  it('says a wallet made in the Android app is not one to bring USDC to from here', async () => {
    const { passkey, address } = newWallet()
    const { send } = stellar({ wallet: veilWallet({ signers: [passkey], origin: VEIL_ANDROID_ORIGIN }) })
    expect(await setUp(passkey)).toEqual({ status: 422, body: { error: MADE_IN_THE_APP, code: 'android-wallet', recipient: address } })
    expect(send).not.toHaveBeenCalled()
  })

  it('checks what it finds after its own transaction landed, before saying it is ready', async () => {
    const { passkey, address } = newWallet()
    const { state } = nothingThere()
    state.onPoll = () => {
      state.wallet = veilWallet({ signers: [passkey], rpId: 'elsewhere.example' })
    }
    expect(await setUp(passkey)).toEqual({ status: 422, body: { error: WRONG_SETTINGS, code: 'recipient-refused', recipient: address } })
  })

  it('does not call it ready until it can be read back', async () => {
    const { passkey, address } = newWallet()
    const { state, send } = nothingThere()
    state.onPoll = () => {
      state.wallet = null
    }
    expect(await setUp(passkey)).toEqual({ status: 503, body: BUSY })
    state.wallet = veilWallet({ signers: [passkey] })
    expect(await setUp(passkey)).toEqual({ status: 200, body: { status: 'ready', address, created: false } })
    expect(send).toHaveBeenCalledTimes(1)
  })

  // Breaks: Veil's fee payer would sign for something other than a fee.
  const strange: [string, () => Faked][] = [
    [
      'asks for a signature',
      () => ({
        setupAuth: [
          new xdr.SorobanAuthorizationEntry({
            credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
            rootInvocation: new xdr.SorobanAuthorizedInvocation({
              function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
                new xdr.InvokeContractArgs({ contractAddress: new Address(VEIL_WALLET).toScAddress(), functionName: 'transfer', args: [] }),
              ),
              subInvocations: [],
            }),
          }),
        ],
      }),
    ],
    ['makes another address', () => ({ setupAddress: VEIL_WALLET })],
    ['is refused by the network', () => ({ setupError: 'HostError: Error(Contract, #2)' })],
  ]
  it.each(strange)('sends nothing when the call %s', async (_case, faked) => {
    quiet()
    const { send } = nothingThere(faked())
    expect(await setUp(newPasskey())).toEqual({ status: 502, body: failed })
    expect(send).not.toHaveBeenCalled()
  })

  it('says so when it fails on Stellar, and is not sure when no result came', async () => {
    quiet()
    const { state } = nothingThere({ outcome: 'FAILED' })
    expect(await setUp(newPasskey())).toEqual({ status: 502, body: failed })
    state.outcome = 'NOT_FOUND'
    expect(await setUp(newPasskey())).toEqual({ status: 503, body: BUSY })
  })

  it.each([
    [1_400_000, 200],
    [1_400_001, 503],
  ])('pays at most 0.15 XLM, bid included: a resource fee of %i answers %i', async (resourceFee, status) => {
    quiet()
    const { send } = nothingThere({ resourceFee })
    const answer = await setUp(newPasskey())
    expect(answer.status).toBe(status)
    if (status === 503) expect(answer.body).toEqual(paused)
    expect(send).toHaveBeenCalledTimes(status === 200 ? 1 : 0)
  })

  // Breaks: new wallets would use up the XLM that transfers already burned are waiting for.
  it.each([
    [80_000_000n, 200],
    [79_999_999n, 503],
  ])('stops below 8 XLM, while deliveries go on: with %s stroops it answers %i', async (payerStroops, status) => {
    quiet('warn')
    const { send, state } = nothingThere({ payerStroops })
    const answer = await setUp(newPasskey())
    expect(answer.status).toBe(status)
    if (status === 503) expect(answer.body).toEqual(paused)
    expect(send).toHaveBeenCalledTimes(status === 200 ? 1 : 0)
    state.wallet = veilWallet()
    attested(mainnetMessage())
    expect((await deliver()).status).toBe(200)
  })

  const usedUp = { status: 429, body: { error: 'Veil has set up as many wallets from here as it will today. Try again tomorrow.' } }

  // Breaks: one caller uses up the day's wallets, or takes a turn in the queue that deliveries wait in.
  it('sets up 3 wallets a day for one caller, and past that asks the network for nothing but the wallet', async () => {
    const { state, account, simulate, send } = nothingThere()
    const next = () => {
      state.wallet = null
      return setUp(newPasskey())
    }
    for (let made = 0; made < 3; made += 1) expect((await next()).status).toBe(200)
    for (const wait of [0, 2 * HOUR_MS, 21 * HOUR_MS]) {
      pass(wait)
      expect(await next()).toEqual(usedUp)
    }
    expect([account, simulate, send].map((calls) => calls.mock.calls.length)).toEqual([3, 3, 3])
    const me = caller
    caller = '198.51.100.7'
    expect((await next()).status).toBe(200)
    caller = me
    pass(HOUR_MS)
    expect((await next()).status).toBe(200)
  })

  /** Let everything that can go on without the clock go on. */
  const settle = async () => {
    for (let turn = 0; turn < 30; turn += 1) await new Promise(setImmediate)
  }

  // Breaks: transfers already burned wait behind wallets being set up.
  it('has one wallet under way for each caller and three in all, and lets a delivery go ahead of those that wait', async () => {
    const { state, account, send } = nothingThere({ at: { [VEIL_WALLET]: veilWallet() } })
    let release = () => undefined as void
    const held = new Promise<void>((resolve) => {
      release = () => resolve()
    })
    state.onAccount = () => held
    // Each wallet is at its own address once it is made.
    state.onPoll = () => {
      const made = state.wallet
      if (made) state.at[computeWalletAddress(MAINNET_WALLET_FACTORY, Buffer.from(made.signers[0], 'hex'), Networks.PUBLIC)] = made
      state.wallet = null
    }
    const from = (who: string) => {
      caller = who
      return setUp(newPasskey())
    }
    const under = [from('203.0.113.1')]
    await settle()
    expect(account).toHaveBeenCalledTimes(1)
    expect(await from('203.0.113.1')).toEqual({ status: 503, body: BUSY })
    under.push(from('203.0.113.2'), from('203.0.113.3'))
    await settle()
    expect(await from('203.0.113.4')).toEqual({ status: 503, body: BUSY })

    attested(mainnetMessage())
    caller = '203.0.113.5'
    const delivery = deliver()
    await settle()
    // One at a time: the first is still under way.
    expect(account).toHaveBeenCalledTimes(1)
    release()
    expect((await delivery).status).toBe(200)
    expect((await Promise.all(under)).map(({ status }) => status)).toEqual([200, 200, 200])
    const called = send.mock.calls.map(([tx]) =>
      ((tx as Transaction).operations[0] as Operation.InvokeHostFunction).func.invokeContract().functionName().toString(),
    )
    expect(called).toEqual(['deploy', 'mint_and_forward', 'deploy', 'deploy'])
    // There is room again, for those told to come back too.
    expect((await from('203.0.113.4')).status).toBe(200)
    expect((await from('203.0.113.1')).status).toBe(200)
  })

  // Breaks: a person is told that their wallets for the day are used up, and none was made.
  const notSent: [string, () => Faked][] = [
    ...strange,
    ['would cost more than Veil pays', () => ({ resourceFee: 1_400_001 })],
    ['cannot be simulated', () => ({ offline: ['simulate'] })],
  ]
  it.each(notSent)('counts nothing against the caller when the call %s', async (_case, faked) => {
    quiet()
    const { state, send } = nothingThere(faked())
    for (let tries = 0; tries < 4; tries += 1) expect((await setUp(newPasskey())).status).toBeGreaterThanOrEqual(502)
    expect(send).not.toHaveBeenCalled()
    Object.assign(state, { setupAuth: undefined, setupAddress: undefined, setupError: undefined, resourceFee: SETUP_FEE, offline: [] })
    expect((await setUp(newPasskey())).status).toBe(200)
  })

  // Breaks: transactions that may have landed are not counted, and Veil pays for more than it means to.
  it('counts one that was sent and had no answer', async () => {
    quiet()
    const { send } = nothingThere()
    send.mockRejectedValue(new Error('offline'))
    for (let tries = 0; tries < 3; tries += 1) expect((await setUp(newPasskey())).status).toBe(502)
    expect(await setUp(newPasskey())).toEqual(usedUp)
    expect(send).toHaveBeenCalledTimes(3)
  })

  it('sets up 60 a day over all', async () => {
    const { state } = nothingThere()
    const next = (from: string) => {
      state.wallet = null
      caller = from
      return setUp(newPasskey())
    }
    expect((await next('203.0.113.0')).status).toBe(200)
    pass(DAY_MS - HOUR_MS / 2)
    for (let made = 1; made < 60; made += 1) expect((await next(`203.0.113.${made}`)).status).toBe(200)
    for (let asked = 0; asked < 3; asked += 1) expect(await next('198.51.100.1')).toEqual({ status: 503, body: paused })
    // A day after the first there is room again, and those refusals took nothing from the caller's own 3 a day.
    pass(HOUR_MS / 2)
    for (let made = 0; made < 3; made += 1) expect((await next('198.51.100.1')).status).toBe(200)
  })

  it('counts nothing when the network did not take it', async () => {
    quiet()
    const { state } = nothingThere({ sendStatus: 'TRY_AGAIN_LATER' })
    const walletKey = newPasskey()
    for (let tries = 0; tries < 61; tries += 1) {
      if (tries % 3 === 0) caller = `203.0.113.${tries}`
      expect(await setUp(walletKey)).toEqual({ status: 503, body: BUSY })
    }
    caller = '198.51.100.2'
    for (let tries = 0; tries < 4; tries += 1) expect((await setUp(walletKey)).status).toBe(503)
    state.sendStatus = 'PENDING'
    expect((await setUp(walletKey)).status).toBe(200)
  })

  it('sends one transaction when asked twice at once', async () => {
    const { send } = nothingThere()
    const { passkey } = newWallet()
    const first = setUp(passkey)
    caller = '198.51.100.3'
    const answers = await Promise.all([first, setUp(passkey)])
    expect(answers.map(({ status, body }) => [status, body.created])).toEqual([[200, true], [200, false]])
    expect(send).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['nothing', undefined],
    ['something that is not hex', 'zz'.repeat(65)],
    ['something that is not text', 7],
    ['65 bytes that are not a point on P-256', `04${'11'.repeat(64)}`],
  ])('refuses %s for a passkey, reading nothing about it', async (_case, walletKey) => {
    const { reads } = nothingThere()
    expect(await setUp(walletKey)).toMatchObject({ status: 400, body: { code: 'bad-wallet-key' } })
    expect(kindsRead(reads)).toEqual(['account'])
  })

  it('says so when the network cannot be reached, and is asked again safely', async () => {
    quiet()
    const { state } = nothingThere({ offline: ['simulate'] })
    const walletKey = newPasskey()
    expect(await setUp(walletKey)).toEqual({ status: 502, body: { error: 'The network could not be reached. Try again.' } })
    state.offline = []
    expect((await setUp(walletKey)).status).toBe(200)
  })
})

describe("mainnet's fee payer", () => {
  beforeEach(bothKeys)

  // Breaks: Veil would take burns it cannot pay to deliver, and they would wait undelivered.
  it.each([
    ['does not exist', null],
    ['holds less than 5 XLM', 49_999_999n],
  ])('closes mainnet when its fee payer %s, before asking Circle anything', async (_case, payerStroops) => {
    const stub = circleAnswers(200, FEES)
    const warn = quiet('warn')
    const { send } = stellar({ payerStroops, wallet: null })
    const res = await get(ON_MAINNET)
    const answers = [{ status: res.status, body: await res.json() }, await check(VEIL_WALLET), await setUp(newPasskey()), await deliver()]
    for (const answer of answers) expect(answer).toEqual({ status: 503, body: MAINNET_CLOSED })
    expect(stub).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalled()
    expect(JSON.stringify(warn.mock.calls)).not.toContain(mainnetPayer.secret())
  })

  it('keeps mainnet open at 5 XLM, warning below 8 XLM without giving away the key', async () => {
    circleAnswers(200, FEES)
    const warn = quiet('warn')
    stellar({ payerStroops: 50_000_000n })
    expect((await get(ON_MAINNET)).status).toBe(200)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]).toContain(mainnetPayer.publicKey())
    expect(JSON.stringify(warn.mock.calls)).not.toContain(mainnetPayer.secret())
  })

  it('says nothing while its fee payer holds 8 XLM or more', async () => {
    circleAnswers(200, FEES)
    const warn = quiet('warn')
    stellar({ payerStroops: 80_000_000n })
    expect((await get(ON_MAINNET)).status).toBe(200)
    expect(warn).not.toHaveBeenCalled()
  })

  // Breaks: every question would cost a read of the ledger, or a fee payer emptied an hour ago would still be trusted.
  it('reads the balance once a minute, however often it is asked', async () => {
    circleAnswers(200, FEES)
    quiet('warn')
    const { reads, state } = stellar()
    const balanceReads = () => kindsRead(reads).filter((type) => type === 'account').length
    expect((await get(ON_MAINNET)).status).toBe(200)
    expect((await check(VEIL_WALLET)).status).toBe(200)
    expect(balanceReads()).toBe(1)

    state.payerStroops = 10_000_000n
    pass(59_999)
    expect((await get(ON_MAINNET)).status).toBe(200)
    expect(balanceReads()).toBe(1)
    pass(1)
    expect((await get(ON_MAINNET)).status).toBe(503)
    expect(balanceReads()).toBe(2)
  })

  it('says so when the balance cannot be read, and reads it again on the next question', async () => {
    const stub = circleAnswers(200, FEES)
    quiet()
    quiet('warn')
    const { reads, state } = stellar({ offline: ['account'] })
    const res = await get(ON_MAINNET)
    for (const answer of [{ status: res.status, body: await res.json() }, await deliver()]) {
      expect(answer).toEqual({ status: 502, body: { error: 'The network could not be reached. Try again.' } })
    }
    expect(stub).not.toHaveBeenCalled()
    // Each of the two asked every RPC once.
    expect(kindsRead(reads)).toEqual(Array(2 * mainnetUpstreams().length).fill('account'))
    reads.length = 0
    state.offline = []
    expect((await get(ON_MAINNET)).status).toBe(200)
    expect(kindsRead(reads)).toEqual(['account'])
  })
})

describe('a mainnet delivery that fails on Stellar', () => {
  beforeEach(bothKeys)

  const failedOnce = (at: number) => ({
    error: 'Veil tried to deliver this transfer and it failed on Stellar.',
    code: 'delivery-failed',
    hash: SENT,
    retryAt: new Date(at + HOUR_MS).toISOString(),
  })
  const failedTwice = {
    error: 'Veil tried twice to deliver this transfer and it failed on Stellar both times, so Veil will not try it again by itself.',
    code: 'delivery-failed-twice',
    hash: SENT,
  }

  // Breaks: each try costs Veil's XLM, and the page would try a transfer that cannot be delivered every few seconds.
  it('is refused for an hour, tried once more, and after failing again refused until the server restarts', async () => {
    const logged = quiet()
    const start = clock
    const { send } = stellar({ outcome: 'FAILED' })
    attested(mainnetMessage())

    expect(await deliver()).toEqual({ status: 409, body: failedOnce(start) })
    pass(HOUR_MS - 1)
    expect(await deliver()).toEqual({ status: 409, body: failedOnce(start) })
    expect(send).toHaveBeenCalledTimes(1)

    pass(1)
    expect(await deliver()).toEqual({ status: 409, body: failedTwice })
    expect(send).toHaveBeenCalledTimes(2)
    pass(100 * HOUR_MS)
    expect(await deliver()).toEqual({ status: 409, body: failedTwice })
    expect(send).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(logged.mock.calls)).not.toContain(mainnetPayer.secret())
  })

  // Breaks: two tabs asking at once would have Veil pay for the same failure twice.
  it('is not sent again by a second question that was already waiting its turn', async () => {
    quiet()
    const { send, reads, state } = stellar({ outcome: 'FAILED' })
    // The first fails only once the second is past its own checks, in the queue behind it.
    state.onPoll = async () => {
      while (kindsRead(reads).filter((kind) => kind === 'contractData').length < 2) await new Promise(setImmediate)
      await new Promise(setImmediate)
    }
    attested(mainnetMessage())
    const answers = await Promise.all([deliver(), deliver()])
    expect(answers).toEqual([{ status: 409, body: failedOnce(clock) }, { status: 409, body: failedOnce(clock) }])
    expect(send).toHaveBeenCalledTimes(1)
  })

  // Breaks: a person whose USDC arrived is told it failed.
  it('is answered as delivered, and not counted, when it was delivered meanwhile', async () => {
    const { state, send } = stellar({ outcome: 'FAILED' })
    state.onPoll = () => {
      state.used = true
    }
    attested(mainnetMessage())
    expect(await deliver()).toEqual({
      status: 200,
      body: { status: 'already-delivered', recipient: VEIL_WALLET, amount: '54.925777' },
    })
    // Had it been counted, this would be refused.
    Object.assign(state, { used: false, onPoll: undefined, outcome: 'SUCCESS' })
    expect((await deliver()).body.status).toBe('delivered')
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('is counted when nobody can say whether it was delivered', async () => {
    quiet()
    const { state } = stellar({ outcome: 'FAILED' })
    state.onPoll = () => {
      state.offline = ['simulate']
    }
    attested(mainnetMessage())
    expect(await deliver()).toEqual({ status: 409, body: failedOnce(clock) })
  })

  it('is attested again, and not counted, when it expired on the way', async () => {
    const { state } = stellar({ outcome: 'FAILED' })
    state.onPoll = () => {
      state.latest = LATEST + 10
    }
    const nonce = freshNonce()
    const stub = attested(mainnetMessage({ nonce, expiration: BigInt(LATEST + 10) }))
    expect((await deliver()).status).toBe(202)
    expect(stub.mock.calls.filter(([url]) => isReattest(url))).toHaveLength(1)
    // Circle's new attestation is delivered at once.
    Object.assign(state, { onPoll: undefined, outcome: 'SUCCESS' })
    pass(5_000)
    attested(mainnetMessage({ nonce, expiration: BigInt(LATEST + 10_000) }))
    expect((await deliver()).body.status).toBe('delivered')
  })

  // Breaks: a delivery that may still land is remembered as a failure.
  it('is not counted when its result never came', async () => {
    const { send } = stellar({ outcome: 'NOT_FOUND' })
    attested(mainnetMessage())
    for (let tries = 0; tries < 2; tries += 1) {
      expect(await deliver()).toEqual({ status: 502, body: { error: 'The delivery did not succeed (NOT_FOUND).', hash: SENT } })
    }
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('is not remembered on testnet, which answers as it always has', async () => {
    const { send } = stellar({ outcome: 'FAILED' })
    circleAnswers(200, { messages: [{ status: 'complete', message: fixture.message, attestation: fixture.attestation }] })
    for (let tries = 0; tries < 2; tries += 1) {
      const res = await post({ sourceDomain: 6, transactionHash: BURN })
      expect(res.status).toBe(502)
      expect(await res.json()).toEqual({ error: 'The delivery did not succeed (FAILED).', hash: SENT })
    }
    expect(send).toHaveBeenCalledTimes(2)
  })
})

describe('a mainnet delivery the network does not take', () => {
  beforeEach(bothKeys)

  // Breaks: nothing reached the ledger, yet the transfer is refused for an hour as if it had failed there.
  const notTaken: [string, rpc.Api.SendTransactionStatus, xdr.TransactionResultResult | undefined][] = [
    ['its fee was too low for the moment', 'ERROR', xdr.TransactionResultResult.txInsufficientFee()],
    ["the fee payer's sequence number had moved on", 'ERROR', xdr.TransactionResultResult.txBadSeq()],
    ['the network was busy', 'TRY_AGAIN_LATER', undefined],
    ['it had it already', 'DUPLICATE', undefined],
  ]
  it.each(notTaken)('is busy, not failed, when %s, and is tried again', async (_case, sendStatus, sendError) => {
    quiet()
    const { send, state } = stellar({ sendStatus, sendError })
    attested(mainnetMessage())
    for (let tries = 0; tries < 2; tries += 1) expect(await deliver()).toEqual({ status: 503, body: BUSY })
    Object.assign(state, { sendStatus: 'PENDING', sendError: undefined })
    expect((await deliver()).body.status).toBe('delivered')
    expect(send).toHaveBeenCalledTimes(3)
  })

  // Breaks: mainnet stays open on a balance read a minute ago, and people burn USDC Veil cannot deliver.
  it.each([
    ['cannot pay', () => xdr.TransactionResultResult.txInsufficientBalance()],
    ['does not exist', () => xdr.TransactionResultResult.txNoAccount()],
  ])('closes mainnet when the fee payer %s, and reads its balance again', async (_case, sendError) => {
    quiet()
    quiet('warn')
    circleAnswers(200, FEES)
    const { state } = stellar({ sendStatus: 'ERROR', sendError: sendError() })
    attested(mainnetMessage())
    expect(await deliver()).toEqual({ status: 503, body: MAINNET_CLOSED })
    state.payerStroops = 10_000_000n
    expect((await get(ON_MAINNET)).status).toBe(503)
    // Topped up: the transfer was never counted as failed.
    Object.assign(state, { payerStroops: 1_000_000_000n, sendStatus: 'PENDING', sendError: undefined })
    pass(60_000)
    expect((await deliver()).body.status).toBe('delivered')
  })

  it("gives the delivery back to the caller's 30 an hour, and to everyone's 300", async () => {
    quiet()
    const { state } = stellar({ sendStatus: 'TRY_AGAIN_LATER' })
    attested(mainnetMessage())
    const me = caller
    for (let tries = 0; tries < 301; tries += 1) {
      // Thirty-one from one caller, and the rest from ten others.
      caller = tries < 31 ? me : `203.0.113.${tries % 10}`
      expect((await deliver()).status).toBe(503)
      pass(1_000)
    }
    state.sendStatus = 'PENDING'
    caller = me
    expect((await deliver()).status).toBe(200)
  }, 30_000)

  // Breaks: two people bring USDC in at the same moment, and one is told "TRY_AGAIN_LATER" instead of having it delivered a few seconds later.
  it.each<[string, rpc.Api.SendTransactionStatus, xdr.TransactionResultResult | undefined]>([
    ['has one waiting', 'TRY_AGAIN_LATER', undefined],
    ['took the number first', 'ERROR', xdr.TransactionResultResult.txBadSeq()],
  ])('is busy on testnet when another server %s, which the page asks again, and counts nothing', async (_when, sendStatus, sendError) => {
    const { send, state } = stellar({ sendStatus, sendError })
    circleAnswers(200, { messages: [{ status: 'complete', message: fixture.message, attestation: fixture.attestation }] })
    const deliver = () => post({ sourceDomain: 6, transactionHash: BURN })
    for (let tries = 0; tries < 31; tries += 1) {
      const res = await deliver()
      expect({ status: res.status, body: await res.json() }).toEqual({ status: 503, body: BUSY })
      pass(1_000)
    }
    expect(send).toHaveBeenCalledTimes(31)
    state.sendStatus = 'PENDING'
    expect((await deliver()).status).toBe(200)
  })

  // Breaks: another server used its number, so it never goes through, and the page stops asking although the next try delivers it.
  it('is busy on testnet when it is not seen in time, and is found delivered when it was after all', async () => {
    const { state } = stellar({ outcome: 'NOT_FOUND' })
    circleAnswers(200, { messages: [{ status: 'complete', message: fixture.message, attestation: fixture.attestation }] })
    const res = await post({ sourceDomain: 6, transactionHash: BURN })
    expect({ status: res.status, body: await res.json() }).toEqual({ status: 503, body: BUSY })
    state.used = true
    expect(await (await post({ sourceDomain: 6, transactionHash: BURN })).json()).toMatchObject({ status: 'already-delivered' })
  })

  it('is a 502 on testnet for any other reason, as it always was', async () => {
    const { send } = stellar({ sendStatus: 'ERROR', sendError: xdr.TransactionResultResult.txInsufficientFee() })
    circleAnswers(200, { messages: [{ status: 'complete', message: fixture.message, attestation: fixture.attestation }] })
    const res = await post({ sourceDomain: 6, transactionHash: BURN })
    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({ error: 'The network did not accept the delivery (ERROR).' })
    expect(send).toHaveBeenCalledTimes(1)
  })
})

describe('a transfer that waited too long', () => {
  beforeEach(bothKeys)

  const waiting = {
    status: 202,
    body: { status: 'waiting', detail: 'This transfer waited too long to be delivered, so Circle is attesting it again.' },
  }
  const reattests = (stub: ReturnType<typeof circle>) => stub.mock.calls.filter(([url]) => isReattest(url))

  // Breaks: an expired Fast transfer would wait undelivered, or Circle would be asked again every few seconds.
  it('is sent back to Circle on mainnet to attest again, at most once every 10 minutes, and waited for', async () => {
    const { send } = stellar()
    const nonce = freshNonce()
    const stub = attested(mainnetMessage({ nonce, expiration: BigInt(LATEST - 1) }))
    for (const wait of [0, 599_999, 1]) {
      pass(wait)
      expect(await deliver()).toEqual(waiting)
    }
    expect(reattests(stub).map(([url]) => url)).toEqual(Array(2).fill(`https://iris-api.circle.com/v2/reattest/${nonce}`))
    expect(reattests(stub)[0][1]).toMatchObject({ method: 'POST' })
    expect(send).not.toHaveBeenCalled()
  })

  // Breaks: Veil pays for a delivery that lands after the message expired, and fails.
  it.each([
    [LATEST + 2, 202],
    [LATEST + 3, 200],
  ])('counts as expired two ledgers early: at ledger 1000, one that expires at %i answers %i', async (expiration, status) => {
    const { send } = stellar()
    attested(mainnetMessage({ expiration: BigInt(expiration) }))
    expect((await deliver()).status).toBe(status)
    expect(send).toHaveBeenCalledTimes(status === 200 ? 1 : 0)
  })

  it('is attested again when it expired while waiting its turn', async () => {
    const { state, send } = stellar()
    state.onAccount = () => {
      state.latest = LATEST + 50
    }
    const stub = attested(mainnetMessage({ expiration: BigInt(LATEST + 50) }))
    expect(await deliver()).toEqual(waiting)
    expect(reattests(stub)).toHaveLength(1)
    expect(send).not.toHaveBeenCalled()
  })

  // Breaks: a transfer that failed and then expired waits an hour for nothing.
  it('is attested again even when its delivery failed before', async () => {
    quiet()
    const { state } = stellar({ outcome: 'FAILED' })
    const stub = attested(mainnetMessage({ expiration: BigInt(LATEST + 100) }))
    expect((await deliver()).status).toBe(409)
    state.latest = LATEST + 100
    expect(await deliver()).toEqual(waiting)
    expect(reattests(stub)).toHaveLength(1)
  })

  it.each([
    ['refuses', () => new Response('{}', { status: 500 })],
    ['cannot be reached', () => { throw new Error('offline') }],
  ])('is still waited for when Circle %s, and Circle is left alone for 10 minutes', async (_case, reattest) => {
    quiet()
    stellar()
    const message = mainnetMessage({ expiration: BigInt(LATEST - 1) })
    const stub = circle((url) => (isReattest(url) ? reattest() : new Response(JSON.stringify(attestation(message)))))
    expect(await deliver()).toEqual(waiting)
    pass(60_000)
    expect(await deliver()).toEqual(waiting)
    expect(reattests(stub)).toHaveLength(1)
  })

  it('is refused on testnet, as it always was, and Circle is not asked again', async () => {
    const { send } = stellar()
    const message = edited(148 + 196, Array.from(word(BigInt(LATEST - 1))))
    const stub = circleAnswers(200, { messages: [{ status: 'complete', message, attestation: fixture.attestation }] })
    const res = await post({ sourceDomain: 6, transactionHash: BURN })
    expect(res.status).toBe(422)
    expect(await res.json()).toEqual({ error: 'This transfer waited too long to be delivered, so Circle must attest it again.' })
    expect(stub).toHaveBeenCalledTimes(1)
    expect(send).not.toHaveBeenCalled()
  })

  it('is delivered on testnet up to its last ledger, as it always was', async () => {
    stellar()
    const message = edited(148 + 196, Array.from(word(BigInt(LATEST))))
    circleAnswers(200, { messages: [{ status: 'complete', message, attestation: fixture.attestation }] })
    expect((await post({ sourceDomain: 6, transactionHash: BURN })).status).toBe(200)
  })
})

// ── Circle, asked no more often than it allows ──────────────────────────────

describe('questions to Circle', () => {
  beforeEach(bothKeys)

  const hashOf = (n: number) => '0x' + n.toString(16).padStart(64, '0')
  /** `count` questions at once, each about another burn from chain `sourceDomain`, and from another caller. */
  const flood = (count: number, query = ON_MAINNET, from = 0, sourceDomain = 6) =>
    Promise.all(
      Array.from({ length: count }, (_, i) => {
        const n = from + i
        caller = `203.0.113.${n}`
        return post({ sourceDomain, transactionHash: hashOf(n + 1) }, query)
      }),
    )
  const statuses = async (answers: Promise<Response[]>) => (await answers).map((res) => res.status).sort()

  // Breaks: Circle blocks this server for five minutes, or a busy testnet holds mainnet's transfers up.
  it('are 15 at once, then 5 a second, on each network apart', async () => {
    const stub = circleAnswers(404, {})
    stellar()
    expect(await statuses(flood(17, ''))).toEqual([...Array(15).fill(202), 503, 503])
    expect(await statuses(flood(17))).toEqual([...Array(15).fill(202), 503, 503])
    expect(stub).toHaveBeenCalledTimes(30)
    pass(100)
    caller = '198.51.100.1'
    const refused = await post({ sourceDomain: 6, transactionHash: hashOf(99) }, ON_MAINNET)
    expect(refused.status).toBe(503)
    expect(await refused.json()).toEqual(BUSY)
    pass(200)
    expect((await post({ sourceDomain: 6, transactionHash: hashOf(99) }, ON_MAINNET)).status).toBe(202)
    expect(stub).toHaveBeenCalledTimes(31)
  })

  // Breaks: a real transfer waits behind questions about transactions Circle has never seen, or Circle is asked too often.
  it('about burns it has seen have as many again of their own', async () => {
    stellar()
    const pending = JSON.stringify({ messages: [{ status: 'pending_confirmations', attestation: 'PENDING' }] })
    const isNew = (url: string) => BigInt(url.split('transactionHash=')[1]) > 45n
    circle((url) => (isNew(url) ? new Response('{}', { status: 404 }) : new Response(pending)))
    for (const from of [0, 15, 30]) {
      expect(await statuses(flood(15, ON_MAINNET, from))).toEqual(Array(15).fill(202))
      pass(3_000)
    }
    // Forty-five it has seen, and none that is new, once the first fifteen are used.
    expect(await statuses(flood(15, ON_MAINNET, 45))).toEqual(Array(15).fill(202))
    expect(await statuses(flood(1, ON_MAINNET, 60))).toEqual([503])
    expect(await statuses(flood(16))).toEqual([...Array(15).fill(202), 503])
  })

  it('are 6 at once from one caller, then one a second, whatever is asked', async () => {
    stellar()
    const stub = circleAnswers(404, {})
    const me = caller
    for (let asked = 0; asked < 5; asked += 1) expect((await deliver({ transactionHash: hashOf(asked + 1) })).status).toBe(202)
    expect((await check(VEIL_WALLET)).status).toBe(200)
    expect(await deliver({ transactionHash: hashOf(9) })).toEqual({ status: 503, body: BUSY })
    expect(await check(VEIL_WALLET)).toEqual({ status: 503, body: BUSY })
    expect(stub).toHaveBeenCalledTimes(5)
    // Somebody else is not held up.
    caller = '198.51.100.1'
    expect((await deliver()).status).toBe(202)
    caller = me
    pass(1_000)
    expect((await deliver()).status).toBe(202)
    expect((await deliver()).status).toBe(503)
  })

  it('let the page ask every five seconds for half an hour', async () => {
    circleAnswers(404, {})
    stellar()
    for (let at = 0; at < 30 * 60; at += 5) {
      expect((await deliver()).status).toBe(202)
      pass(5_000)
    }
  })

  it('are asked once for everyone who asks the same within 3 seconds', async () => {
    const stub = circleAnswers(404, {})
    stellar()
    const upper = '0x' + BURN.slice(2).toUpperCase()
    const answers = await Promise.all([deliver(), deliver(), deliver({ transactionHash: upper })])
    expect(answers.map(({ status }) => status)).toEqual([202, 202, 202])
    expect(stub).toHaveBeenCalledTimes(1)
    pass(2_999)
    await deliver()
    expect(stub).toHaveBeenCalledTimes(1)
    pass(1)
    await deliver()
    expect(stub).toHaveBeenCalledTimes(2)
    // The same burn asked of testnet is another question.
    await post({ sourceDomain: 6, transactionHash: BURN })
    expect(stub).toHaveBeenCalledTimes(3)
  })

  it('are asked again at once after Circle could not be reached', async () => {
    quiet()
    stellar()
    circle(() => { throw new Error('offline') })
    expect((await deliver()).status).toBe(502)
    circleAnswers(404, {})
    expect((await deliver()).status).toBe(202)
  })

  it('leave the fee unknown for now, or as it last was, while Circle may not be asked', async () => {
    const stub = circle((url) => (url.includes('/fees/') ? new Response(JSON.stringify(FEES)) : new Response('{}', { status: 404 })))
    stellar()
    // World Chain alone: the route keeps the fees it has asked for, and no test before this one asks for its.
    process.env[CHAINS_VAR] = '14'
    const fee = async () => (await (await get(ON_MAINNET)).json()).sources[0].fastFeeBps
    await flood(15, ON_MAINNET, 0, 14)
    expect(await fee()).toBeNull()
    pass(200)
    expect(await fee()).toBe(1.3)
    // Five minutes on it is due to be asked again, but Circle may not be.
    pass(5 * 60_000)
    await flood(15, ON_MAINNET, 0, 14)
    const asked = stub.mock.calls.length
    expect(await fee()).toBe(1.3)
    expect(stub).toHaveBeenCalledTimes(asked)
  })

  it('to attest a transfer again do not wait for others', async () => {
    stellar()
    const message = mainnetMessage({ expiration: BigInt(LATEST - 1) })
    // One Circle has not been asked about before.
    const transactionHash = hashOf(1_000)
    const stub = circle((url) => (url.includes(transactionHash) ? new Response(JSON.stringify(attestation(message))) : new Response('{}', { status: 404 })))
    const reattests = () => stub.mock.calls.filter(([url]) => isReattest(url)).length
    await flood(15)
    expect(await deliver({ transactionHash })).toEqual({ status: 503, body: BUSY })
    expect(reattests()).toBe(0)
    pass(200)
    // The one question there is room for shows that Circle has seen it, and what is kept for those attests it again.
    expect((await deliver({ transactionHash })).status).toBe(202)
    expect(reattests()).toBe(1)
  })
})

describe('the two networks', () => {
  beforeEach(bothKeys)

  /** Circle, having attested the testnet transfer on its sandbox and `message` on mainnet. */
  const bothAttested = (message: string) =>
    circle((url) => new Response(JSON.stringify(url.includes('sandbox') ? { messages: [{ ...fixture, status: 'complete' }] } : attestation(message))))

  // Breaks: a busy testnet uses up mainnet's deliveries.
  it('count their deliveries apart', async () => {
    stellar()
    bothAttested(mainnetMessage())
    const onTestnet = () => post({ sourceDomain: 6, transactionHash: BURN })
    for (let sent = 0; sent < 30; sent += 1) {
      expect((await onTestnet()).status).toBe(200)
      pass(1_000)
    }
    expect((await onTestnet()).status).toBe(429)
    expect((await deliver()).status).toBe(200)
  })

  // Breaks: a slow testnet delivery holds mainnet's up.
  it('do not wait for each other', async () => {
    const { state, send } = stellar()
    let release = () => undefined as void
    const held = new Promise<void>((resolve) => {
      release = () => resolve()
    })
    state.onPoll = (host) => (host.includes('testnet') ? held : undefined)
    bothAttested(mainnetMessage())
    const slow = post({ sourceDomain: 6, transactionHash: BURN })
    while (send.mock.calls.length === 0) await new Promise(setImmediate)
    expect((await deliver()).status).toBe(200)
    release()
    expect((await slow).status).toBe(200)
  })
})

describe("mainnet's chains", () => {
  beforeEach(bothKeys)

  const listed = async () => (await (await get(ON_MAINNET)).json()).sources.map((source: { name: string }) => source.name)

  it('are those the server names, in the order Veil shows them', async () => {
    circleAnswers(200, FEES)
    stellar()
    process.env[CHAINS_VAR] = '3, 7,6,99'
    expect(await listed()).toEqual(['Base', 'Arbitrum', 'Polygon'])
    process.env[CHAINS_VAR] = MAINNET_SOURCE_CHAINS.map((chain) => chain.domain).join(',')
    expect(await listed()).toEqual(MAINNET_SOURCE_CHAINS.map((chain) => chain.name))
    process.env[CHAINS_VAR] = ' '
    expect(await listed()).toEqual(['Base'])
  })

  // Breaks: Veil takes a burn from a chain it has not opened, or delivers one it never tried.
  it('deliver when they are open, and wait when they are not', async () => {
    const walletKey = newPasskey()
    stellar({ wallet: veilWallet({ signers: [walletKey] }) })
    process.env[CHAINS_VAR] = '6,0'
    const stub = attested(mainnetMessage())
    expect((await deliver({ sourceDomain: 0 })).body.status).toBe('delivered')
    expect(stub).toHaveBeenCalledWith(`https://iris-api.circle.com/v2/messages/0?transactionHash=${BURN}`, expect.anything())
    // One Veil knows may have a transfer on its way: that can be asked for again. One it does not know cannot.
    expect(await deliver({ sourceDomain: 3 })).toEqual(closedChain('Arbitrum'))
    for (const question of [{ sourceDomain: 5 }, { sourceDomain: 3, transactionHash: '0x12' }]) {
      expect(await deliver(question)).toEqual({
        status: 400,
        body: { error: 'Send { sourceDomain, transactionHash }. The domains are 6 (Base), 0 (Ethereum).' },
      })
    }
    expect((await check(VEIL_WALLET, { sourceDomain: 0, walletKey })).body.recipient).toEqual({ address: VEIL_WALLET, ok: true })
    expect((await check(VEIL_WALLET, { sourceDomain: 3, walletKey })).body.recipient).toEqual({
      address: VEIL_WALLET,
      ok: false,
      reason: 'Veil is not taking deposits from that chain right now.',
      code: 'chain-closed',
    })
  })

  it('close mainnet when the setting names none of them', async () => {
    circleAnswers(200, FEES)
    stellar()
    process.env[CHAINS_VAR] = 'base'
    const res = await get(ON_MAINNET)
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual(MAINNET_CLOSED)
  })

  it("leave testnet's as they are", async () => {
    circleAnswers(200, FEES)
    process.env[CHAINS_VAR] = '6'
    expect((await (await get('')).json()).sources).toHaveLength(SOURCE_CHAINS.length)
  })
})

describe("mainnet's RPC", () => {
  beforeEach(bothKeys)

  const HOSTS = ['one.rpc.example', 'two.rpc.example']
  /** Two to ask, and Stellar behind them, with the one the route is using now. */
  const two = async () => {
    process.env.MAINNET_RPC_URLS = HOSTS.map((host) => `https://${host}`).join(',')
    process.env.MAINNET_RPC_PUBLIC_FALLBACK = 'off'
    delete process.env.MAINNET_RPC_URL
    delete process.env.SOROBAN_MAINNET_RPC_URL
    circleAnswers(200, FEES)
    const faked = stellar()
    expect((await get(ON_MAINNET)).status).toBe(200)
    const inUse = faked.reads[0].host
    faked.reads.length = 0
    // Past the time the balance is kept for, so that it is read again.
    pass(61_000)
    return { ...faked, inUse, other: HOSTS.find((host) => host !== inUse)! }
  }

  // Breaks: the first person on every new server is told to try again, because the first RPC in the list is down.
  it('passes over one that does not answer, for the whole request, and says nothing of it', async () => {
    const { reads, state, inUse, other } = await two()
    const warned = quiet('warn')
    const mine = newPasskey()
    state.wallet = veilWallet({ signers: [mine] })
    state.down = [inUse]
    expect(await check(VEIL_WALLET, { walletKey: mine })).toMatchObject({ status: 200, body: { recipient: { address: VEIL_WALLET, ok: true } } })
    expect(reads.map((read) => read.host)).toEqual([inUse, ...reads.slice(1).map(() => other)])
    expect(kindsRead(reads).slice(0, 2)).toEqual(['account', 'account'])
    expect(reads.length).toBeGreaterThan(2)
    // It is noted by its place in the list: a URL may carry a key.
    expect(warned).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(warned.mock.calls)).not.toContain('rpc.example')

    // The next request starts at the one that answered.
    pass(61_000)
    reads.length = 0
    expect((await get(ON_MAINNET)).status).toBe(200)
    expect(reads.map((read) => read.host)).toEqual([other])
  })

  // Breaks: each of two requests moves on by one, back to the one that is down, and asks it about the wallet.
  it('moves on once for all who asked at the same time', async () => {
    const { reads, state, inUse, other } = await two()
    quiet('warn')
    const mine = newPasskey()
    state.wallet = veilWallet({ signers: [mine] })
    state.down = [inUse]
    const ask = () => check(VEIL_WALLET, { walletKey: mine })
    for (const answer of await Promise.all([ask(), ask()])) expect(answer).toMatchObject({ status: 200, body: { recipient: { ok: true } } })
    expect(reads.map((read) => read.host)).toEqual([inUse, ...reads.slice(1).map(() => other)])
    expect(kindsRead(reads).filter((kind) => kind === 'account')).toHaveLength(2)
  })

  // Breaks: a balance read just before an RPC died vouches for it for a minute, and two at once go round in a circle.
  it('reads the balance again, elsewhere, once one dies in the middle of a request', async () => {
    const { reads, state, inUse, other } = await two()
    quiet()
    const mine = newPasskey()
    state.wallet = veilWallet({ signers: [mine] })
    const ask = () => check(VEIL_WALLET, { walletKey: mine })
    expect((await ask()).status).toBe(200)
    state.down = [inUse]
    expect((await ask()).status).toBe(502)
    reads.length = 0
    expect((await Promise.all([ask(), ask()])).map((answer) => answer.status)).toEqual([200, 200])
    expect(reads.map((read) => read.host)).toEqual(reads.map(() => other))
    expect(kindsRead(reads)).toContain('account')
  })

  // Breaks: a request joins a read of the balance made at an RPC the route has left since, and passes over the one that works.
  it('joins no read made at one it has left', async () => {
    const { state, inUse, ledger } = await two()
    quiet()
    quiet('warn')
    const mine = newPasskey()
    state.wallet = veilWallet({ signers: [mine] })
    /** The reads waiting at the first RPC, which dies once the first balance has been read there. */
    const waiting: { type: string; die: () => void }[] = []
    const usual = ledger.getMockImplementation()!
    let answered = 0
    ledger.mockImplementation(function (this: rpc.Server, ...keys: xdr.LedgerKey[]) {
      if (new URL(String(this.serverURL)).host !== inUse || answered++ === 0) return usual.apply(this, keys)
      return new Promise((_, fail) => waiting.push({ type: keys[0].switch().name, die: () => fail(new Error('timeout')) }))
    })
    const settle = () => new Promise((resolve) => setImmediate(resolve))
    const ask = () => check(VEIL_WALLET, { walletKey: mine })

    const first = ask()
    await settle()
    pass(61_000)
    const second = ask()
    await settle()
    expect(waiting.map((read) => read.type)).toEqual(['contractData', 'account'])
    waiting[0].die()
    expect((await first).status).toBe(502)
    // The route is at the RPC that works now. The second still waits at the other.
    const third = ask()
    await settle()
    waiting[1].die()
    expect([(await second).status, (await third).status]).toEqual([200, 200])
    expect(waiting).toHaveLength(2)
  })

  it('asks each once when none answers, and says it could not reach the network', async () => {
    const { reads, state } = await two()
    quiet('warn')
    quiet()
    state.down = HOSTS
    const res = await get(ON_MAINNET)
    expect({ status: res.status, body: await res.json() }).toEqual({
      status: 502,
      body: { error: 'The network could not be reached. Try again.' },
    })
    expect(reads.map((read) => read.host).sort()).toEqual(HOSTS)
    state.down = []
    expect((await get(ON_MAINNET)).status).toBe(200)
  })

  // Breaks: one call that is never answered would hold up every delivery after it.
  it('has a time limit on every call, and a call that runs out of time lets the next delivery through', async () => {
    quiet()
    const { ledger, simulate, account, send } = stellar()
    attested(mainnetMessage())
    account.mockRejectedValueOnce(new Error('timeout of 15000ms exceeded'))
    const [stuck, next] = await Promise.all([deliver(), deliver()])
    expect(stuck.status).toBe(502)
    expect(next).toMatchObject({ status: 200, body: { status: 'delivered' } })
    const limitOf = (server: unknown) => (server as { httpClient: { defaults: { timeout?: number } } }).httpClient.defaults.timeout
    const asked = [simulate, account, send].flatMap((spy) => spy.mock.contexts as unknown[])
    expect(asked.length).toBeGreaterThan(3)
    for (const server of asked) expect(limitOf(server)).toBe(15_000)
    // The fee payer's balance, which comes first and is asked of another RPC if one is slow, has less.
    const kinds = ledger.mock.calls.map((keys) => keys[0].switch().name)
    expect(new Set(kinds)).toEqual(new Set(['account', 'contractData']))
    expect(ledger.mock.contexts.map(limitOf)).toEqual(kinds.map((kind) => (kind === 'account' ? 5_000 : 15_000)))
  })

  it('leaves mainnet closed when there is none to ask', async () => {
    process.env.MAINNET_RPC_PUBLIC_FALLBACK = 'off'
    delete process.env.MAINNET_RPC_URL
    delete process.env.SOROBAN_MAINNET_RPC_URL
    delete process.env.MAINNET_RPC_URLS
    const stub = circleAnswers(200, FEES)
    const { ledger } = stellar()
    const res = await get(ON_MAINNET)
    const answers = [{ status: res.status, body: await res.json() }, await check(VEIL_WALLET), await setUp(newPasskey()), await deliver()]
    for (const answer of answers) expect(answer).toEqual({ status: 503, body: MAINNET_CLOSED })
    expect(stub).not.toHaveBeenCalled()
    expect(ledger).not.toHaveBeenCalled()
  })
})

describe('a server with only the mainnet fee payer key', () => {
  it('delivers to mainnet, and says it does not deliver to testnet', async () => {
    mainnetPayer = Keypair.random()
    process.env[MAINNET_VAR] = mainnetPayer.secret()
    circleAnswers(200, FEES)
    stellar()
    for (const res of [await get(''), await get('?network=testnet'), await post({ sourceDomain: 6, transactionHash: BURN })]) {
      expect(res.status).toBe(503)
      expect(await res.json()).toEqual({ error: 'Veil is not delivering cross-chain USDC on this server.' })
    }
    const res = await get(ON_MAINNET)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ relayer: mainnetPayer.publicKey(), network: 'mainnet' })
  })
})
