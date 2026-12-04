/**
 * @jest-environment node
 */
/**
 * Passkey-gated calls are simulated a second time after signing (#1567).
 *
 * A recording-mode simulation runs before the passkey has signed, so the
 * wallet's `__check_auth` never executes and the resources it reports leave
 * out everything that verifying the WebAuthn signature reads and spends. A
 * transaction assembled from it fails on chain with `ResourceLimitExceeded`
 * after the fee is charged (testnet: 9e406ce2…, 49714520…).
 *
 * What is pinned here, for every passkey-gated call that assembles its own
 * transaction:
 *  - the second simulation is of the SIGNED transaction;
 *  - what is submitted carries the second simulation's resources and fee;
 *  - the signed auth entry survives the second assembly;
 *  - a simulation with nothing for the passkey to sign costs no extra call.
 *
 * The Stellar SDK is real here, `assembleTransaction` included; only the RPC
 * server and the platform passkey prompt are stand-ins.
 */

import {
  Account,
  Address,
  Keypair,
  Networks,
  Operation,
  SorobanDataBuilder,
  StrKey,
  TransactionBuilder,
  BASE_FEE,
  Contract,
  nativeToScVal,
  xdr,
  type Transaction,
} from '@stellar/stellar-sdk'

import type { StorageAdapter } from '../core'
import type { TransactionSigner } from '../signer'

const mockServer = {
  getAccount: jest.fn(),
  simulateTransaction: jest.fn(),
  getLatestLedger: jest.fn(),
  sendTransaction: jest.fn(),
  getTransaction: jest.fn(),
}

jest.mock('@stellar/stellar-sdk', () => {
  const actual = jest.requireActual('@stellar/stellar-sdk')
  return { ...actual, rpc: { ...actual.rpc, Server: jest.fn(() => mockServer) } }
})

jest.mock('../webauthn', () => {
  const actual = jest.requireActual('../webauthn')
  return { ...actual, webAuthnProvider: { create: jest.fn(), authenticate: jest.fn() } }
})

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { InvisibleWalletCore } = require('../core') as typeof import('../core')
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { webAuthnProvider } = require('../webauthn') as typeof import('../webauthn')
const mockAuthenticate = webAuthnProvider.authenticate as jest.Mock

// ── Fixtures ──────────────────────────────────────────────────────────────────

const WALLET = StrKey.encodeContract(Buffer.alloc(32, 7))
const TOKEN = StrKey.encodeContract(Buffer.alloc(32, 3))
const RECIPIENT = Keypair.random().publicKey()
const FEE_PAYER = Keypair.random()
/** The fee payer as a TransactionSigner: the form the SDK takes on main and after #1312. */
const PAYER: TransactionSigner = {
  publicKey: FEE_PAYER.publicKey(),
  signTransaction: (txXdr, { networkPassphrase }) => {
    const tx = TransactionBuilder.fromXDR(txXdr, networkPassphrase)
    tx.sign(FEE_PAYER)
    return tx.toXDR()
  },
}

const PRIMARY_KEY = (() => { const k = new Uint8Array(65).fill(1); k[0] = 0x04; return k })()

/** Resources each simulation reports, so the test can tell which one was assembled. */
const RECORDING = { instructions: 1_000_000, resourceFee: 50_000 }
const ENFORCE = { instructions: 9_000_000, resourceFee: 400_000 }

function memoryStore(): StorageAdapter {
  const data = new Map(Object.entries({
    invisible_wallet_address: WALLET,
    invisible_wallet_key_id: 'cHJpbWFyeS1jcmVk',
    invisible_wallet_public_key: Buffer.from(PRIMARY_KEY).toString('hex'),
    invisible_wallet_user_id: 'aa'.repeat(16),
  }))
  return {
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => { data.set(k, v) },
    removeItem: (k) => { data.delete(k) },
  }
}

