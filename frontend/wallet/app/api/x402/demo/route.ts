/**
 * `GET /api/x402/demo` — a paid answer, to show x402 working end to end.
 *
 * Ask without a payment and it answers 402 with a price. Ask again with a
 * signed payment in the `PAYMENT-SIGNATURE` header and, once a facilitator
 * has settled that payment on chain, it answers 200 with the content and a
 * receipt in `PAYMENT-RESPONSE`.
 *
 * Stellar TESTNET only: the price is in testnet USDC and the facilitator used
 * serves testnet only. No real money can be spent here. This server holds no
 * key; see lib/x402Seller.ts.
 *
 * Set `X402_DEMO=off` to switch it off.
 */
import { NextRequest, NextResponse } from 'next/server'

import { HEADER_PAYMENT_REQUIRED, HEADER_PAYMENT_RESPONSE, HEADER_PAYMENT_SIGNATURE, X402Refused } from '@/lib/x402'
import {
  demoPaymentRequired,
  demoRequirement,
  demoSellerConfig,
  encodeX402Header,
  readPayment,
  settleWithFacilitator,
} from '@/lib/x402Seller'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

const noStore = { 'Cache-Control': 'no-store' }

export async function GET(req: NextRequest) {
  const config = demoSellerConfig(process.env)
  if (!config) {
    return NextResponse.json({ error: 'The x402 demo is switched off.', code: 'not_available' }, { status: 404, headers: noStore })
  }

  // The address the price is for: this route, without any query string.
  const url = `${req.nextUrl.origin}${req.nextUrl.pathname}`
  const signature = req.headers.get(HEADER_PAYMENT_SIGNATURE)

  if (!signature) {
    return NextResponse.json(
      { error: 'Payment required', code: 'payment_required' },
      { status: 402, headers: { ...noStore, [HEADER_PAYMENT_REQUIRED]: encodeX402Header(demoPaymentRequired(config, url)) } },
    )
  }

  let payment
  try {
    payment = readPayment(signature, demoRequirement(config))
  } catch (e) {
    const message = e instanceof X402Refused ? e.message : 'The payment could not be read.'
    return NextResponse.json({ error: message, code: 'invalid_payment' }, { status: 400, headers: noStore })
  }

  const outcome = await settleWithFacilitator(config, payment.transaction)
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
          ...(outcome.status === 402 ? { [HEADER_PAYMENT_REQUIRED]: encodeX402Header(demoPaymentRequired(config, url)) } : {}),
        },
      },
    )
  }

  return NextResponse.json(
    {
      message: 'This answer was paid for with x402 on Stellar testnet.',
      servedAt: new Date().toISOString(),
      paid: {
        amountUnits: config.amount,
        asset: 'USDC (testnet)',
        payTo: config.payTo,
        payer: outcome.settlement.payer ?? payment.payer,
        transaction: outcome.settlement.transaction,
      },
    },
    { status: 200, headers: { ...noStore, [HEADER_PAYMENT_RESPONSE]: encodeX402Header(outcome.settlement) } },
  )
}
