/**
 * @jest-environment node
 */

import { Address, Keypair, Networks, StrKey, nativeToScVal, xdr } from '@stellar/stellar-sdk'

import { MAX_AUTH_ENTRIES, NOT_COVERED, createWindowLimiter, planRelay, testnetTokens } from '../relayPolicy'

const contractId = (seed: number) => StrKey.encodeContract(Buffer.alloc(32, seed))
const FACTORY = contractId(1)
const WALLET = contractId(2)
const OTHER_WALLET = contractId(3)
const STRANGER = contractId(4)
const LIST = contractId(5)
const XLM = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const RELAYER = Keypair.random().publicKey()
const scope = { factory: FACTORY, tokens: testnetTokens(Networks.TESTNET), recipientList: LIST }

const addr = (a: string) => new Address(a).toScVal()

function invoke(contract: string, fn: string, args: xdr.ScVal[] = []) {
  return new xdr.InvokeContractArgs({ contractAddress: new Address(contract).toScAddress(), functionName: fn, args })
}

const call = (contract: string, fn: string, args: xdr.ScVal[] = []) =>
  xdr.HostFunction.hostFunctionTypeInvokeContract(invoke(contract, fn, args))

const rootOf = (contract: string, fn: string, args: xdr.ScVal[] = []) =>
  new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(invoke(contract, fn, args)),
    subInvocations: [],
  })

/** A signed authorization by `signer` (the signature itself is not checked here). */
const signedBy = (signer: string, root = rootOf(XLM, 'transfer')) =>
  new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: new Address(signer).toScAddress(),
        nonce: xdr.Int64.fromString('7'),
        signatureExpirationLedger: 1000,
        signature: xdr.ScVal.scvVoid(),
      }),
    ),
    rootInvocation: root,
  })

/** An authorization that borrows the transaction's source: the fee payer. */
const bySource = (root = rootOf(XLM, 'transfer')) =>
  new xdr.SorobanAuthorizationEntry({ credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(), rootInvocation: root })

const transfer = (from: string, to = RELAYER) => call(XLM, 'transfer', [addr(from), addr(to), nativeToScVal(10_000_000n, { type: 'i128' })])

/** `add_recipient` or `remove_recipient(recipient, context_rule_id, smart_account)` on the list policy. */
const listArgs = (account: string) => [addr(RELAYER), nativeToScVal(1, { type: 'u32' }), addr(account)]
const listChange = (fn: string, account = WALLET) => call(LIST, fn, listArgs(account))
const listSignedBy = (signer: string, fn: string, account = WALLET) => signedBy(signer, rootOf(LIST, fn, listArgs(account)))

describe('what Veil pays the fee for', () => {
  it('creating a wallet with the v2 factory, which no one signs yet', () => {
    expect(planRelay(call(FACTORY, 'deploy'), [], scope)).toEqual({
      ok: true,
      kind: 'create-wallet',
      contract: FACTORY,
      fn: 'deploy',
      wallets: [],
    })
  })

  it('a payment of XLM, USDC or EURC signed by the wallet it comes from', () => {
    const plan = planRelay(transfer(WALLET), [signedBy(WALLET)], scope)
    expect(plan).toEqual({ ok: true, kind: 'send', contract: XLM, fn: 'transfer', wallets: [WALLET] })
  })

  it("a call to the wallet itself, signed by it, such as changing who may sign", () => {
    const plan = planRelay(call(WALLET, 'add_context_rule'), [signedBy(WALLET, rootOf(WALLET, 'add_context_rule'))], scope)
    expect(plan).toMatchObject({ ok: true, kind: 'wallet-call', wallets: [WALLET] })
  })

  it("adding or removing a recipient on the wallet's own allowance list, signed by it", () => {
    for (const fn of ['add_recipient', 'remove_recipient']) {
      expect(planRelay(listChange(fn), [listSignedBy(WALLET, fn)], scope)).toEqual({
        ok: true,
        kind: 'wallet-call',
        contract: LIST,
        fn,
        wallets: [WALLET],
      })
    }
  })

  it('names every signer, once, as a wallet the route must check on the ledger', () => {
    const plan = planRelay(transfer(WALLET), [signedBy(WALLET), signedBy(OTHER_WALLET), signedBy(WALLET)], scope)
    expect(plan).toMatchObject({ ok: true, wallets: [WALLET, OTHER_WALLET] })
  })

  it('knows the testnet XLM, USDC and EURC contracts', () => {
    expect(testnetTokens(Networks.TESTNET)).toEqual([
      XLM,
      'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
      'CCUUDM434BMZMYWYDITHFXHDMIVTGGD6T2I5UKNX5BSLXLW7HVR4MCGZ',
    ])
  })
})

