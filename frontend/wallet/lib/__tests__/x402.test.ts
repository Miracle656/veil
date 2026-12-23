/**
 * @jest-environment node
 */
import { Address, Keypair, Networks, StrKey, hash, xdr } from '@stellar/stellar-sdk'

import {
  HEADER_PAYMENT_REQUIRED,
  HEADER_PAYMENT_RESPONSE,
  HEADER_PAYMENT_SIGNATURE,
  X402Refused,
  assertMatchesOffer,
  buildSignedTransfer,
  chooseOffer,
  decodeX402Header,
  describeSignedTransfer,
  encodeX402Header,
  fetchWithPayment,
  offerProblem,
  parseAmountUnits,
  parsePaymentRequired,
  parseSettlement,
  payableUrl,
  paymentPayload,
  signatureExpirationLedger,
  type ContractPayer,
  type PaymentRequired,
  type PaymentRequirements,
  type X402Policy,
} from '../x402'

// Testnet USDC's contract id, as the x402 Stellar docs give it.
const USDC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA'
// Another real-format contract id (mainnet USDC), standing in for "some other token".
const OTHER_TOKEN = 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75'
const PASSPHRASE = Networks.TESTNET

// Keys made for this test file only. They hold nothing anywhere.
const payer = Keypair.random()
const seller = Keypair.random()

const policy: X402Policy = { network: 'stellar:testnet', asset: USDC, maxAmountUnits: 100_000n } // 0.01 USDC

function offer(over: Partial<PaymentRequirements> = {}): PaymentRequirements {
  return {
    scheme: 'exact',
    network: 'stellar:testnet',
    amount: '10000', // 0.001 USDC
    asset: USDC,
    payTo: seller.publicKey(),
    maxTimeoutSeconds: 60,
    extra: { areFeesSponsored: true },
    ...over,
  }
}

function required(accepts: unknown[] = [offer()], over: Record<string, unknown> = {}): string {
  return encodeX402Header({ x402Version: 2, resource: { url: 'https://api.example/weather' }, accepts, ...over })
}

describe('reading the price', () => {
  it('round-trips a header', () => {
    expect(decodeX402Header(encodeX402Header({ a: 1, n: '₦' }), 'price')).toEqual({ a: 1, n: '₦' })
  })

  it('reads a well-formed price', () => {
    const parsed = parsePaymentRequired(required())
    expect(parsed.accepts).toEqual([offer()])
    expect(parsed.resource).toEqual({ url: 'https://api.example/weather' })
  })

  it.each([
    ['nothing', null, 'missing_header'],
    ['not base64 JSON', '!!!', 'bad_header'],
    ['an array', encodeX402Header([1]), 'bad_header'],
    ['version 1', encodeX402Header({ x402Version: 1, accepts: [] }), 'unsupported_version'],
    ['no accepts list', encodeX402Header({ x402Version: 2 }), 'no_offers'],
    ['a huge header', 'A'.repeat(20_000), 'header_too_large'],
  ])('refuses %s', (_label, value, code) => {
    expect(() => parsePaymentRequired(value as string | null)).toThrow(X402Refused)
    try {
      parsePaymentRequired(value as string | null)
    } catch (e) {
      expect((e as X402Refused).code).toBe(code)
    }
  })

  it('drops entries that are not prices instead of trusting them', () => {
    const parsed = parsePaymentRequired(required([null, 'x', { scheme: 'exact' }, { ...offer(), amount: 10000 }, offer()]))
    expect(parsed.accepts).toEqual([offer()])
  })
})