function makeWallet() {
  const core = new InvisibleWalletCore({
    factoryAddress: StrKey.encodeContract(Buffer.alloc(32, 9)),
    rpcUrl: 'https://soroban-testnet.stellar.org',
    networkPassphrase: Networks.TESTNET,
    rpId: 'app.useveilapp.xyz',
    storage: memoryStore(),
  })
  core.hydrate()
  return core
}

function sorobanData(r: { instructions: number; resourceFee: number }) {
  return new SorobanDataBuilder().setResources(r.instructions, 1000, 1000).setResourceFee(r.resourceFee)
}

/** A parsed simulation, as `rpc.Server.simulateTransaction` returns one. */
function simulation(r: typeof RECORDING, auth: xdr.SorobanAuthorizationEntry[]) {
  return {
    _parsed: true,
    id: '1',
    latestLedger: 1,
    events: [],
    minResourceFee: String(r.resourceFee),
    transactionData: sorobanData(r),
    result: { retval: xdr.ScVal.scvVoid(), auth },
  }
}

/** The entry recording mode returns: an unsigned address credential for WALLET over exactly this call. */
function recordingAuthEntry(op: Operation.InvokeHostFunction): xdr.SorobanAuthorizationEntry {
  const call = op.func.invokeContract()
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: new Address(WALLET).toScAddress(),
        nonce: xdr.Int64.fromString('123456789'),
        signatureExpirationLedger: 0,
        signature: xdr.ScVal.scvVoid(),
      })
    ),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: call.contractAddress(),
          functionName: call.functionName(),
          args: call.args(),
        })
      ),
      subInvocations: [],
    }),
  })
}

function fnName(tx: Transaction): string {
  return (tx.operations[0] as Operation.InvokeHostFunction).func.invokeContract().functionName().toString()
}

function opAuth(tx: Transaction): xdr.SorobanAuthorizationEntry[] {
  return (tx.operations[0] as Operation.InvokeHostFunction).auth ?? []
}

/**
 * Wire the RPC stand-in. A transaction whose operation carries no auth is a
 * recording-mode simulation; one carrying signed auth is the enforce-mode one.
 * `wantsAuth: false` models a call that needs no address credential.
 */
function wireServer(opts: { wantsAuth?: boolean } = {}) {
  const simulated: Transaction[] = []
  const sent: Transaction[] = []
  mockServer.getAccount.mockImplementation(async () => new Account(FEE_PAYER.publicKey(), '100'))
  mockServer.getLatestLedger.mockResolvedValue({ sequence: 5000 })
  mockServer.simulateTransaction.mockImplementation(async (tx: Transaction) => {
    if (fnName(tx) === 'get_nonce') {
      return { result: { retval: nativeToScVal(41n, { type: 'u64' }) }, latestLedger: 1 }
    }
    simulated.push(tx)
    if (opAuth(tx).length === 0) {
      const auth = opts.wantsAuth === false ? [] : [recordingAuthEntry(tx.operations[0] as Operation.InvokeHostFunction)]
      return simulation(RECORDING, auth)
    }
    return simulation(ENFORCE, [])
  })
  mockServer.sendTransaction.mockImplementation(async (tx: Transaction) => {
    sent.push(tx)
    return { status: 'PENDING', hash: 'a'.repeat(64) }
  })
  mockServer.getTransaction.mockResolvedValue({ status: 'SUCCESS' })
  return { simulated, sent }
}

function assertion() {
  return {
    authData: new Uint8Array(37).fill(5),
    clientDataJSON: new TextEncoder().encode('{"type":"webauthn.get"}'),
    signature: new Uint8Array(64).fill(6),
    publicKeyBytes: null,
  }
}

function isSigned(entry: xdr.SorobanAuthorizationEntry): boolean {
  return entry.credentials().address().signature().switch().name !== 'scvVoid'
}

function instructionsOf(tx: Transaction): number {
  return tx.toEnvelope().v1().tx().ext().sorobanData().resources().instructions()
}

beforeEach(() => {
  jest.clearAllMocks()
  mockAuthenticate.mockResolvedValue(assertion())
})