describe('what Veil refuses to pay for', () => {
  // Breaks: the fee payer would authorise the call, so it could be spent.
  it('any authorization that borrows the transaction source, even when creating a wallet', () => {
    for (const func of [call(FACTORY, 'deploy'), transfer(WALLET)]) {
      const plan = planRelay(func, [signedBy(WALLET), bySource()], scope)
      expect(plan.ok).toBe(false)
      if (!plan.ok) expect(plan.reason).toMatch(/signs nothing else/)
    }
  })

  // Breaks: anyone could move the fee payer's own XLM with a call that names it as the sender.
  it("a payment from the fee payer's account", () => {
    const plan = planRelay(transfer(RELAYER), [], scope)
    expect(plan).toEqual({ ok: false, reason: expect.stringMatching(/signed by the wallet it comes from/) })
  })

  it('a payment from one wallet signed by another', () => {
    expect(planRelay(transfer(WALLET), [signedBy(OTHER_WALLET)], scope).ok).toBe(false)
  })

  it('a token call other than a payment', () => {
    const approve = call(XLM, 'approve', [addr(WALLET), addr(STRANGER)])
    expect(planRelay(approve, [signedBy(WALLET)], scope)).toEqual({ ok: false, reason: NOT_COVERED })
  })

  // Breaks: anybody makes a wallet and has Veil pay for any call to any contract, as one on 22 December 2026 did.
  it.each(['execute', 'upgrade', 'get_context_rule'])("the wallet's own %s, which is not one of its settings", (fn) => {
    expect(planRelay(call(WALLET, fn), [signedBy(WALLET, rootOf(WALLET, fn))], scope)).toEqual({ ok: false, reason: NOT_COVERED })
  })

  // Breaks: the fee payer becomes a free relay for any contract a wallet signs for.
  it("a call to someone else's contract, even when a wallet signs it", () => {
    const plan = planRelay(call(STRANGER, 'spin'), [signedBy(WALLET, rootOf(STRANGER, 'spin'))], scope)
    expect(plan).toEqual({ ok: false, reason: NOT_COVERED })
  })

  it('a call with no signature that is not a new wallet', () => {
    expect(planRelay(call(WALLET, 'add_context_rule'), [], scope)).toEqual({ ok: false, reason: NOT_COVERED })
  })

  // Breaks: anyone could have Veil pay to change, or try to change, another wallet's list.
  it("a change to one wallet's recipient list signed by another, or by no one", () => {
    const signedByOther = planRelay(listChange('add_recipient'), [listSignedBy(OTHER_WALLET, 'add_recipient')], scope)
    expect(signedByOther).toEqual({ ok: false, reason: expect.stringMatching(/signed by that wallet/) })
    expect(planRelay(listChange('remove_recipient'), [], scope).ok).toBe(false)
  })

  it('any other call to the recipient list, even when a wallet signs it', () => {
    for (const fn of ['get_recipients', 'install', 'uninstall', 'enforce']) {
      expect(planRelay(listChange(fn), [listSignedBy(WALLET, fn)], scope)).toEqual({ ok: false, reason: NOT_COVERED })
    }
  })

  it('the recipient list on a server that does not name it', () => {
    const noList = { factory: FACTORY, tokens: scope.tokens }
    const plan = planRelay(listChange('add_recipient'), [listSignedBy(WALLET, 'add_recipient')], noList)
    expect(plan).toEqual({ ok: false, reason: NOT_COVERED })
  })

  it('a signature by an ordinary Stellar account rather than a wallet', () => {
    const plan = planRelay(transfer(RELAYER), [signedBy(RELAYER)], scope)
    expect(plan).toEqual({ ok: false, reason: expect.stringMatching(/Only Veil v2 wallets/) })
  })

  it('uploading or creating a contract', () => {
    const upload = xdr.HostFunction.hostFunctionTypeUploadContractWasm(Buffer.from([0, 97, 115, 109]))
    expect(planRelay(upload, [], scope)).toEqual({ ok: false, reason: expect.stringMatching(/not for uploading/) })
  })

  it(`more than ${MAX_AUTH_ENTRIES} signatures`, () => {
    const many = Array.from({ length: MAX_AUTH_ENTRIES + 1 }, () => signedBy(WALLET))
    expect(planRelay(transfer(WALLET), many, scope).ok).toBe(false)
  })
})

describe('createWindowLimiter', () => {
  it('allows up to the limit per key and window, then refuses without taking', () => {
    let clock = 0
    const limiter = createWindowLimiter(3, 1000, () => clock)
    expect([limiter.take('a'), limiter.take('a'), limiter.take('a'), limiter.take('a')]).toEqual([true, true, true, false])
    expect(limiter.take('b')).toBe(true)
    clock = 1000
    expect(limiter.take('a')).toBe(true)
  })

  it('counts a cost, and gives back what a call that did not go ahead reserved', () => {
    const limiter = createWindowLimiter(100, 1000, () => 0)
    expect(limiter.take('all', 80)).toBe(true)
    expect(limiter.take('all', 30)).toBe(false)
    limiter.give('all', 50)
    expect(limiter.take('all', 30)).toBe(true)
    expect(limiter.take('all', 41)).toBe(false)
  })
})
