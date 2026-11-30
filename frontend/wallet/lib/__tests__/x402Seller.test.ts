/**
 * @jest-environment node
 */
import { Keypair, Networks } from '@stellar/stellar-sdk'

import { buildSignedTransfer, encodeX402Header, paymentPayload, type PaymentRequirements } from '../x402'
import {
  DEFAULT_DEMO_PAY_TO,
  TESTNET_FACILITATOR,
  TESTNET_USDC_CONTRACT,
  demoPaymentRequired,
  demoRequirement,
  demoSellerConfig,
  readPayment,
  settleWithFacilitator,
} from '../x402Seller'

// Keys made for this test file only.
const payer = Keypair.random()
const config = demoSellerConfig({})!
const requirement = demoRequirement(config)

async function header(offer: PaymentRequirements = requirement, signer = payer): Promise<string> {
  const { transaction } = await buildSignedTransfer({
    offer,
    payer: signer,
    networkPassphrase: Networks.TESTNET,
    latestLedger: 5_000_000,
    nonce: 99n,
  })
  return encodeX402Header(paymentPayload({ x402Version: 2, accepts: [offer] }, offer, transaction))
}

describe('demoSellerConfig', () => {
  it('is on by default, on testnet, at 0.001 USDC, with the public testnet facilitator', () => {
    expect(config).toEqual({ payTo: DEFAULT_DEMO_PAY_TO, amount: '10000', facilitator: TESTNET_FACILITATOR })
    expect(requirement).toMatchObject({ scheme: 'exact', network: 'stellar:testnet', asset: TESTNET_USDC_CONTRACT, amount: '10000' })
  })

  it('can be switched off', () => {
    expect(demoSellerConfig({ X402_DEMO: 'off' })).toBeNull()
    expect(demoSellerConfig({ X402_DEMO: ' OFF ' })).toBeNull()
  })

  it('switches itself off rather than serve a wrong price or pay a bad address', () => {
    expect(demoSellerConfig({ X402_DEMO_PAY_TO: 'GABC' })).toBeNull()
    expect(demoSellerConfig({ X402_DEMO_PAY_TO: TESTNET_USDC_CONTRACT })).toBeNull()
    for (const bad of ['0', '-1', '1.5', 'abc', '1000001', '99999999999999']) {
      expect(demoSellerConfig({ X402_DEMO_PRICE_UNITS: bad })).toBeNull()
    }
  })

  it('takes another recipient and price when they are valid', () => {
    const payTo = Keypair.random().publicKey()
    expect(demoSellerConfig({ X402_DEMO_PAY_TO: payTo, X402_DEMO_PRICE_UNITS: '50000' })).toMatchObject({ payTo, amount: '50000' })
  })

  it('has no way to be pointed at mainnet or another facilitator from the environment', () => {
    const c = demoSellerConfig({ X402_FACILITATOR: 'https://evil.example', X402_NETWORK: 'stellar:pubnet' })!
    expect(c.facilitator).toBe(TESTNET_FACILITATOR)
    expect(demoRequirement(c).network).toBe('stellar:testnet')
  })

  it('states the price for the address that was asked', () => {
    const pr = demoPaymentRequired(config, 'https://app.example/api/x402/demo')
    expect(pr.x402Version).toBe(2)
    expect(pr.resource?.url).toBe('https://app.example/api/x402/demo')
    expect(pr.accepts).toEqual([requirement])
  })
})

