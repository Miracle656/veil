/**
 * @jest-environment node
 */

/**
 * Veil's x402 facilitator (lib/x402Facilitator.ts): what it accepts, the token
 * event rule from x402 PR #3399, and verify and settle against a fake network.
 * Settling a real payment is shown on testnet through /agent-limits
 * (docs/X402_FACILITATOR.md).
 */
import { Account, Address, Asset, FeeBumpTransaction, Keypair, Networks, SorobanDataBuilder, StrKey, nativeToScVal, xdr, type rpc } from '@stellar/stellar-sdk'

import { V2_TESTNET } from '../v2/config'
import { MAX_FEE_STROOPS } from '../v2/feePayer'
import { buildSignedTransfer, type ContractPayer, type PaymentRequirements } from '../x402'
import {
  EXPIRY_TOLERANCE_LEDGERS,
  REASONS,
  checkTransferEvents,
  readPaymentRequest,
  settlePayment,
  supportedKinds,
  verifyPayment,
} from '../x402Facilitator'

const XLM = Asset.native().contractId(Networks.TESTNET)
// A token this facilitator does not settle, made up for this file.
const OTHER_ASSET = StrKey.encodeContract(Buffer.alloc(32, 11))
const LATEST = 5_000_000
const PRICE_UNITS = 10_000_000n

// Made for this file only. They hold nothing anywhere.
const facilitator = Keypair.random()
const shop = Keypair.random().publicKey()
const wallet = StrKey.encodeContract(Buffer.alloc(32, 7))
const otherWallet = StrKey.encodeContract(Buffer.alloc(32, 9))

const price = (over: Partial<PaymentRequirements> = {}): PaymentRequirements => ({
  scheme: 'exact',
  network: 'stellar:testnet',
  amount: PRICE_UNITS.toString(),
  asset: XLM,
  payTo: shop,
  maxTimeoutSeconds: 60,
  extra: { areFeesSponsored: true },
  ...over,
})

/** A wallet that signs. What its signature holds is the wallet's business, checked on chain. */
const signedBy = (address: string, signature = xdr.ScVal.scvVec([xdr.ScVal.scvBytes(Buffer.alloc(64, 1))])): ContractPayer => ({
  address,
  authorize: async (entry, expirationLedger) => {
    const signed = xdr.SorobanAuthorizationEntry.fromXDR(entry.toXDR())
    signed.credentials().address().signatureExpirationLedger(expirationLedger)
    signed.credentials().address().signature(signature)
    return signed
  },
})

async function payment(opts: { offer?: PaymentRequirements; payer?: ContractPayer | Keypair } = {}): Promise<string> {
  const { transaction } = await buildSignedTransfer({
    offer: opts.offer ?? price(),
    payer: opts.payer ?? signedBy(wallet),
    networkPassphrase: Networks.TESTNET,
    latestLedger: LATEST,
    nonce: 42n,
  })
  return transaction.toEnvelope().toXDR('base64')
}

const request = (transaction: string, requirement: PaymentRequirements = price()) => ({
  x402Version: 2,
  paymentPayload: { x402Version: 2, accepted: requirement, payload: { transaction } },
  paymentRequirements: requirement,
})

const ctx = { latestLedger: LATEST, facilitator: facilitator.publicKey(), tokens: [XLM] }
const read = (body: unknown, over: Partial<typeof ctx> = {}) => readPaymentRequest(body, { ...ctx, ...over })
const reason = (body: unknown, over: Partial<typeof ctx> = {}) => {
  const r = read(body, over)
  return r.ok ? 'ok' : r.reason
}

/** A signed payment, changed afterwards. */
function altered(transaction: string, change: (op: xdr.Operation, tx: xdr.Transaction) => void): string {
  const envelope = xdr.TransactionEnvelope.fromXDR(transaction, 'base64')
  const tx = envelope.v1().tx()
  change(tx.operations()[0], tx)
  return envelope.toXDR('base64')
}
const hostOf = (op: xdr.Operation) => op.body().invokeHostFunctionOp()
const permissionOf = (op: xdr.Operation) => hostOf(op).auth()[0]

