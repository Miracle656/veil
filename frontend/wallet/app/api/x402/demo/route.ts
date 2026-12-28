/**
 * `GET /api/x402/demo` — a paid answer, to show x402 working end to end.
 *
 * Ask without a payment and it answers 402 with a price. Ask again with a
 * signed payment in the `PAYMENT-SIGNATURE` header and, once a facilitator
 * has settled that payment on chain, it answers 200 with the content and a
 * receipt in `PAYMENT-RESPONSE`.
 *
 * Stellar TESTNET only: the price is 0.001 US dollars in testnet USDC, or in
 * testnet EURC at the euro rate from Veil's price guard, and the facilitator
 * used serves testnet only. No real money can be spent here.
 *
 * Veil's own facilitator settles the payment where it is set up
 * (lib/x402Facilitator.ts). Elsewhere the public one is asked, which pays at
 * most 0.005 XLM in fees and so refuses while testnet's storage is dear.
 *
 * Set `X402_DEMO=off` to switch it off, or `X402_DEMO_EURC=off` to take USDC
 * only.
 */
import { NextRequest, NextResponse } from 'next/server'

import { HEADER_PAYMENT_REQUIRED, HEADER_PAYMENT_RESPONSE, HEADER_PAYMENT_SIGNATURE, X402Refused } from '@/lib/x402'
import { formatGuardPrice } from '@/lib/priceGuard'
import { relayerKey } from '@/lib/v2/feePayer'
import { createWindowLimiter } from '@/lib/v2/relayPolicy'
import { settleForDemo } from '@/lib/x402Facilitator'
import {
  TESTNET_EURC_CONTRACT,
  demoOffers,
  demoPaymentRequired,
  demoSellerConfig,
  encodeX402Header,
  euroRateReader,
  readPayment,
  readTestnetEuroRate,
  settleWithFacilitator,
} from '@/lib/x402Seller'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

const noStore = { 'Cache-Control': 'no-store' }
const PAYMENTS_PER_HOUR = 60
const paymentsByCaller = createWindowLimiter(PAYMENTS_PER_HOUR, 3_600_000)

// One reading of the price guard prices the euro offer for a minute.
const euroRate = euroRateReader(readTestnetEuroRate)

export async function GET(req: NextRequest) {
  const config = demoSellerConfig(process.env)
  if (!config) {
    return NextResponse.json({ error: 'The x402 demo is switched off.', code: 'not_available' }, { status: 404, headers: noStore })
  }

  // The address the price is for: this route, without any query string.
  const url = `${req.nextUrl.origin}${req.nextUrl.pathname}`
  const signature = req.headers.get(HEADER_PAYMENT_SIGNATURE)
  const rate = config.euro ? await euroRate() : null
  const offers = demoOffers(config, rate)
  const priceHeader = () => encodeX402Header(demoPaymentRequired(config, url, offers))

  if (!signature) {
    return NextResponse.json(
      { error: 'Payment required', code: 'payment_required' },
      { status: 402, headers: { ...noStore, [HEADER_PAYMENT_REQUIRED]: priceHeader() } },
    )
  }

  let payment
  try {
    payment = readPayment(signature, offers)
  } catch (e) {
    const message = e instanceof X402Refused ? e.message : 'The payment could not be read.'
    return NextResponse.json({ error: message, code: 'invalid_payment' }, { status: 400, headers: noStore })
  }

  const key = relayerKey()
  const caller = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
  if (key && !paymentsByCaller.take(caller)) {
    return NextResponse.json({ error: 'Too many payments from here. Try again within the hour.', code: 'rate_limited' }, { status: 429, headers: noStore })
  }
  const outcome = key
    ? await settleForDemo(payment.requirement, payment.transaction, key, caller)
    : await settleWithFacilitator(config, payment.requirement, payment.transaction)
  if (!outcome.ok) {
    const receipt = encodeX402Header(outcome.settlement ?? { success: false, errorReason: 'not_settled' })
    return NextResponse.json(
      { error: outcome.reason, code: outcome.status === 402 ? 'payment_failed' : 'facilitator_unavailable' },
      {
        status: outcome.status,
        headers: {
          ...noStore,
          [HEADER_PAYMENT_RESPONSE]: receipt,
          // A failed payment may be tried again with a new signature.
          ...(outcome.status === 402 ? { [HEADER_PAYMENT_REQUIRED]: priceHeader() } : {}),
        },
      },
    )
  }

  const inEuro = payment.requirement.asset === TESTNET_EURC_CONTRACT
  return NextResponse.json(
    {
      message: 'This answer was paid for with x402 on Stellar testnet.',
      servedAt: new Date().toISOString(),
      paid: {
        amountUnits: payment.requirement.amount,
        asset: inEuro ? 'EURC (testnet)' : 'USDC (testnet)',
        ...(inEuro && rate !== null ? { rate: `1 EURC = ${formatGuardPrice(rate)} USD, from Veil's price guard` } : {}),
        payTo: config.payTo,
        payer: outcome.settlement.payer ?? payment.payer,
        transaction: outcome.settlement.transaction,
      },
    },
    { status: 200, headers: { ...noStore, [HEADER_PAYMENT_RESPONSE]: encodeX402Header(outcome.settlement) } },
  )
}
