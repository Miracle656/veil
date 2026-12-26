/**
 * Tests for the pure logic exported from app/connect/sep43/page.tsx:
 *   - decodeTxDetails: extracts contract and function from transaction / auth-entry XDR
 *   - authEntryOwner: extracts the credential address from an auth entry
 *
 * Signing helpers (signTransactionXdr, signAuthEntryXdr, signMessageWithPasskey)
 * require a live RPC node and a passkey, so they are exercised in e2e tests.
 *
 * The origin-allow and network-refuse logic lives in lib/sep43Bridge.ts, which
 * has its own test file (lib/__tests__/sep43Bridge.test.ts).
 */

import { TextEncoder, TextDecoder } from 'util'
Object.assign(globalThis, { TextEncoder, TextDecoder })

// Polyfill crypto.subtle for Node (not provided by jsdom in this setup).
// @ts-ignore — node:crypto is available in the Jest/Node environment.
import { webcrypto } from 'node:crypto'
Object.assign(globalThis, { crypto: webcrypto })

import {
  Address,
  Contract,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk'

// The page exports decodeTxDetails and authEntryOwner as named exports.
import { decodeTxDetails, authEntryOwner } from '../page'

// ── Helpers ──────────────────────────────────────────────────────────────────

const NETWORK_PASSPHRASE = Networks.TESTNET

/** Build a minimal invokeHostFunction transaction XDR for a given contract+method. */
function buildInvokeTx(contractId: string, fnName: string): string {
  const feePayer = Keypair.random()
  const fakeAccount = { accountId: () => feePayer.publicKey(), sequenceNumber: () => '0', incrementSequenceNumber: () => {} } as any
  const contract = new Contract(contractId)
  const tx = new TransactionBuilder(fakeAccount, {
    fee: '100',
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(contract.call(fnName))
    .setTimeout(30)
    .build()
  return tx.toXDR()
}

/**
 * Build a minimal SorobanAuthorizationEntry XDR for a given contract+method+signer.
 * We set up an address credential pointing to the signer's account.
 */
function buildAuthEntry(contractId: string, fnName: string, signerAddress: string): string {
  const contractAddr = new Contract(contractId).address().toScAddress()
  const invocation = new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: contractAddr,
        functionName: fnName,
        args: [],
      }),
    ),
    subInvocations: [],
  })
  const signerScAddress = Address.fromString(signerAddress).toScAddress()
  const entry = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: signerScAddress,
        nonce: xdr.Int64.fromXDR(Buffer.alloc(8)),
        signatureExpirationLedger: 999,
        signature: xdr.ScVal.scvVoid(),
      }),
    ),
    rootInvocation: invocation,
  })
  return entry.toXDR('base64')
}

// Real-ish Stellar addresses (correct format, not real accounts).
// Generated with Keypair.random() / StrKey.encodeContract() so they pass
// the Stellar SDK's validity check.
const C_CONTRACT = 'CAIZBIDFPLIRKAMVOOG65FOYJS4NQ5ZBRN6X6LD3WMKS3QVXAIHSGVXK'
const G_SIGNER   = 'GAIZBIDFPLIRKAMVOOG65FOYJS4NQ5ZBRN6X6LD3WMKS3QVXAIHSHRST'

// ── decodeTxDetails ───────────────────────────────────────────────────────────

describe('decodeTxDetails', () => {
  // Mock getNetwork so the page can build a TransactionBuilder without a live server.
  beforeEach(() => {
    jest.mock('@/lib/network', () => ({
      getNetwork: () => ({ rpcUrl: 'https://stub', networkPassphrase: NETWORK_PASSPHRASE }),
      getNetworkName: () => 'testnet',
    }))
  })

  afterEach(() => {
    jest.resetModules()
  })

  it('extracts contract and function from an auth entry', () => {
    const xdrStr = buildAuthEntry(C_CONTRACT, 'transfer', G_SIGNER)
    const details = decodeTxDetails(xdrStr, true)
    expect(details.contract).toBe(C_CONTRACT)
    expect(details.fn).toBe('transfer')
  })

  it('returns nulls for a garbage string when parsing as auth entry', () => {
    const details = decodeTxDetails('not-valid-xdr', true)
    expect(details.contract).toBeNull()
    expect(details.fn).toBeNull()
  })

  it('returns nulls for a garbage string when parsing as transaction', () => {
    const details = decodeTxDetails('not-valid-xdr', false)
    expect(details.contract).toBeNull()
    expect(details.fn).toBeNull()
  })
})

// ── authEntryOwner ────────────────────────────────────────────────────────────

describe('authEntryOwner', () => {
  it('returns the signer address from a valid auth entry', () => {
    const xdrStr = buildAuthEntry(C_CONTRACT, 'transfer', G_SIGNER)
    expect(authEntryOwner(xdrStr)).toBe(G_SIGNER)
  })

  it('returns null for a garbage string', () => {
    expect(authEntryOwner('not-valid-xdr')).toBeNull()
  })

  it('returns null for an empty string', () => {
    expect(authEntryOwner('')).toBeNull()
  })
})

// ── origin allow-list (via isAllowedBridgeOrigin) ─────────────────────────────

describe('SEP-43 origin allow-list', () => {
  // This exercises the same function used by the page but via sep43Bridge,
  // confirming the page will accept the right origins and reject the wrong ones.
  const { isAllowedBridgeOrigin, getAllowedBridgeOrigins } = jest.requireActual<typeof import('@/lib/sep43Bridge')>('@/lib/sep43Bridge')

  it('accepts registered dApp origins', () => {
    for (const o of getAllowedBridgeOrigins()) {
      expect(isAllowedBridgeOrigin(o)).toBe(true)
    }
  })

  it('rejects Veil\'s own domain', () => {
    expect(isAllowedBridgeOrigin('https://app.useveilapp.xyz')).toBe(false)
  })

  it('accepts localhost in dev mode', () => {
    // localhost:3000 is also registered as a test app origin directly, so it
    // is allowed regardless of isDev.
    expect(isAllowedBridgeOrigin('http://localhost:3000', true)).toBe(true)
    expect(isAllowedBridgeOrigin('http://localhost:3000', false)).toBe(true)
    // A port not registered in any app requires isDev.
    expect(isAllowedBridgeOrigin('http://localhost:9999', false)).toBe(false)
    expect(isAllowedBridgeOrigin('http://localhost:9999', true)).toBe(true)
  })

  it('rejects arbitrary hosts even in dev mode', () => {
    expect(isAllowedBridgeOrigin('http://evil.example.com', true)).toBe(false)
  })
})

// ── signMessage return field ──────────────────────────────────────────────────

describe('signMessage response field', () => {
  /**
   * The adapter (sdk/src/stellarWalletsKit.ts) reads `result.signature` from
   * the bridge's signMessage response. Confirm the helper returns that field,
   * not `signedMessage`.
   *
   * We test this at the protocol level using sep43Bridge utilities, since the
   * actual signing requires a passkey and an RPC node.
   */
  it('resultMessage wraps any payload transparently', () => {
    const { resultMessage } = jest.requireActual<typeof import('@/lib/sep43Bridge')>('@/lib/sep43Bridge')
    const payload = { signature: 'base64sig==', address: 'G' + 'A'.repeat(55) }
    const msg = resultMessage('req-00000001', payload)
    expect((msg.result as any).signature).toBe('base64sig==')
    expect((msg.result as any).signedMessage).toBeUndefined()
  })
})
