/**
 * @jest-environment node
 */

/**
 * The shops' paid API: its answers that need no network. Buying for real is
 * shown on testnet through /agent-limits (docs/X402_FACILITATOR.md).
 */
import { Keypair } from '@stellar/stellar-sdk'
import { NextRequest } from 'next/server'

import { HEADER_PAYMENT_REQUIRED, HEADER_PAYMENT_SIGNATURE, parsePaymentRequired } from '@/lib/x402'
import { shopRequirement } from '@/lib/x402Shop'

import { GET } from '../route'

const KEY = 'V2_RELAYER_SECRET_KEY'
const shop = Keypair.random().publicKey()
const get = (query: string, headers: Record<string, string> = {}) =>
  GET(new NextRequest(`http://localhost:3100/api/x402/shop${query}`, { headers }))

afterEach(() => {
  delete process.env[KEY]
})

it("is off without Veil's fee payer", async () => {
  expect((await get(`?to=${shop}&name=Cafe`)).status).toBe(503)
})

describe("with Veil's fee payer", () => {
  beforeEach(() => {
    process.env[KEY] = Keypair.random().secret()
  })

  it('asks 1 XLM to the shop, in the x402 v2 header', async () => {
    const res = await get(`?to=${shop}&name=Cafe`)
    expect(res.status).toBe(402)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const asked = parsePaymentRequired(res.headers.get(HEADER_PAYMENT_REQUIRED))
    expect(asked.accepts).toEqual([shopRequirement(shop)])
    expect(asked.resource?.description).toMatch(/^Cafe: /)
  })

  it.each([
    ['no shop', ''],
    ['a shop that is not an account', '?to=CAAA&name=Cafe'],
    ['a name that is not a name', `?to=${shop}&name=%3Cb%3E`],
  ])('refuses %s with 400', async (_what, query) => {
    expect((await get(query)).status).toBe(400)
  })

  it('refuses a payment it cannot read with 400, before going to the network', async () => {
    expect((await get(`?to=${shop}&name=Cafe`, { [HEADER_PAYMENT_SIGNATURE]: 'not a payment' })).status).toBe(400)
  })
})
