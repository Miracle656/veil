/**
 * @jest-environment node
 */
/**
 * Re-simulation after passkey signing (#1567).
 *
 * Every passkey-gated Soroban transaction must be simulated TWICE:
 *   1. Recording mode (no auth entries yet) to discover which entries need
 *      authorisation.
 *   2. Enforce mode (carrying the signed WebAuthn auth entries) so the
 *      footprint and resource budget cover `__check_auth` (stored signer lookup,
 *      nonce check, and secp256r1 verification).
 *
 * Unlike `additionalSigners.test.ts`, `@stellar/stellar-sdk` — including
 * `SorobanRpc.assembleTransaction` — is REAL here. Recording and enforce
 * simulations return distinct footprints, CPU budgets, and resource fees so
 * every test verifies the final transaction actually came from simulating the
 * *signed* transaction.
 */

import {
  Account,
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Keypair,
  Memo,
  Networks,
  Operation,
  SorobanDataBuilder,
  StrKey,
  Transaction,
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk'

import type { StorageAdapter } from '../core'
import { SEP43_ERROR_EXTERNAL } from '../sep43'
import { createKeypairSigner } from '../signer'

// ── RPC + WebAuthn stand-ins (Stellar SDK & assembleTransaction stay real) ────

const mockServer = {
  getAccount: jest.fn(),
  simulateTransaction: jest.fn(),
  getLatestLedger: jest.fn(),
  sendTransaction: jest.fn(),
  getTransaction: jest.fn(),
}

jest.mock('@stellar/stellar-sdk', () => {
  const actual = jest.requireActual('@stellar/stellar-sdk')
  return {
    ...actual,
    rpc: {
      ...actual.rpc,
      Server: jest.fn(() => mockServer),
    },
  }
})

jest.mock('../webauthn', () => {
  const actual = jest.requireActual('../webauthn')
  return {
    ...actual,
    webAuthnProvider: { create: jest.fn(), authenticate: jest.fn() },
  }
})

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { InvisibleWalletCore } = require('../core') as typeof import('../core')
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { webAuthnProvider } = require('../webauthn') as typeof import('../webauthn')
const mockCreate = webAuthnProvider.create as jest.Mock
const mockAuthenticate = webAuthnProvider.authenticate as jest.Mock

// ── Fixtures ──────────────────────────────────────────────────────────────────

const WALLET = StrKey.encodeContract(Buffer.alloc(32, 7))
const FACTORY = StrKey.encodeContract(Buffer.alloc(32, 9))
const TOKEN = StrKey.encodeContract(Buffer.alloc(32, 11))
const SPENDER = StrKey.encodeContract(Buffer.alloc(32, 13))
const FEE_PAYER_KP = Keypair.random()
const RECIPIENT_KP = Keypair.random()
const GUARDIAN_KP = Keypair.random()
const SPONSOR_KP = Keypair.random()
const ACCOUNT_SEQUENCE = '100'
const EXPECTED_TX_SEQUENCE = '101'
const WALLET_NONCE = 17n

function p256Key(fill: number): Uint8Array {
  const key = new Uint8Array(65).fill(fill)
  key[0] = 0x04
  return key
}

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex')

const PRIMARY_KEY = p256Key(1)
const NEW_KEY = p256Key(2)

const PRIMARY_BINDING: Record<string, string> = {
  invisible_wallet_address: WALLET,
  invisible_wallet_key_id: 'cHJpbWFyeS1jcmVk',
  invisible_wallet_public_key: hex(PRIMARY_KEY),
  invisible_wallet_user_id: 'bb'.repeat(16),
}

// Distinct resources so we can tell recording-mode output apart from enforce-mode output.
const RECORDING_INSTRUCTIONS = 120_000
const RECORDING_READ_BYTES = 800
const RECORDING_WRITE_BYTES = 400
const RECORDING_RESOURCE_FEE = 12_000

const ENFORCE_INSTRUCTIONS = 2_850_000
const ENFORCE_READ_BYTES = 4_200
const ENFORCE_WRITE_BYTES = 1_100
const ENFORCE_RESOURCE_FEE = 195_000

function ledgerKey(contract: string, symbol: string): xdr.LedgerKey {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(contract).toScAddress(),
      key: xdr.ScVal.scvSymbol(symbol),
      durability: xdr.ContractDataDurability.persistent(),
    })
  )
}