describe('reading a payment', () => {
  it('accepts one transfer of exactly the price from a wallet, permitted by the wallet alone', async () => {
    const r = read(request(await payment()))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.payment.payer).toBe(wallet)
    expect(r.payment.amount).toBe(PRICE_UNITS)
    expect(r.payment.auth).toHaveLength(1)
    expect(r.payment.expirationLedger).toBe(LATEST + 10)
  })

  it('refuses what is not an x402 version 2 "exact" payment on Stellar testnet', async () => {
    const tx = await payment()
    expect(reason({})).toBe(REASONS.malformed)
    expect(reason(null)).toBe(REASONS.malformed)
    expect(reason({ ...request(tx), x402Version: 1 })).toBe(REASONS.malformed)
    expect(reason(request(tx, price({ scheme: 'upto' })))).toBe(REASONS.unsupportedScheme)
    expect(reason(request(tx, price({ network: 'stellar:pubnet' })))).toBe(REASONS.invalidNetwork)
  })

  it('refuses a price it does not settle', async () => {
    const tx = await payment()
    expect(reason(request(tx, price({ asset: OTHER_ASSET })))).toBe(REASONS.wrongAsset)
    expect(reason(request(tx, price({ payTo: 'not an address' })))).toBe(REASONS.malformed)
    for (const amount of ['0', '1.5', '-1', '']) expect(reason(request(tx, price({ amount })))).toBe(REASONS.malformed)
    for (const maxTimeoutSeconds of [0, 301, 1.5]) {
      expect(reason(request(tx, price({ maxTimeoutSeconds })))).toBe(REASONS.malformed)
    }
  })

  it('refuses a payment of another amount, to another address or in another token than the price', async () => {
    expect(reason(request(await payment({ offer: price({ amount: '10000001' }) })))).toBe(REASONS.wrongAmount)
    expect(reason(request(await payment({ offer: price({ payTo: Keypair.random().publicKey() }) })))).toBe(REASONS.wrongRecipient)
    expect(reason(request(await payment({ offer: price({ asset: OTHER_ASSET }) })))).toBe(REASONS.wrongAsset)
  })

  // Breaks: Veil's fee payer would pay for payments from any account, or for one it signs itself.
  it('settles only payments from contract accounts, and never from itself', async () => {
    expect(reason(request(await payment({ payer: Keypair.random() })))).toBe(REASONS.payerNotSupported)
    expect(reason(request(await payment({ payer: facilitator })))).toBe(REASONS.facilitatorIsPayer)
  })

  it("refuses a permission that is missing, extra, someone else's, unsigned or for another call", async () => {
    const tx = await payment()
    expect(reason(request(altered(tx, (op) => hostOf(op).auth([]))))).toBe(REASONS.noAuth)
    expect(reason(request(altered(tx, (op) => hostOf(op).auth([permissionOf(op), permissionOf(op)]))))).toBe(REASONS.pending)
    expect(
      reason(request(altered(tx, (op) => permissionOf(op).credentials(xdr.SorobanCredentials.sorobanCredentialsSourceAccount())))),
    ).toBe(REASONS.credentialType)
    expect(
      reason(request(altered(tx, (op) => permissionOf(op).credentials().address().address(new Address(otherWallet).toScAddress())))),
    ).toBe(REASONS.missingSignature)
    expect(
      reason(request(altered(tx, (op) => permissionOf(op).credentials().address().address(new Address(facilitator.publicKey()).toScAddress())))),
    ).toBe(REASONS.facilitatorInAuth)
    expect(reason(request(await payment({ payer: signedBy(wallet, xdr.ScVal.scvVoid()) })))).toBe(REASONS.missingSignature)
    // The permission covers 2 XLM; the call moves 1.
    const widened = altered(tx, (op) => {
      const permitted = permissionOf(op).rootInvocation().function().contractFn()
      const [from, to] = permitted.args()
      permitted.args([from, to, nativeToScVal(2n * PRICE_UNITS, { type: 'i128' })])
    })
    expect(reason(request(widened))).toBe(REASONS.wrongOperation)
  })

  it('refuses nested calls, an operation source, another function and more than one operation', async () => {
    const tx = await payment()
    const nested = altered(tx, (op) => {
      const root = permissionOf(op).rootInvocation()
      root.subInvocations([new xdr.SorobanAuthorizedInvocation({ function: root.function(), subInvocations: [] })])
    })
    expect(reason(request(nested))).toBe(REASONS.subInvocations)
    expect(reason(request(altered(tx, (op) => op.sourceAccount(xdr.MuxedAccount.keyTypeEd25519(Keypair.random().rawPublicKey())))))).toBe(REASONS.unsafeSource)
    expect(reason(request(altered(tx, (op) => hostOf(op).hostFunction().invokeContract().functionName('approve'))))).toBe(REASONS.wrongFunction)
    expect(reason(request(altered(tx, (op, whole) => whole.operations([op, op]))))).toBe(REASONS.wrongOperation)
  })

  it('refuses a permission that outlives the price, or has expired', async () => {
    const tx = await payment() // valid to LATEST + 10
    const expiry = LATEST + 10
    // It may run ceil(60 s / 5 s) ledgers past the facilitator's latest, and EXPIRY_TOLERANCE_LEDGERS more.
    const earliest = expiry - 12 - EXPIRY_TOLERANCE_LEDGERS
    expect(reason(request(tx), { latestLedger: earliest })).toBe('ok')
    expect(reason(request(tx), { latestLedger: earliest - 1 })).toBe(REASONS.expirationTooFar)
    expect(reason(request(tx), { latestLedger: expiry - 1 })).toBe('ok')
    expect(reason(request(tx), { latestLedger: expiry })).toBe(REASONS.expired)
  })

  it('refuses a transaction it cannot read, or one too large to be a payment', () => {
    expect(reason(request('not a transaction'))).toBe(REASONS.malformed)
    expect(reason(request('A'.repeat(40_000)))).toBe(REASONS.malformed)
  })
})