describe('deciding whether to pay', () => {
  it('accepts an offer inside the policy', () => {
    expect(offerProblem(offer(), policy)).toBeNull()
  })

  it.each([
    ['another scheme', { scheme: 'upto' }, 'scheme'],
    ['mainnet when the wallet is on testnet', { network: 'stellar:pubnet' }, 'network'],
    ['another chain', { network: 'eip155:8453' }, 'network'],
    ['another token', { asset: OTHER_TOKEN }, 'asset'],
    ['a token named by code', { asset: 'USDC' }, 'asset'],
    ['a contract as the recipient', { payTo: USDC }, 'pay_to'],
    ['a malformed recipient', { payTo: 'GABC' }, 'pay_to'],
    ['more than the limit', { amount: '100001' }, 'over_limit'],
    ['a zero price', { amount: '0' }, 'amount'],
    ['a negative price', { amount: '-5' }, 'amount'],
    ['a decimal price', { amount: '0.5' }, 'amount'],
    ['a price in scientific notation', { amount: '1e3' }, 'amount'],
    ['a price with a leading zero', { amount: '010' }, 'amount'],
    ['a signature valid for an hour', { maxTimeoutSeconds: 3600 }, 'timeout'],
    ['a zero timeout', { maxTimeoutSeconds: 0 }, 'timeout'],
  ])('refuses %s', (_label, over, code) => {
    expect(offerProblem(offer(over as Partial<PaymentRequirements>), policy)?.code).toBe(code)
  })

  it('pays exactly the limit, and not one unit more', () => {
    expect(offerProblem(offer({ amount: '100000' }), policy)).toBeNull()
    expect(offerProblem(offer({ amount: '100001' }), policy)?.code).toBe('over_limit')
  })

  it('parses amounts as whole numbers only', () => {
    expect(parseAmountUnits('10000')).toBe(10000n)
    for (const bad of ['', ' 1', '1 ', '+1', '1.0', '0x10', '१']) expect(parseAmountUnits(bad)).toBeNull()
  })

  it('chooses the cheapest allowed offer', () => {
    const parsed = parsePaymentRequired(required([offer({ amount: '50000' }), offer({ asset: OTHER_TOKEN, amount: '1' }), offer({ amount: '20000' })]))
    expect(chooseOffer(parsed, policy).amount).toBe('20000')
  })

  it('says it is over the limit when that is why nothing can be paid', () => {
    const parsed = parsePaymentRequired(required([offer({ network: 'eip155:8453' }), offer({ amount: '999999999' })]))
    expect(() => chooseOffer(parsed, policy)).toThrow(/more than your limit/)
  })

  it('refuses when nothing is offered', () => {
    expect(() => chooseOffer({ x402Version: 2, accepts: [] }, policy)).toThrow(/no way to pay/)
  })
})

describe('the signature lifetime', () => {
  it('stays inside the scheme ceiling and holds two ledgers back for a facilitator that is behind', () => {
    // ceil(60 / 5) = 12 ledgers allowed; 10 used.
    expect(signatureExpirationLedger(1000, 60)).toBe(1010)
  })

  it('never exceeds the ceiling, even for a short timeout', () => {
    for (const timeout of [1, 5, 10, 15, 20, 30, 60, 120, 300]) {
      const ceiling = 1000 + Math.ceil(timeout / 5)
      const got = signatureExpirationLedger(1000, timeout)
      expect(got).toBeLessThanOrEqual(ceiling)
      expect(got).toBeGreaterThan(1000)
    }
  })
})