const RECORDING_READ_ONLY_KEY = ledgerKey(TOKEN, 'instance')
const ENFORCE_SIGNER_KEY = ledgerKey(WALLET, 'signers')
const ENFORCE_NONCE_KEY = ledgerKey(WALLET, 'nonce')

function recordingTransactionData(): SorobanDataBuilder {
  return new SorobanDataBuilder()
    .setReadOnly([RECORDING_READ_ONLY_KEY])
    .setReadWrite([])
    .setResources(RECORDING_INSTRUCTIONS, RECORDING_READ_BYTES, RECORDING_WRITE_BYTES)
    .setResourceFee(RECORDING_RESOURCE_FEE)
}

function enforceTransactionData(): SorobanDataBuilder {
  return new SorobanDataBuilder()
    .setReadOnly([RECORDING_READ_ONLY_KEY, ENFORCE_SIGNER_KEY])
    .setReadWrite([ENFORCE_NONCE_KEY])
    .setResources(ENFORCE_INSTRUCTIONS, ENFORCE_READ_BYTES, ENFORCE_WRITE_BYTES)
    .setResourceFee(ENFORCE_RESOURCE_FEE)
}

function memoryStore(initial: Record<string, string>): StorageAdapter & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial))
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => { data.set(k, v) },
    removeItem: (k) => { data.delete(k) },
  }
}

function makeWallet(store: StorageAdapter) {
  const core = new InvisibleWalletCore({
    factoryAddress: FACTORY,
    rpcUrl: 'https://soroban-testnet.stellar.org',
    networkPassphrase: Networks.TESTNET,
    rpId: 'app.useveilapp.xyz',
    storage: store,
  })
  core.hydrate()
  return core
}

function assertion() {
  return {
    authData: new Uint8Array(37).fill(5),
    clientDataJSON: new TextEncoder().encode('{"type":"webauthn.get"}'),
    signature: new Uint8Array(64).fill(6),
    publicKeyBytes: null,
  }
}

function recordingAuthEntry(
  contractAddress: string,
  fn: string,
  args: xdr.ScVal[],
): xdr.SorobanAuthorizationEntry {
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: new Address(WALLET).toScAddress(),
        nonce: xdr.Int64.fromString('987654321'),
        signatureExpirationLedger: 0,
        signature: xdr.ScVal.scvVoid(),
      })
    ),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: new Address(contractAddress).toScAddress(),
          functionName: fn,
          args,
        })
      ),
      subInvocations: [],
    }),
  })
}

function unwrapInner(tx: Transaction | { innerTransaction: Transaction }): Transaction {
  return 'innerTransaction' in tx ? tx.innerTransaction : tx
}

interface WiredServerState {
  sent: Transaction[]
  simulatedCalls: Array<{ fn: string; authCount: number; addlResources: unknown; tx: Transaction }>
}

