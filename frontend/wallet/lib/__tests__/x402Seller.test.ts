/**
 * @jest-environment node
 */
import { Asset, Keypair, Networks } from '@stellar/stellar-sdk'

import { EURC_TESTNET_ISSUER } from '../assets'
import { buildSignedTransfer, encodeX402Header, paymentPayload, type PaymentRequirements } from '../x402'
import {
  DEFAULT_DEMO_PAY_TO,
  TESTNET_EURC_CONTRACT,
  TESTNET_FACILITATOR,
  TESTNET_USDC_CONTRACT,
  demoOffers,
  demoPaymentRequired,
  demoRequirement,
  demoSellerConfig,
  euroRateReader,
  euroUnits,
  formatUnits,
  readPayment,
  settleWithFacilitator,
} from '../x402Seller'

// Keys made for this test file only.
const payer = Keypair.random()
const config = demoSellerConfig({})!
const requirement = demoRequirement(config)
/** USDC only: what the demo takes when the price guard has no agreed rate. */
const usdcOnly = demoOffers(config, null)
/** 1 EURC = 1.07004096129339 USD, as the testnet guard read on 16 December 2026. */
const RATE = 107_004_096_129_339n
const withEuro = demoOffers(config, RATE)
const euro = withEuro[1].requirement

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
    expect(config).toEqual({ payTo: DEFAULT_DEMO_PAY_TO, amount: '10000', facilitator: TESTNET_FACILITATOR, euro: true })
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
    const pr = demoPaymentRequired(config, 'https://app.example/api/x402/demo', usdcOnly)
    expect(pr.x402Version).toBe(2)
    expect(pr.resource?.url).toBe('https://app.example/api/x402/demo')
    expect(pr.accepts).toEqual([requirement])
  })
})