const sym = (s: string) => xdr.ScVal.scvSymbol(s)
const at = (address: string) => new Address(address).toScVal()
const units = (n: bigint) => nativeToScVal(n, { type: 'i128' })

function event(contract: string | null, topics: xdr.ScVal[], data: xdr.ScVal, opts: { ok?: boolean; diagnostic?: boolean } = {}) {
  return new xdr.DiagnosticEvent({
    inSuccessfulContractCall: opts.ok ?? true,
    event: new xdr.ContractEvent({
      ext: new xdr.ExtensionPoint(0),
      contractId: contract ? (StrKey.decodeContract(contract) as unknown as xdr.Hash) : null,
      type: opts.diagnostic ? xdr.ContractEventType.diagnostic() : xdr.ContractEventType.contract(),
      body: new xdr.ContractEventBody(0, new xdr.ContractEventV0({ topics, data })),
    }),
  })
}
// The XLM contract's transfer event: from, to and the asset, then the amount (CAP-67).
const transfer = (from = wallet, to = shop, amount = PRICE_UNITS, token = XLM) =>
  event(token, [sym('transfer'), at(from), at(to), xdr.ScVal.scvString('native')], units(amount))
// The spending limit policy's event, which the reference facilitator refuses (x402 issue #3352).
const limitEvent = event(V2_TESTNET.spendingLimitPolicy, [sym('spending_limit_enforced'), at(wallet)], units(PRICE_UNITS))
const expected = { asset: XLM, from: wallet, to: shop, amount: PRICE_UNITS }

