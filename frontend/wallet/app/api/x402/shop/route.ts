/**
 * `GET /api/x402/shop?to=G...&name=Cafe`: a shop's paid API, for
 * /agent-limits on Stellar testnet (lib/x402Shop.ts).
 *
 * Without a payment it answers 402 with the price, 1 XLM to the shop. With a
 * signed payment in `PAYMENT-SIGNATURE`, Veil's facilitator settles it on
 * chain, Veil paying the fee, and the answer is 200 with what was bought and a
 * receipt in `PAYMENT-RESPONSE`. A payment the wallet refuses is never served.
 */
import { NextRequest, NextResponse } from 'next/server'
import { StrKey } from '@stellar/stellar-sdk'

import { relayerKey, testnetServer, xlm } from '@/lib/v2/feePayer'
import { createWindowLimiter } from '@/lib/v2/relayPolicy'
import { HEADER_PAYMENT_REQUIRED, HEADER_PAYMENT_RESPONSE, HEADER_PAYMENT_SIGNATURE, X402Refused, X402_VERSION } from '@/lib/x402'
import { settlePayment } from '@/lib/x402Facilitator'
import { SHOP_PRICE_XLM, shopItem, shopName, shopPaymentRequired, shopRequirement } from '@/lib/x402Shop'
import { encodeX402Header, readPayment } from '@/lib/x402Seller'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

const noStore = { 'Cache-Control': 'no-store' }
const PAYMENTS_PER_HOUR = 60
const paymentsByCaller = createWindowLimiter(PAYMENTS_PER_HOUR, 3_600_000)

export async function GET(req: NextRequest) {
  const key = relayerKey()
  if (!key) {
    return NextResponse.json({ error: "Veil's facilitator is not running on this server.", code: 'not_available' }, { status: 503, headers: noStore })
  }
  const to = req.nextUrl.searchParams.get('to') ?? ''
  const name = shopName(req.nextUrl.searchParams.get('name'))
  if (!StrKey.isValidEd25519PublicKey(to) || !name) {
    return NextResponse.json({ error: 'Name a shop: ?to=G...&name=Cafe', code: 'bad_request' }, { status: 400, headers: noStore })
  }

  const requirement = shopRequirement(to)
  const url = `${req.nextUrl.origin}${req.nextUrl.pathname}${req.nextUrl.search}`
  const priceHeader = () => encodeX402Header(shopPaymentRequired(url, name, requirement))
  const signature = req.headers.get(HEADER_PAYMENT_SIGNATURE)
  if (!signature) {
    return NextResponse.json(
      { error: 'Payment required', code: 'payment_required' },
      { status: 402, headers: { ...noStore, [HEADER_PAYMENT_REQUIRED]: priceHeader() } },
    )
  }

  const caller = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
  if (!paymentsByCaller.take(caller)) {
    return NextResponse.json({ error: 'Too many payments from here. Try again within the hour.', code: 'rate_limited' }, { status: 429, headers: noStore })
  }

  let payment
  try {
    payment = readPayment(signature, [{ requirement, toleranceUnits: 0n }])
  } catch (e) {
    const message = e instanceof X402Refused ? e.message : 'The payment could not be read.'
    return NextResponse.json({ error: message, code: 'invalid_payment' }, { status: 400, headers: noStore })
  }

  let settled
  try {
    settled = await settlePayment(
      {
        x402Version: X402_VERSION,
        // `accepted` is ours, not the payer's copy.
        paymentPayload: { x402Version: X402_VERSION, accepted: payment.requirement, payload: { transaction: payment.transaction } },
        paymentRequirements: payment.requirement,
      },
      { key, server: testnetServer(), caller },
    )
  } catch (error: unknown) {
    console.error('[x402 shop]', error instanceof Error ? error.message : error)
    return NextResponse.json({ error: 'The network could not be reached. Nothing was charged.', code: 'facilitator_unavailable' }, { status: 502, headers: noStore })
  }

  const { response, feeStroops } = settled
  if (!response.success) {
    return NextResponse.json(
      { error: response.errorMessage ?? 'The payment did not settle.', code: response.errorReason ?? 'payment_failed' },
      { status: 402, headers: { ...noStore, [HEADER_PAYMENT_RESPONSE]: encodeX402Header(response), [HEADER_PAYMENT_REQUIRED]: priceHeader() } },
    )
  }
  return NextResponse.json(
    {
      shop: name,
      item: shopItem(name),
      paid: {
        amountXlm: SHOP_PRICE_XLM,
        transaction: response.transaction,
        feeXlm: feeStroops === undefined ? null : xlm(feeStroops),
        feePaidBy: 'Veil',
      },
    },
    { status: 200, headers: { ...noStore, [HEADER_PAYMENT_RESPONSE]: encodeX402Header(response) } },
  )
}