function wireServer(opts: {
  enforceError?: string
  recordingAuth?: 'wallet' | 'none' | 'sourceAccount'
} = {}): WiredServerState {
  const state: WiredServerState = { sent: [], simulatedCalls: [] }
  const authMode = opts.recordingAuth ?? 'wallet'

  mockServer.getAccount.mockImplementation(async () => new Account(FEE_PAYER_KP.publicKey(), ACCOUNT_SEQUENCE))
  mockServer.getLatestLedger.mockResolvedValue({ sequence: 5000 })
  mockServer.simulateTransaction.mockImplementation(
    async (rawTx: Transaction | { innerTransaction: Transaction }, addlResources?: unknown) => {
      const tx = unwrapInner(rawTx)
      const op = tx.operations[0] as Operation.InvokeHostFunction
      const invokeArgs = op.func.invokeContract()
      const fn = invokeArgs.functionName().toString()
      const contractAddr = Address.fromScAddress(invokeArgs.contractAddress()).toString()

      if (fn === 'get_nonce') {
        return {
          _parsed: true,
          id: 'sim-nonce',
          result: { retval: nativeToScVal(WALLET_NONCE, { type: 'u64' }), auth: [] },
          minResourceFee: '0',
          transactionData: recordingTransactionData(),
          events: [],
          latestLedger: 5000,
        }
      }

      const authCount = (op.auth ?? []).length
      state.simulatedCalls.push({ fn, authCount, addlResources, tx })

      if (authCount === 0) {
        // Recording mode: no signature yet — smaller footprint and lower CPU.
        let auth: xdr.SorobanAuthorizationEntry[] = []
        if (authMode === 'wallet') {
          auth = [recordingAuthEntry(contractAddr, fn, invokeArgs.args())]
        } else if (authMode === 'sourceAccount') {
          auth = [
            new xdr.SorobanAuthorizationEntry({
              credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
              rootInvocation: new xdr.SorobanAuthorizedInvocation({
                function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(invokeArgs),
                subInvocations: [],
              }),
            }),
          ]
        }
        return {
          _parsed: true,
          id: 'sim-recording',
          result: { retval: xdr.ScVal.scvVoid(), auth },
          minResourceFee: String(RECORDING_RESOURCE_FEE),
          transactionData: recordingTransactionData(),
          events: [],
          latestLedger: 5000,
        }
      }

      // Enforce mode: signed auth entry is present.
      if (opts.enforceError) {
        return {
          _parsed: true,
          id: 'sim-enforce-error',
          error: opts.enforceError,
          events: [],
          latestLedger: 5000,
        }
      }

      return {
        _parsed: true,
        id: 'sim-enforce',
        result: { retval: xdr.ScVal.scvVoid(), auth: [] },
        minResourceFee: String(ENFORCE_RESOURCE_FEE),
        transactionData: enforceTransactionData(),
        events: [],
        latestLedger: 5000,
      }
    }
  )

  mockServer.sendTransaction.mockImplementation(async (tx: Transaction) => {
    state.sent.push(tx)
    return { status: 'PENDING', hash: 'b'.repeat(64) }
  })
  mockServer.getTransaction.mockResolvedValue({
    status: 'SUCCESS',
    returnValue: nativeToScVal(1, { type: 'u32' }),
  })

  return state
}

/** Assert the transaction carries enforce-mode footprint, resources, fee, and signed WebAuthn auth. */
function expectEnforceModeResources(
  tx: Transaction,
  expectedFn: string,
  expectedBaseFee = BigInt(BASE_FEE),
) {
  const op = tx.operations[0] as Operation.InvokeHostFunction
  expect(op.func.invokeContract().functionName().toString()).toBe(expectedFn)

  // Signed 5-element WebAuthn vector on the auth entry
  expect(op.auth).toHaveLength(1)
  const addrCred = op.auth![0].credentials().address()
  const vec = addrCred.signature().vec()!
  expect(vec).toHaveLength(5)
  expect(scValToNative(vec[4])).toBe(WALLET_NONCE)
  expect(addrCred.signatureExpirationLedger()).toBe(5100)

  // Soroban transaction data came from enforce-mode simulation, NOT recording-mode
  const sorobanData = tx.toEnvelope().v1().tx().ext().sorobanData()
  const resources = sorobanData.resources()
  expect(resources.instructions()).toBe(ENFORCE_INSTRUCTIONS)
  expect(resources.diskReadBytes()).toBe(ENFORCE_READ_BYTES)
  expect(resources.writeBytes()).toBe(ENFORCE_WRITE_BYTES)
  expect(sorobanData.resourceFee().toBigInt()).toBe(BigInt(ENFORCE_RESOURCE_FEE))

  const readOnlyXdrs = resources.footprint().readOnly().map((k) => k.toXDR('base64'))
  const readWriteXdrs = resources.footprint().readWrite().map((k) => k.toXDR('base64'))
  expect(readOnlyXdrs).toContain(ENFORCE_SIGNER_KEY.toXDR('base64'))
  expect(readWriteXdrs).toContain(ENFORCE_NONCE_KEY.toXDR('base64'))

  // Total transaction fee reflects enforce-mode resourceFee + classic fee (never recording fee or double-counted)
  expect(BigInt(tx.fee)).toBe(expectedBaseFee + BigInt(ENFORCE_RESOURCE_FEE))
}