describe('the token events a payment may cause (x402 PR #3399)', () => {
  // Breaks: a payment under an allowance could never settle, the reason Veil runs its own facilitator.
  it("passes one transfer of the price, and ignores the spending limit's own event", () => {
    expect(checkTransferEvents([limitEvent, transfer()], expected)).toBeNull()
  })

  it('reads the amount of a transfer to a muxed account too', () => {
    const muxed = xdr.ScVal.scvMap([
      new xdr.ScMapEntry({ key: sym('amount'), val: units(PRICE_UNITS) }),
      new xdr.ScMapEntry({ key: sym('to_muxed_id'), val: nativeToScVal(5n, { type: 'u64' }) }),
    ])
    expect(checkTransferEvents([event(XLM, [sym('transfer'), at(wallet), at(shop)], muxed)], expected)).toBeNull()
  })

  it('refuses no transfer, two, and one from, to or of the wrong amount', () => {
    expect(checkTransferEvents([limitEvent], expected)?.reason).toBe(REASONS.noTransferEvents)
    expect(checkTransferEvents([transfer(), transfer()], expected)?.reason).toBe(REASONS.multipleTransfers)
    expect(checkTransferEvents([transfer(otherWallet)], expected)?.reason).toBe(REASONS.eventWrongFrom)
    expect(checkTransferEvents([transfer(wallet, Keypair.random().publicKey())], expected)?.reason).toBe(REASONS.eventWrongTo)
    expect(checkTransferEvents([transfer(wallet, shop, PRICE_UNITS - 1n)], expected)?.reason).toBe(REASONS.eventWrongAmount)
    expect(checkTransferEvents([event(XLM, [sym('transfer'), at(wallet)], units(PRICE_UNITS))], expected)?.reason).toBe(
      REASONS.eventNotTransfer,
    )
  })

  it('refuses a payment that also mints, burns or claws back the token', () => {
    for (const what of ['mint', 'burn', 'clawback']) {
      expect(checkTransferEvents([transfer(), event(XLM, [sym(what), at(wallet)], units(1n))], expected)?.reason).toBe(
        REASONS.eventNotTransfer,
      )
    }
  })

  it("reads only the payment token's events, from calls that succeeded", () => {
    const notThePayment = [
      transfer(wallet, shop, PRICE_UNITS, OTHER_ASSET),
      event(XLM, [sym('transfer'), at(wallet), at(shop)], units(PRICE_UNITS), { ok: false }),
      event(XLM, [sym('transfer'), at(wallet), at(shop)], units(PRICE_UNITS), { diagnostic: true }),
      event(XLM, [sym('approve'), at(wallet), at(shop)], units(PRICE_UNITS)),
    ]
    expect(checkTransferEvents(notThePayment, expected)?.reason).toBe(REASONS.noTransferEvents)
    expect(checkTransferEvents([...notThePayment, transfer()], expected)).toBeNull()
  })
})

// ── Verify and settle, against a fake network ───────────────────────────────

function walletInstance(wasmHex: string) {
  return xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: new xdr.ExtensionPoint(0),
      contract: new Address(wallet).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent(),
      val: xdr.ScVal.scvContractInstance(
        new xdr.ScContractInstance({
          executable: xdr.ContractExecutable.contractExecutableWasm(Buffer.from(wasmHex, 'hex')),
          storage: null,
        }),
      ),
    }),
  )
}

const errorEvent = (code: number) =>
  event(null, [sym('error'), xdr.ScVal.scvError(xdr.ScError.sceContract(code))], xdr.ScVal.scvVoid(), { ok: false, diagnostic: true })