describe('paying in euros', () => {
  it('knows testnet EURC by its contract id', () => {
    expect(TESTNET_EURC_CONTRACT).toBe(new Asset('EURC', EURC_TESTNET_ISSUER).contractId(Networks.TESTNET))
  })

  it('turns dollars into euros at the guard rate, rounding up to the next unit', () => {
    // 0.001 / 1.07004096129339 = 0.00093454… EURC
    expect(euroUnits(10_000n, RATE)).toBe(9_346n)
    expect(euroUnits(10_000n, 125_000_000_000_000n)).toBe(8_000n)
    expect(euroUnits(10_000n, 300_000_000_000_000n)).toBe(3_334n)
    expect(() => euroUnits(10_000n, 0n)).toThrow()
  })

  it('offers EURC beside USDC when the guard has a rate, to the same account', () => {
    expect(withEuro.map((o) => o.requirement.asset)).toEqual([TESTNET_USDC_CONTRACT, TESTNET_EURC_CONTRACT])
    expect(euro).toEqual({ ...requirement, asset: TESTNET_EURC_CONTRACT, amount: '9346' })
    // USDC is a fixed price; EURC may be 0.5% off, because the rate moves.
    expect(withEuro.map((o) => o.toleranceUnits)).toEqual([0n, 46n])
  })

  it('says how the euro price is set', () => {
    const pr = demoPaymentRequired(config, 'https://app.example/api/x402/demo', withEuro)
    expect(pr.accepts).toEqual([requirement, euro])
    expect(pr.resource?.description).toMatch(/0\.001 US dollars: in USDC, or in EURC at the euro rate from Veil's price guard/)
  })

  it('takes USDC only when the guard has no rate, or EURC is switched off', () => {
    expect(usdcOnly.map((o) => o.requirement.asset)).toEqual([TESTNET_USDC_CONTRACT])
    const off = demoSellerConfig({ X402_DEMO_EURC: 'off' })!
    expect(off.euro).toBe(false)
    expect(demoOffers(off, RATE)).toHaveLength(1)
  })

  it('writes units for people', () => {
    expect(formatUnits(10_000n)).toBe('0.001')
    expect(formatUnits(9_346n)).toBe('0.0009346')
    expect(formatUnits(20_000_000n)).toBe('2')
  })
})

describe('euroRateReader', () => {
  const price = (p: bigint) => ({ price: p, timestamp: 1_797_429_900 })

  it('reads the guard at most once a minute', async () => {
    const read = jest.fn(async () => price(RATE))
    const rate = euroRateReader(read)
    expect(await rate(1_000)).toBe(RATE)
    expect(await rate(30_000)).toBe(RATE)
    expect(read).toHaveBeenCalledTimes(1)
    expect(await rate(61_001)).toBe(RATE)
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('has no rate, and keeps none, when the guard has no agreed price', async () => {
    const read = jest.fn(async () => null)
    const rate = euroRateReader(read)
    expect(await rate(1_000)).toBeNull()
    expect(await rate(2_000)).toBeNull()
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('never prices from an old reading once the guard stops agreeing', async () => {
    const answers = [price(RATE), null]
    const rate = euroRateReader(async () => answers.shift() ?? null)
    expect(await rate(0)).toBe(RATE)
    expect(await rate(60_000)).toBeNull()
  })

  it('has no rate when the guard cannot be reached, or is too slow', async () => {
    expect(await euroRateReader(async () => { throw new Error('offline') })(0)).toBeNull()
    expect(await euroRateReader(() => new Promise(() => {}), 60_000, 10)(0)).toBeNull()
  })
})

describe('readPayment', () => {
  it('accepts a payment for exactly our price and names the payer', async () => {
    const got = readPayment(await header(), usdcOnly)
    expect(got.payer).toBe(payer.publicKey())
    expect(typeof got.transaction).toBe('string')
    expect(got.requirement).toEqual(requirement)
  })

  it('accepts a payment in EURC at our euro price', async () => {
    expect(readPayment(await header(euro), withEuro).requirement).toEqual(euro)
  })

  it('accepts EURC up to 0.5% from our euro price, and settles the amount signed', async () => {
    for (const amount of ['9300', '9392']) {
      const got = readPayment(await header({ ...euro, amount }), withEuro)
      expect(got.requirement).toEqual({ ...euro, amount })
    }
  })

  it.each(['9299', '9393'])('refuses EURC further from our euro price: %s', async (amount) => {
    await expect(header({ ...euro, amount }).then((h) => readPayment(h, withEuro))).rejects.toThrow(/not for this price/)
  })

  it('refuses EURC when the demo is taking USDC only', async () => {
    await expect(header(euro).then((h) => readPayment(h, usdcOnly))).rejects.toThrow(/does not take right now/)
  })

  it.each([
    ['a smaller amount', { amount: '1' }],
    ['a larger amount', { amount: '20000' }],
    ['another recipient', { payTo: Keypair.random().publicKey() }],
    ['another token', { asset: 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75' }],
  ])('refuses a payment for %s', async (_label, over) => {
    const other = { ...requirement, ...over }
    expect(() => readPayment('placeholder', usdcOnly)).toThrow()
    await expect(header(other).then((h) => readPayment(h, usdcOnly))).rejects.toThrow(/not for this price|does not take/)
  })

  it.each([
    ['nothing', null],
    ['not base64 JSON', '!!!'],
    ['version 1', encodeX402Header({ x402Version: 1, payload: { transaction: 'AAAA' } })],
    ['no transaction', encodeX402Header({ x402Version: 2, payload: {} })],
    ['a transaction that is not XDR', encodeX402Header({ x402Version: 2, payload: { transaction: 'not-xdr' } })],
    ['something enormous', 'A'.repeat(40_000)],
  ])('refuses %s', (_label, value) => {
    expect(() => readPayment(value as string | null, usdcOnly)).toThrow()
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
    const out = await settleWithFacilitator(config, requirement, tx, f)
    expect(out).toEqual({ ok: true, settlement: { success: true, transaction: 'ab'.repeat(32), network: 'stellar:testnet', payer: payer.publicKey() } })
    const calls = (f as unknown as jest.Mock).mock.calls.map((c) => String(c[0]))
    expect(calls).toEqual([`${TESTNET_FACILITATOR}/verify`, `${TESTNET_FACILITATOR}/settle`])
  })

  it('sends the facilitator OUR price, whatever the payer claimed to accept', async () => {
    const f = facilitator({ isValid: true }, { success: true, transaction: 'cd'.repeat(32) })
    await settleWithFacilitator(config, requirement, tx, f)
    for (const call of (f as unknown as jest.Mock).mock.calls) {
      const body = JSON.parse(call[1].body)
      expect(body.paymentRequirements).toEqual(requirement)
      expect(body.paymentPayload.accepted).toEqual(requirement)
      expect(body.paymentPayload.payload).toEqual({ transaction: tx })
    }
  })

  it('sends the facilitator the EURC requirement readPayment returned', async () => {
    const f = facilitator({ isValid: true }, { success: true, transaction: 'ef'.repeat(32) })
    const settled = { ...euro, amount: '9300' }
    await settleWithFacilitator(config, settled, tx, f)
    for (const call of (f as unknown as jest.Mock).mock.calls) {
      expect(JSON.parse(call[1].body).paymentRequirements).toEqual(settled)
    }
  })

  it('does not settle a payment the facilitator calls invalid', async () => {
    const f = facilitator({ isValid: false, invalidReason: 'insufficient_funds' })
    const out = await settleWithFacilitator(config, requirement, tx, f)
    expect(out).toMatchObject({ ok: false, status: 402 })
    expect((out as { reason: string }).reason).toMatch(/insufficient_funds/)
    expect(f).toHaveBeenCalledTimes(1)
  })

  it('says in plain words that the public facilitator will not pay what testnet asks', async () => {
    const f = facilitator({ isValid: false, invalidReason: 'invalid_exact_stellar_payload_fee_exceeds_maximum' })
    const out = (await settleWithFacilitator(config, requirement, tx, f)) as { reason: string }
    expect(out.reason).toMatch(/^The payment service pays at most 0\.005 XLM in network fees.* Nothing was charged\.$/)
  })

  it('serves nothing when settlement fails', async () => {
    const out = await settleWithFacilitator(config, requirement, tx, facilitator({ isValid: true }, { success: false, errorReason: 'expired' }))
    expect(out).toMatchObject({ ok: false, status: 402 })
  })

  it('serves nothing when "success" comes back without a transaction hash', async () => {
    const out = await settleWithFacilitator(config, requirement, tx, facilitator({ isValid: true }, { success: true }))
    expect(out).toMatchObject({ ok: false, status: 402 })
  })

  it('says nothing was charged when the facilitator cannot be reached to verify', async () => {
    const out = await settleWithFacilitator(config, requirement, tx, facilitator(new Error('offline')))
    expect(out).toMatchObject({ ok: false, status: 502 })
    expect((out as { reason: string }).reason).toMatch(/Nothing was charged/)
  })

  it('does not claim "nothing was charged" when it stops answering mid-settlement', async () => {
    const out = await settleWithFacilitator(config, requirement, tx, facilitator({ isValid: true }, new Error('timeout')))
    expect(out).toMatchObject({ ok: false, status: 502 })
    expect((out as { reason: string }).reason).not.toMatch(/Nothing was charged/)
    expect((out as { reason: string }).reason).toMatch(/Check your activity/)
  })
})