beforeEach(() => {
  jest.clearAllMocks()
  mockAuthenticate.mockResolvedValue(assertion())
})

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('passkey-gated calls re-simulate in enforce mode after signing (#1567)', () => {
  describe('sendPayment()', () => {
    it('signs, rebuilds with exact sequence & memo, re-simulates in enforce mode, and submits with enforce resources', async () => {
      const store = memoryStore(PRIMARY_BINDING)
      const { sent, simulatedCalls } = wireServer()
      const signer = createKeypairSigner(FEE_PAYER_KP)

      const res = await makeWallet(store).sendPayment(
        signer,
        RECIPIENT_KP.publicKey(),
        10_0000000n,
        TOKEN,
        'rent-dec',
      )

      expect(res).toEqual({ transactionHash: 'b'.repeat(64), status: 'SUCCESS' })

      // Two simulations of `transfer`: recording (authCount 0), then enforce (authCount 1, signed).
      expect(simulatedCalls).toHaveLength(2)
      expect(simulatedCalls[0]).toMatchObject({ fn: 'transfer', authCount: 0 })
      expect(simulatedCalls[1]).toMatchObject({ fn: 'transfer', authCount: 1 })
      expect(simulatedCalls[1].tx.sequence).toBe(EXPECTED_TX_SEQUENCE)

      // The second simulation actually saw the signed 5-element credential.
      const enforceOp = simulatedCalls[1].tx.operations[0] as Operation.InvokeHostFunction
      expect(enforceOp.auth![0].credentials().address().signature().vec()).toHaveLength(5)

      // Submitted transaction carries enforce-mode footprint/fees, sequence, and memo.
      expect(sent).toHaveLength(1)
      expect(sent[0].sequence).toBe(EXPECTED_TX_SEQUENCE)
      expect(sent[0].memo.type).toBe('text')
      expect(sent[0].memo.value?.toString()).toBe('rent-dec')
      expectEnforceModeResources(sent[0], 'transfer')
    })

    it('stops before fee-payer signing or submission when enforce-mode simulation fails', async () => {
      const store = memoryStore(PRIMARY_BINDING)
      const { sent, simulatedCalls } = wireServer({
        enforceError: 'HostError: Error(Contract, #2) // InvalidSignature',
      })
      const signSpy = jest.fn(createKeypairSigner(FEE_PAYER_KP).signTransaction)
      const signer = { publicKey: FEE_PAYER_KP.publicKey(), signTransaction: signSpy }

      await expect(
        makeWallet(store).sendPayment(signer, RECIPIENT_KP.publicKey(), 5_0000000n)
      ).rejects.toThrow(/Simulation failed: .*InvalidSignature/)

      expect(simulatedCalls).toHaveLength(2)
      expect(signSpy).not.toHaveBeenCalled()
      expect(sent).toHaveLength(0)
    })

    it('refuses to submit when recording simulation asks for no wallet authorisation', async () => {
      const store = memoryStore(PRIMARY_BINDING)
      const { sent } = wireServer({ recordingAuth: 'none' })

      await expect(
        makeWallet(store).sendPayment(createKeypairSigner(FEE_PAYER_KP), RECIPIENT_KP.publicKey(), 100n)
      ).rejects.toThrow(/did not ask for authorisation/)

      expect(sent).toHaveLength(0)
    })
  })

  describe('setGuardian()', () => {
    it('re-simulates the signed set_guardian transaction and submits with enforce-mode resources', async () => {
      const store = memoryStore(PRIMARY_BINDING)
      const { sent, simulatedCalls } = wireServer()

      await makeWallet(store).setGuardian(createKeypairSigner(FEE_PAYER_KP), GUARDIAN_KP.publicKey())

      expect(simulatedCalls).toHaveLength(2)
      expect(simulatedCalls[0]).toMatchObject({ fn: 'set_guardian', authCount: 0 })
      expect(simulatedCalls[1]).toMatchObject({ fn: 'set_guardian', authCount: 1 })
      expect(sent).toHaveLength(1)
      expect(sent[0].sequence).toBe(EXPECTED_TX_SEQUENCE)
      expectEnforceModeResources(sent[0], 'set_guardian')
    })

    it('stops before submission when enforce-mode simulation fails', async () => {
      const store = memoryStore(PRIMARY_BINDING)
      const { sent } = wireServer({ enforceError: 'HostError: NonceMismatch' })

      await expect(
        makeWallet(store).setGuardian(createKeypairSigner(FEE_PAYER_KP), GUARDIAN_KP.publicKey())
      ).rejects.toThrow(/Simulation failed: .*NonceMismatch/)

      expect(sent).toHaveLength(0)
    })
  })

  describe('rotateSigner()', () => {
    it('authorises with the current passkey, re-simulates in enforce mode, submits with enforce resources, and persists the new key', async () => {
      const store = memoryStore(PRIMARY_BINDING)
      const { sent, simulatedCalls } = wireServer()
      mockCreate.mockResolvedValueOnce({
        credentialId: 'bmV3LWNyZWQ',
        publicKeyBytes: NEW_KEY,
        attestationObject: new Uint8Array(),
        clientDataJSON: new Uint8Array(),
      })

      const wallet = makeWallet(store)
      const result = await wallet.rotateSigner(createKeypairSigner(FEE_PAYER_KP), 'new-device')

      expect(result.walletAddress).toBe(WALLET)
      expect(Buffer.from(result.oldPublicKeyBytes)).toEqual(Buffer.from(PRIMARY_KEY))
      expect(Buffer.from(result.newPublicKeyBytes)).toEqual(Buffer.from(NEW_KEY))

      // Old passkey signed the rotation before the new credential was written.
      expect(mockAuthenticate).toHaveBeenCalledWith(
        expect.objectContaining({ credentialId: PRIMARY_BINDING.invisible_wallet_key_id })
      )

      expect(simulatedCalls).toHaveLength(2)
      expect(simulatedCalls[0]).toMatchObject({ fn: 'rotate_signer', authCount: 0 })
      expect(simulatedCalls[1]).toMatchObject({ fn: 'rotate_signer', authCount: 1 })
      expect(sent).toHaveLength(1)
      expect(sent[0].sequence).toBe(EXPECTED_TX_SEQUENCE)
      expectEnforceModeResources(sent[0], 'rotate_signer')

      // Storage updated only after confirmed on-chain rotation; address untouched.
      expect(store.data.get('invisible_wallet_address')).toBe(WALLET)
      expect(store.data.get('invisible_wallet_public_key')).toBe(hex(NEW_KEY))
      expect(store.data.get('invisible_wallet_key_id')).toBe('bmV3LWNyZWQ')
    })

    it('stops before submission and keeps the old stored credential when enforce-mode simulation fails', async () => {
      const store = memoryStore(PRIMARY_BINDING)
      const { sent } = wireServer({ enforceError: 'HostError: SignerNotFound' })
      mockCreate.mockResolvedValueOnce({
        credentialId: 'bmV3LWNyZWQ',
        publicKeyBytes: NEW_KEY,
        attestationObject: new Uint8Array(),
        clientDataJSON: new Uint8Array(),
      })

      await expect(
        makeWallet(store).rotateSigner(createKeypairSigner(FEE_PAYER_KP), 'new-device')
      ).rejects.toThrow(/Simulation failed: .*SignerNotFound/)

      expect(sent).toHaveLength(0)
      expect(store.data.get('invisible_wallet_public_key')).toBe(PRIMARY_BINDING.invisible_wallet_public_key)
      expect(store.data.get('invisible_wallet_key_id')).toBe(PRIMARY_BINDING.invisible_wallet_key_id)
    })
  })

  describe('approve()', () => {
    it('re-simulates the signed approve transaction and submits with enforce-mode resources', async () => {
      const store = memoryStore(PRIMARY_BINDING)
      const { sent, simulatedCalls } = wireServer()

      await makeWallet(store).approve(
        createKeypairSigner(FEE_PAYER_KP),
        SPENDER,
        TOKEN,
        500_0000000n,
        9_999_999,
      )

      expect(simulatedCalls).toHaveLength(2)
      expect(simulatedCalls[0]).toMatchObject({ fn: 'approve', authCount: 0 })
      expect(simulatedCalls[1]).toMatchObject({ fn: 'approve', authCount: 1 })
      expect(sent).toHaveLength(1)
      expect(sent[0].sequence).toBe(EXPECTED_TX_SEQUENCE)
      expectEnforceModeResources(sent[0], 'approve')
    })

    it('stops before submission when enforce-mode simulation fails', async () => {
      const store = memoryStore(PRIMARY_BINDING)
      const { sent } = wireServer({ enforceError: 'HostError: InvalidAction' })

      await expect(
        makeWallet(store).approve(createKeypairSigner(FEE_PAYER_KP), SPENDER, TOKEN, 100n)
      ).rejects.toThrow(/Simulation failed: .*InvalidAction/)

      expect(sent).toHaveLength(0)
    })
  })

  describe('addSigner() and removeSigner()', () => {
    it('addSigner submits with enforce-mode resources through the shared helper', async () => {
      const store = memoryStore(PRIMARY_BINDING)
      const { sent, simulatedCalls } = wireServer()

      const res = await makeWallet(store).addSigner(createKeypairSigner(FEE_PAYER_KP), NEW_KEY)

      expect(res.signerIndex).toBe(1)
      expect(simulatedCalls).toHaveLength(2)
      expect(simulatedCalls[0]).toMatchObject({ fn: 'add_signer', authCount: 0 })
      expect(simulatedCalls[1]).toMatchObject({ fn: 'add_signer', authCount: 1 })
      expect(sent).toHaveLength(1)
      expectEnforceModeResources(sent[0], 'add_signer')
    })

    it('removeSigner submits with enforce-mode resources through the shared helper', async () => {
      const store = memoryStore(PRIMARY_BINDING)
      const { sent, simulatedCalls } = wireServer()

      await makeWallet(store).removeSigner(createKeypairSigner(FEE_PAYER_KP), 1)

      expect(simulatedCalls).toHaveLength(2)
      expect(simulatedCalls[0]).toMatchObject({ fn: 'remove_signer', authCount: 0 })
      expect(simulatedCalls[1]).toMatchObject({ fn: 'remove_signer', authCount: 1 })
      expect(sent).toHaveLength(1)
      expectEnforceModeResources(sent[0], 'remove_signer')
    })
  })

  describe('getSep43Wallet().signTransaction()', () => {
    function buildTransferTx(memo?: string): Transaction {
      const sac = new Contract(Asset.native().contractId(Networks.TESTNET))
      const builder = new TransactionBuilder(
        new Account(FEE_PAYER_KP.publicKey(), ACCOUNT_SEQUENCE),
        { fee: BASE_FEE, networkPassphrase: Networks.TESTNET },
      ).addOperation(
        sac.call(
          'transfer',
          nativeToScVal(WALLET, { type: 'address' }),
          nativeToScVal(RECIPIENT_KP.publicKey(), { type: 'address' }),
          nativeToScVal(25_0000000n, { type: 'i128' }),
        )
      )
      if (memo) builder.addMemo(Memo.text(memo))
      return builder.setTimeout(30).build()
    }

    it('re-simulates the signed transaction in enforce mode and returns properly resourced XDR', async () => {
      const store = memoryStore(PRIMARY_BINDING)
      const { simulatedCalls } = wireServer()
      const inputTx = buildTransferTx('dapp-order-42')

      const res = await makeWallet(store).getSep43Wallet().signTransaction(inputTx.toXDR(), {
        networkPassphrase: Networks.TESTNET,
      })

      expect(res.error).toBeUndefined()
      expect(res.signedTxXdr).toBeDefined()

      expect(simulatedCalls).toHaveLength(2)
      expect(simulatedCalls[0]).toMatchObject({
        fn: 'transfer',
        authCount: 0,
        addlResources: { cpuInstructions: 5_000_000 },
      })
      expect(simulatedCalls[1]).toMatchObject({
        fn: 'transfer',
        authCount: 1,
        addlResources: { cpuInstructions: 5_000_000 },
      })

      const outTx = TransactionBuilder.fromXDR(res.signedTxXdr!, Networks.TESTNET) as Transaction
      expect(outTx.sequence).toBe(inputTx.sequence)
      expect(outTx.memo.value?.toString()).toBe('dapp-order-42')
      expect(outTx.timeBounds).toEqual(inputTx.timeBounds)
      expectEnforceModeResources(outTx, 'transfer')
    })

    it('does not double-count prior resource fees when given an already-assembled recording-mode XDR', async () => {
      const store = memoryStore(PRIMARY_BINDING)
      wireServer()
      const rawTx = buildTransferTx()
      const preAssembled = TransactionBuilder.cloneFrom(rawTx, {
        fee: BASE_FEE,
        sorobanData: recordingTransactionData().build(),
        networkPassphrase: Networks.TESTNET,
      }).build()
      expect(BigInt(preAssembled.fee)).toBe(BigInt(BASE_FEE) + BigInt(RECORDING_RESOURCE_FEE))

      const res = await makeWallet(store).getSep43Wallet().signTransaction(preAssembled.toXDR(), {
        networkPassphrase: Networks.TESTNET,
      })

      expect(res.error).toBeUndefined()
      const outTx = TransactionBuilder.fromXDR(res.signedTxXdr!, Networks.TESTNET) as Transaction
      expectEnforceModeResources(outTx, 'transfer', BigInt(BASE_FEE))
    })

    it('re-simulates the inner transaction when passed a FeeBumpTransaction', async () => {
      const store = memoryStore(PRIMARY_BINDING)
      const { simulatedCalls } = wireServer()
      const innerTx = buildTransferTx()
      const feeBump = TransactionBuilder.buildFeeBumpTransaction(
        SPONSOR_KP.publicKey(),
        '1000',
        innerTx,
        Networks.TESTNET,
      )

      const res = await makeWallet(store).getSep43Wallet().signTransaction(feeBump.toXDR(), {
        networkPassphrase: Networks.TESTNET,
      })

      expect(res.error).toBeUndefined()
      expect(simulatedCalls).toHaveLength(2)
      expect(simulatedCalls[0]).toMatchObject({ fn: 'transfer', authCount: 0 })
      expect(simulatedCalls[1]).toMatchObject({ fn: 'transfer', authCount: 1 })

      const outTx = TransactionBuilder.fromXDR(res.signedTxXdr!, Networks.TESTNET) as Transaction
      expectEnforceModeResources(outTx, 'transfer')
    })

    it('returns an external SEP-43 error when the enforce-mode simulation fails', async () => {
      const store = memoryStore(PRIMARY_BINDING)
      wireServer({ enforceError: 'HostError: Error(Auth, InvalidAction)' })

      const res = await makeWallet(store).getSep43Wallet().signTransaction(buildTransferTx().toXDR(), {
        networkPassphrase: Networks.TESTNET,
      })

      expect(res.signedTxXdr).toBeUndefined()
      expect(res.error).toEqual(
        expect.objectContaining({
          code: SEP43_ERROR_EXTERNAL,
          message: expect.stringMatching(/Simulation failed: .*InvalidAction/),
        })
      )
    })

    it('assembles directly without prompting or re-simulating when no wallet address auth entry is required', async () => {
      const store = memoryStore(PRIMARY_BINDING)
      const { simulatedCalls } = wireServer({ recordingAuth: 'sourceAccount' })

      const res = await makeWallet(store).getSep43Wallet().signTransaction(buildTransferTx().toXDR(), {
        networkPassphrase: Networks.TESTNET,
      })

      expect(res.error).toBeUndefined()
      expect(res.signedTxXdr).toBeDefined()
      expect(mockAuthenticate).not.toHaveBeenCalled()
      expect(simulatedCalls).toHaveLength(1)
    })
  })
})