describe('what is signed', () => {
  const build = (o = offer(), nonce = 12345n) =>
    buildSignedTransfer({ offer: o, payer, networkPassphrase: PASSPHRASE, latestLedger: 5_000_000, nonce })

  it('permits exactly the transfer that was priced, and nothing else', async () => {
    const { transaction, expirationLedger } = await build()
    const d = describeSignedTransfer(transaction.toEnvelope().toXDR('base64'), PASSPHRASE)
    expect(d).toMatchObject({
      contract: USDC,
      functionName: 'transfer',
      from: payer.publicKey(),
      to: seller.publicKey(),
      amount: 10000n,
      argCount: 3,
      signer: payer.publicKey(),
      subInvocations: 0,
      envelopeSignatures: 0,
      permits: { contract: USDC, functionName: 'transfer', from: payer.publicKey(), to: seller.publicKey(), amount: 10000n },
    })
    expect(d.expirationLedger).toBe(expirationLedger)
    expect(expirationLedger).toBe(5_000_010)
  })

  it('carries a signature the network would accept: the payer key over the standard preimage', async () => {
    const { transaction } = await build(offer(), 777n)
    const entry = transaction.toEnvelope().v1().tx().operations()[0].body().invokeHostFunctionOp().auth()[0]
    const creds = entry.credentials().address()
    const preimage = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
      new xdr.HashIdPreimageSorobanAuthorization({
        networkId: hash(Buffer.from(PASSPHRASE)),
        nonce: creds.nonce(),
        signatureExpirationLedger: creds.signatureExpirationLedger(),
        invocation: entry.rootInvocation(),
      }),
    )
    const sigMap = creds.signature().vec()![0].map()!
    const field = (name: string) => sigMap.find((e) => e.key().sym().toString() === name)!.val().bytes()
    expect(Address.fromScAddress(creds.address()).toString()).toBe(payer.publicKey())
    expect(Buffer.from(field('public_key')).equals(payer.rawPublicKey())).toBe(true)
    expect(payer.verify(hash(preimage.toXDR()), Buffer.from(field('signature')))).toBe(true)
    expect(creds.nonce().toString()).toBe('777')
  })

  it('a signature made for testnet does not verify for mainnet', async () => {
    const { transaction } = await build()
    const entry = transaction.toEnvelope().v1().tx().operations()[0].body().invokeHostFunctionOp().auth()[0]
    const creds = entry.credentials().address()
    const mainnetPreimage = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
      new xdr.HashIdPreimageSorobanAuthorization({
        networkId: hash(Buffer.from(Networks.PUBLIC)),
        nonce: creds.nonce(),
        signatureExpirationLedger: creds.signatureExpirationLedger(),
        invocation: entry.rootInvocation(),
      }),
    )
    const sig = creds.signature().vec()![0].map()!.find((e) => e.key().sym().toString() === 'signature')!.val().bytes()
    expect(payer.verify(hash(mainnetPreimage.toXDR()), Buffer.from(sig))).toBe(false)
  })

  it('the self-check passes for the accepted offer and fails for any other', async () => {
    const o = offer()
    const { transaction } = await build(o)
    const xdrText = transaction.toEnvelope().toXDR('base64')
    expect(() => assertMatchesOffer(xdrText, o, payer.publicKey(), PASSPHRASE)).not.toThrow()
    for (const other of [
      offer({ amount: '10001' }),
      offer({ payTo: Keypair.random().publicKey() }),
      offer({ asset: OTHER_TOKEN }),
    ]) {
      expect(() => assertMatchesOffer(xdrText, other, payer.publicKey(), PASSPHRASE)).toThrow(/does not match the price/)
    }
    expect(() => assertMatchesOffer(xdrText, o, Keypair.random().publicKey(), PASSPHRASE)).toThrow(X402Refused)
  })

  it('sends the accepted offer back unchanged, with the transaction', async () => {
    const o = offer()
    const req: PaymentRequired = { x402Version: 2, resource: { url: 'https://api.example/weather' }, accepts: [o] }
    const { transaction } = await build(o)
    const payload = paymentPayload(req, o, transaction)
    expect(payload).toEqual({
      x402Version: 2,
      resource: { url: 'https://api.example/weather' },
      accepted: o,
      payload: { transaction: transaction.toEnvelope().toXDR('base64') },
    })
  })
})

describe('where Veil will pay', () => {
  it('pays https, and http only on a local development host', () => {
    expect(payableUrl('https://api.example/x').hostname).toBe('api.example')
    expect(payableUrl('http://localhost:3001/x').port).toBe('3001')
    for (const bad of ['http://api.example/x', 'ftp://api.example', 'javascript:alert(1)', 'not a url', 'https://user:pw@api.example/x']) {
      expect(() => payableUrl(bad)).toThrow(X402Refused)
    }
  })
})

describe('the receipt', () => {
  it('reads a settlement', () => {
    const header = encodeX402Header({ success: true, transaction: 'ab'.repeat(32), network: 'stellar:testnet', payer: payer.publicKey() })
    expect(parseSettlement(header)).toEqual({ success: true, transaction: 'ab'.repeat(32), network: 'stellar:testnet', payer: payer.publicKey() })
  })

  it('returns null, without throwing, for a missing or unreadable receipt', () => {
    expect(parseSettlement(null)).toBeNull()
    expect(parseSettlement('!!!')).toBeNull()
    expect(parseSettlement(encodeX402Header({ transaction: 'x' }))).toBeNull()
  })
})