describe('readPayment', () => {
  it('accepts a payment for exactly our price and names the payer', async () => {
    const got = readPayment(await header(), requirement)
    expect(got.payer).toBe(payer.publicKey())
    expect(typeof got.transaction).toBe('string')
  })

  it.each([
    ['a smaller amount', { amount: '1' }],
    ['a larger amount', { amount: '20000' }],
    ['another recipient', { payTo: Keypair.random().publicKey() }],
    ['another token', { asset: 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75' }],
  ])('refuses a payment for %s', async (_label, over) => {
    const other = { ...requirement, ...over }
    expect(() => readPayment('placeholder', requirement)).toThrow()
    await expect(header(other).then((h) => readPayment(h, requirement))).rejects.toThrow(/not for this price/)
  })

  it.each([
    ['nothing', null],
    ['not base64 JSON', '!!!'],
    ['version 1', encodeX402Header({ x402Version: 1, payload: { transaction: 'AAAA' } })],
    ['no transaction', encodeX402Header({ x402Version: 2, payload: {} })],
    ['a transaction that is not XDR', encodeX402Header({ x402Version: 2, payload: { transaction: 'not-xdr' } })],
    ['something enormous', 'A'.repeat(40_000)],
  ])('refuses %s', (_label, value) => {
    expect(() => readPayment(value as string | null, requirement)).toThrow()
  })
})

describe('settleWithFacilitator', () => {
  const tx = 'AAAA-transaction'
  const answer = (status: number, json: unknown) => ({ status, json: async () => json }) as unknown as Response

  function facilitator(verify: unknown, settle?: unknown) {
    return jest.fn(async (url: string) => {
      if (String(url).endsWith('/verify')) {
        if (verify instanceof Error) throw verify
        return answer(200, verify)
      }
      if (settle instanceof Error) throw settle
      return answer(200, settle)
    }) as unknown as typeof fetch
  }

  it('serves only after verify and settle both succeed, and returns the receipt', async () => {
    const f = facilitator({ isValid: true }, { success: true, transaction: 'ab'.repeat(32), network: 'stellar:testnet', payer: payer.publicKey() })
    const out = await settleWithFacilitator(config, tx, f)
    expect(out).toEqual({ ok: true, settlement: { success: true, transaction: 'ab'.repeat(32), network: 'stellar:testnet', payer: payer.publicKey() } })
    const calls = (f as unknown as jest.Mock).mock.calls.map((c) => String(c[0]))
    expect(calls).toEqual([`${TESTNET_FACILITATOR}/verify`, `${TESTNET_FACILITATOR}/settle`])
  })

  it('sends the facilitator OUR price, whatever the payer claimed to accept', async () => {
    const f = facilitator({ isValid: true }, { success: true, transaction: 'cd'.repeat(32) })
    await settleWithFacilitator(config, tx, f)
    for (const call of (f as unknown as jest.Mock).mock.calls) {
      const body = JSON.parse(call[1].body)
      expect(body.paymentRequirements).toEqual(requirement)
      expect(body.paymentPayload.accepted).toEqual(requirement)
      expect(body.paymentPayload.payload).toEqual({ transaction: tx })
    }
  })

  it('does not settle a payment the facilitator calls invalid', async () => {
    const f = facilitator({ isValid: false, invalidReason: 'insufficient_funds' })
    const out = await settleWithFacilitator(config, tx, f)
    expect(out).toMatchObject({ ok: false, status: 402 })
    expect((out as { reason: string }).reason).toMatch(/insufficient_funds/)
    expect(f).toHaveBeenCalledTimes(1)
  })

  it('serves nothing when settlement fails', async () => {
    const out = await settleWithFacilitator(config, tx, facilitator({ isValid: true }, { success: false, errorReason: 'expired' }))
    expect(out).toMatchObject({ ok: false, status: 402 })
  })

  it('serves nothing when "success" comes back without a transaction hash', async () => {
    const out = await settleWithFacilitator(config, tx, facilitator({ isValid: true }, { success: true }))
    expect(out).toMatchObject({ ok: false, status: 402 })
  })

  it('says nothing was charged when the facilitator cannot be reached to verify', async () => {
    const out = await settleWithFacilitator(config, tx, facilitator(new Error('offline')))
    expect(out).toMatchObject({ ok: false, status: 502 })
    expect((out as { reason: string }).reason).toMatch(/Nothing was charged/)
  })

  it('does not claim "nothing was charged" when it stops answering mid-settlement', async () => {
    const out = await settleWithFacilitator(config, tx, facilitator({ isValid: true }, new Error('timeout')))
    expect(out).toMatchObject({ ok: false, status: 502 })
    expect((out as { reason: string }).reason).not.toMatch(/Nothing was charged/)
    expect((out as { reason: string }).reason).toMatch(/Check your activity/)
  })
})