function network(opts: { wasm?: string; events?: xdr.DiagnosticEvent[]; refused?: number; resourceFee?: number } = {}) {
  const fake = {
    getLatestLedger: jest.fn(async () => ({ id: 'latest', sequence: LATEST, protocolVersion: 23 })),
    getLedgerEntries: jest.fn(async () => ({ latestLedger: LATEST, entries: [{ val: walletInstance(opts.wasm ?? V2_TESTNET.accountWasmHash) }] })),
    getAccount: jest.fn(async (id: string) => new Account(id, '100')),
    getAccountEntry: jest.fn(async () => ({ balance: () => 100_000_000_000n })),
    simulateTransaction: jest.fn(async () =>
      opts.refused !== undefined
        ? { _parsed: true, id: '1', latestLedger: LATEST, events: [errorEvent(opts.refused)], error: 'HostError: Error(Auth, InvalidAction)' }
        : {
            _parsed: true,
            id: '1',
            latestLedger: LATEST,
            events: opts.events ?? [limitEvent, transfer()],
            // As a real simulation: the fee is the inclusion fee plus this resource fee.
            transactionData: new SorobanDataBuilder().setResourceFee(opts.resourceFee ?? 180_000),
            minResourceFee: String(opts.resourceFee ?? 180_000),
            result: { auth: [], retval: xdr.ScVal.scvVoid() },
            cost: { cpuInsns: '0', memBytes: '0' },
          },
    ),
    sendTransaction: jest.fn(async () => ({ status: 'PENDING', hash: 'ab'.repeat(32) })),
    pollTransaction: jest.fn(async () => ({ status: 'SUCCESS', resultXdr: { feeCharged: () => ({ toString: (): string => '185000' }) } })),
  }
  return { fake, ctx: { key: facilitator, server: fake as unknown as rpc.Server, caller: 'here' } }
}

describe('verifyPayment', () => {
  it('accepts a payment the wallet signed, simulated in enforce mode', async () => {
    const { fake, ctx: c } = network()
    expect(await verifyPayment(request(await payment()), c)).toEqual({ isValid: true, payer: wallet })
    expect(fake.simulateTransaction).toHaveBeenCalledWith(expect.anything(), undefined, 'enforce')
    expect(fake.sendTransaction).not.toHaveBeenCalled()
  })

  it('refuses a contract that is not a Veil v2 wallet, before simulating', async () => {
    const { fake, ctx: c } = network({ wasm: 'ff'.repeat(32) })
    expect(await verifyPayment(request(await payment()), c)).toMatchObject({ isValid: false, invalidReason: REASONS.payerNotSupported })
    expect(fake.simulateTransaction).not.toHaveBeenCalled()
  })

  // Breaks: the screen could not say why the wallet refused (not on the list, over the limit).
  it("passes on the wallet's reason when the simulation fails", async () => {
    const { ctx: c } = network({ refused: 4203 })
    const answer = await verifyPayment(request(await payment()), c)
    expect(answer).toMatchObject({ isValid: false, invalidReason: REASONS.simulationFailed, payer: wallet })
    expect(answer.invalidMessage).toContain('Error(Contract, #4203)')
  })

  it("refuses when the token's events are not the payment, and a fee above what Veil pays", async () => {
    const { ctx: wrongEvents } = network({ events: [limitEvent] })
    expect(await verifyPayment(request(await payment()), wrongEvents)).toMatchObject({ invalidReason: REASONS.noTransferEvents })
    const { ctx: dear } = network({ resourceFee: MAX_FEE_STROOPS })
    expect(await verifyPayment(request(await payment()), dear)).toMatchObject({ invalidReason: REASONS.feeTooHigh })
  })
})