describe('fetchWithPayment', () => {
  const server = {
    simulateTransaction: jest.fn(async () => ({ error: 'unused' })),
  } as unknown as import('@stellar/stellar-sdk').rpc.Server

  const reply = (status: number, headers: Record<string, string> = {}, body = '') =>
    ({ status, headers: new Headers(headers), text: async () => body }) as unknown as Response

  const base = {
    policy,
    payer,
    networkPassphrase: PASSPHRASE,
    server,
    latestLedger: async () => 5_000_000,
  }

  it('does not pay when the server does not ask', async () => {
    const fetchImpl = jest.fn(async () => reply(200, {}, 'free')) as unknown as typeof fetch
    const beforePaying = jest.fn()
    const result = await fetchWithPayment({ ...base, url: 'https://api.example/free', beforePaying, fetchImpl })
    expect(result.paid).toBeNull()
    expect(result.response?.status).toBe(200)
    expect(beforePaying).not.toHaveBeenCalled()
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  // Breaks: a payment that was handed over reads as an address that could not be reached.
  it('says what may have been paid when no answer comes to the payment', async () => {
    const fetchImpl = jest.fn()
      .mockResolvedValueOnce(reply(402, { [HEADER_PAYMENT_REQUIRED]: required() }))
      .mockRejectedValue(new TypeError('Failed to fetch'))
    const takes = { simulateTransaction: async () => ({}) } as unknown as typeof server
    const result = await fetchWithPayment({ ...base, server: takes, url: 'https://api.example/paid', fetchImpl: fetchImpl as unknown as typeof fetch })
    expect(result).toMatchObject({ response: null, paid: { offer: { amount: '10000' }, settlement: null } })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('sends no cookies and refuses to follow a redirect', async () => {
    const fetchImpl = jest.fn(async () => reply(200)) as unknown as typeof fetch
    await fetchWithPayment({ ...base, url: 'https://api.example/free', fetchImpl })
    const init = (fetchImpl as unknown as jest.Mock).mock.calls[0][1]
    expect(init.credentials).toBe('omit')
    expect(init.redirect).toBe('error')
  })

  it('refuses a price over the limit before moving any money or signing anything', async () => {
    const fetchImpl = jest.fn(async () =>
      reply(402, { [HEADER_PAYMENT_REQUIRED]: required([offer({ amount: '5000000' })]) }),
    ) as unknown as typeof fetch
    const beforePaying = jest.fn()
    await expect(fetchWithPayment({ ...base, url: 'https://api.example/paid', beforePaying, fetchImpl })).rejects.toThrow(/more than your limit/)
    expect(beforePaying).not.toHaveBeenCalled()
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(server.simulateTransaction).not.toHaveBeenCalled()
  })

  it('stops, having sent nothing more, when moving the money is refused', async () => {
    const fetchImpl = jest.fn(async () => reply(402, { [HEADER_PAYMENT_REQUIRED]: required() })) as unknown as typeof fetch
    const beforePaying = jest.fn(async () => {
      throw new Error('That is more than the allowance has left.')
    })
    await expect(fetchWithPayment({ ...base, url: 'https://api.example/paid', beforePaying, fetchImpl })).rejects.toThrow(/allowance has left/)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('stops when the network says the payment would fail, and never sends the signature', async () => {
    const fetchImpl = jest.fn(async () => reply(402, { [HEADER_PAYMENT_REQUIRED]: required() })) as unknown as typeof fetch
    await expect(fetchWithPayment({ ...base, url: 'https://api.example/paid', fetchImpl })).rejects.toThrow(/would not go through/)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('refuses an address that is not https before making any request', async () => {
    const fetchImpl = jest.fn() as unknown as typeof fetch
    await expect(fetchWithPayment({ ...base, url: 'http://api.example/paid', fetchImpl })).rejects.toThrow(/https/)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('names the headers the x402 v2 transport uses', () => {
    expect([HEADER_PAYMENT_REQUIRED, HEADER_PAYMENT_SIGNATURE, HEADER_PAYMENT_RESPONSE]).toEqual([
      'PAYMENT-REQUIRED',
      'PAYMENT-SIGNATURE',
      'PAYMENT-RESPONSE',
    ])
  })
})

describe('paying from a contract account', () => {
  // A Veil v2 wallet, made up for this file.
  const wallet = StrKey.encodeContract(Buffer.alloc(32, 5))
  const signer = (change?: (signed: xdr.SorobanAuthorizationEntry) => void) => {
    const authorize = jest.fn(async (entry: xdr.SorobanAuthorizationEntry, expirationLedger: number) => {
      const signed = xdr.SorobanAuthorizationEntry.fromXDR(entry.toXDR())
      signed.credentials().address().signatureExpirationLedger(expirationLedger)
      signed.credentials().address().signature(xdr.ScVal.scvVec([xdr.ScVal.scvBytes(Buffer.alloc(64, 2))]))
      change?.(signed)
      return signed
    })
    return { address: wallet, authorize } satisfies ContractPayer
  }
  const build = (payer: ContractPayer) =>
    buildSignedTransfer({ offer: offer(), payer, networkPassphrase: PASSPHRASE, latestLedger: 5_000_000, nonce: 9n })

  it("asks the wallet to sign the one transfer, valid until the price's expiry, and nothing else", async () => {
    const payerC = signer()
    const { transaction, expirationLedger } = await build(payerC)
    expect(payerC.authorize).toHaveBeenCalledTimes(1)
    const [entry, asked] = payerC.authorize.mock.calls[0]
    expect(asked).toBe(expirationLedger)
    expect(Address.fromScAddress(entry.credentials().address().address()).toString()).toBe(wallet)
    expect(entry.rootInvocation().subInvocations()).toHaveLength(0)
    expect(describeSignedTransfer(transaction.toEnvelope().toXDR('base64'), PASSPHRASE)).toMatchObject({
      from: wallet,
      signer: wallet,
      to: seller.publicKey(),
      amount: 10000n,
      subInvocations: 0,
      expirationLedger,
    })
  })

  // Breaks: a signer could stretch the permission past the price's timeout.
  it('refuses a signature for another expiry, and a contract payer that is not a contract', async () => {
    await expect(build(signer((signed) => signed.credentials().address().signatureExpirationLedger(9_999_999)))).rejects.toThrow(/different expiry/)
    await expect(build({ address: payer.publicKey(), authorize: jest.fn() })).rejects.toThrow(X402Refused)
  })

  it("says the wallet refused, keeps the network's reason, and sends nothing", async () => {
    const refusal = new xdr.DiagnosticEvent({
      inSuccessfulContractCall: false,
      event: new xdr.ContractEvent({
        ext: new xdr.ExtensionPoint(0),
        contractId: null,
        type: xdr.ContractEventType.diagnostic(),
        body: new xdr.ContractEventBody(
          0,
          new xdr.ContractEventV0({
            topics: [xdr.ScVal.scvSymbol('error'), xdr.ScVal.scvError(xdr.ScError.sceContract(4203))],
            data: xdr.ScVal.scvVoid(),
          }),
        ),
      }),
    })
    const server = {
      simulateTransaction: jest.fn(async () => ({ _parsed: true, id: '1', latestLedger: 1, events: [refusal], error: 'HostError: Error(Auth, InvalidAction)' })),
    } as unknown as import('@stellar/stellar-sdk').rpc.Server
    const fetchImpl = jest.fn(
      async () => ({ status: 402, headers: new Headers({ [HEADER_PAYMENT_REQUIRED]: required() }), text: async () => '' }) as unknown as Response,
    )
    const error = await fetchWithPayment({
      url: 'https://api.example/paid',
      policy,
      payer: signer(),
      networkPassphrase: PASSPHRASE,
      server,
      latestLedger: async () => 5_000_000,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(X402Refused)
    expect((error as X402Refused).message).toBe('The wallet refused this payment.')
    expect((error as X402Refused).detail).toBe('HostError: Error(Auth, InvalidAction) (Error(Contract, #4203))')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })
})