const calls: Array<[string, (w: InstanceType<typeof InvisibleWalletCore>) => Promise<unknown>]> = [
  ['sendPayment', (w) => w.sendPayment(PAYER, RECIPIENT, 10_000_000n, TOKEN, 'rent')],
  ['setGuardian', (w) => w.setGuardian(PAYER, Keypair.random().publicKey())],
  ['approve', (w) => w.approve(PAYER, RECIPIENT, TOKEN, 5_000_000n)],
]

describe.each(calls)('%s() with a passkey wallet', (_name, run) => {
  it('simulates the signed transaction and submits with that simulation\'s resources', async () => {
    const { simulated, sent } = wireServer()

    await run(makeWallet())

    // Recording first (no auth), then enforce with the passkey-signed entry.
    expect(simulated).toHaveLength(2)
    expect(opAuth(simulated[0])).toHaveLength(0)
    expect(opAuth(simulated[1])).toHaveLength(1)
    expect(isSigned(opAuth(simulated[1])[0])).toBe(true)

    expect(sent).toHaveLength(1)
    const submitted = sent[0]
    // The footprint and budget that cover __check_auth, not the recording ones.
    expect(instructionsOf(submitted)).toBe(ENFORCE.instructions)
    // Fee = inclusion fee + the enforce resource fee, with the recording one
    // taken out rather than added on top.
    expect(Number(submitted.fee)).toBe(Number(BASE_FEE) + ENFORCE.resourceFee)
    // Re-assembling did not swap the signed entry back for the unsigned one.
    expect(opAuth(submitted)).toHaveLength(1)
    expect(isSigned(opAuth(submitted)[0])).toBe(true)
    expect(mockAuthenticate).toHaveBeenCalledTimes(1)
  })

  it('needs no second simulation when nothing asks the passkey to sign', async () => {
    const { simulated, sent } = wireServer({ wantsAuth: false })

    await run(makeWallet())

    expect(simulated).toHaveLength(1)
    expect(mockAuthenticate).not.toHaveBeenCalled()
    expect(instructionsOf(sent[0])).toBe(RECORDING.instructions)
  })

  it('surfaces a failed second simulation instead of submitting', async () => {
    const { sent } = wireServer()
    const base = mockServer.simulateTransaction.getMockImplementation()!
    mockServer.simulateTransaction.mockImplementation(async (tx: Transaction) =>
      fnName(tx) !== 'get_nonce' && opAuth(tx).length > 0
        ? { _parsed: true, id: '1', latestLedger: 1, events: [], error: 'HostError: Error(Auth, InvalidAction)' }
        : base(tx)
    )

    await expect(run(makeWallet())).rejects.toThrow(/Simulation failed: HostError/)
    expect(sent).toHaveLength(0)
  })
})

it('sendPayment keeps the memo through the second assembly', async () => {
  const { sent } = wireServer()
  await makeWallet().sendPayment(PAYER, RECIPIENT, 1n, TOKEN, 'invoice-42')
  expect(sent[0].memo.value?.toString()).toBe('invoice-42')
})

it('SEP-43 signTransaction returns XDR assembled from the signed simulation', async () => {
  const { simulated } = wireServer()
  const unsigned = new TransactionBuilder(new Account(FEE_PAYER.publicKey(), '100'), {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(new Contract(TOKEN).call(
      'transfer',
      nativeToScVal(WALLET, { type: 'address' }),
      nativeToScVal(RECIPIENT, { type: 'address' }),
      nativeToScVal(1n, { type: 'i128' }),
    ))
    .setTimeout(30)
    .build()

  const xdrOut = await makeWallet().getSep43Wallet().signTransaction(unsigned.toXDR())
  const signed = TransactionBuilder.fromXDR(
    typeof xdrOut === 'string' ? xdrOut : (xdrOut as { signedTxXdr: string }).signedTxXdr,
    Networks.TESTNET,
  ) as Transaction

  expect(simulated).toHaveLength(2)
  expect(instructionsOf(signed)).toBe(ENFORCE.instructions)
  expect(isSigned(opAuth(signed)[0])).toBe(true)
})