describe('settlePayment', () => {
  it("sends the wallet's call unchanged, from Veil's fee payer, and returns the hash and the fee", async () => {
    const { fake, ctx: c } = network()
    const tx = await payment()
    const { response, feeStroops } = await settlePayment(request(tx), c)
    expect(response).toEqual({ success: true, payer: wallet, transaction: 'ab'.repeat(32), network: 'stellar:testnet' })
    expect(feeStroops).toBe(185_000)
    expect(fake.sendTransaction).toHaveBeenCalledTimes(1)
    const sent = (fake.sendTransaction.mock.calls[0] as unknown as [import('@stellar/stellar-sdk').Transaction])[0]
    expect(sent.source).toBe(facilitator.publicKey())
    expect(sent.signatures).toHaveLength(1)
    const op = sent.toEnvelope().v1().tx().operations()[0]
    const original = xdr.TransactionEnvelope.fromXDR(tx, 'base64').v1().tx().operations()[0]
    expect(hostOf(op).hostFunction().toXDR('base64')).toBe(hostOf(original).hostFunction().toXDR('base64'))
    expect(hostOf(op).auth().map((a) => a.toXDR('base64'))).toEqual(hostOf(original).auth().map((a) => a.toXDR('base64')))
  })

  // Breaks: at ten times the rent of 22 December 2026 an agent's first purchase is refused or cannot be written.
  it('settles a payment whose fee does not fit in one transaction, in a fee bump of its own', async () => {
    const { fake, ctx: c } = network({ resourceFee: 9_800_000_000 })
    expect((await settlePayment(request(await payment()), c)).response.success).toBe(true)
    const [sent] = fake.sendTransaction.mock.calls[0] as unknown as [FeeBumpTransaction]
    expect(sent).toBeInstanceOf(FeeBumpTransaction)
    expect(sent.feeSource).toBe(facilitator.publicKey())
    expect(sent.innerTransaction.source).toBe(facilitator.publicKey())
  })

  // Breaks: one caller spends the whole day's budget, and nobody else is paid for.
  it("stops at one caller's share of the day's budget, and still pays for others", async () => {
    const { fake, ctx: c } = network({ resourceFee: 17_200_000_000 })
    // What was offered is what was charged, so nothing is given back.
    fake.pollTransaction.mockResolvedValue({ status: 'SUCCESS', resultXdr: { feeCharged: () => ({ toString: () => '19020000200' }) } })
    const tx = request(await payment())
    const from = async (caller: string) => (await settlePayment(tx, { ...c, caller })).response
    // 25,000 XLM: thirteen at 1,902.
    for (let i = 0; i < 13; i++) expect((await from('greedy')).success).toBe(true)
    expect(await from('greedy')).toMatchObject({ success: false, errorReason: 'facilitator_budget_spent' })
    expect((await from('somebody else')).success).toBe(true)
  })

  // Breaks: /pay-per-use, paid from ordinary accounts, fails; or anybody's payment is paid for.
  it("settles an ordinary account's payment for Veil's own demo, and for no other seller", async () => {
    const payer = Keypair.random()
    const paid = network({ events: [event(XLM, [sym('transfer'), at(payer.publicKey()), at(shop)], units(PRICE_UNITS))] })
    const tx = request(await payment({ payer }))
    expect((await settlePayment(tx, paid.ctx)).response).toMatchObject({ success: false, errorReason: REASONS.payerNotSupported })
    expect((await settlePayment(tx, { ...paid.ctx, anyAccount: true })).response).toMatchObject({ success: true, payer: payer.publicKey() })
    // Not from itself, and not from a contract that is no Veil wallet.
    const own = request(await payment({ payer: facilitator }))
    expect((await settlePayment(own, { ...paid.ctx, anyAccount: true })).response.errorReason).toBe(REASONS.facilitatorIsPayer)
    const stranger = network({ wasm: 'ff'.repeat(32) })
    expect((await settlePayment(request(await payment()), { ...stranger.ctx, anyAccount: true })).response.errorReason).toBe(REASONS.payerNotSupported)
  })

  it('sends nothing for a payment that does not verify', async () => {
    const { fake, ctx: c } = network({ refused: 3221 })
    const { response } = await settlePayment(request(await payment()), c)
    expect(response).toMatchObject({ success: false, errorReason: REASONS.simulationFailed, transaction: '', network: 'stellar:testnet' })
    expect(response.errorMessage).toContain('Error(Contract, #3221)')
    expect(fake.sendTransaction).not.toHaveBeenCalled()
  })
})

it('says what it settles and which account pays the fees', () => {
  expect(supportedKinds(facilitator)).toEqual({
    kinds: [{ x402Version: 2, scheme: 'exact', network: 'stellar:testnet', extra: { areFeesSponsored: true } }],
    extensions: [],
    signers: { 'stellar:*': [facilitator.publicKey()] },
  })
})
