/**
 * @jest-environment node
 *
 * Veil's own paid endpoint, paid by Veil's own payer, on Stellar TESTNET.
 *
 * Not part of the test suite (it needs the network, friendbot and the public
 * testnet facilitator). Run it by hand from frontend/wallet:
 *
 *   npx jest --testMatch "<rootDir>/spikes/x402DemoRoute.manual.ts"
 *
 * It calls the route handler in app/api/x402/demo directly: once with no
 * payment (expects 402 and a price), then with a payment built by lib/x402.ts
 * (expects 200, the content and a receipt), then with the SAME payment again
 * (expects a refusal: a payment cannot be used twice).
 */
import { Asset, Horizon, Keypair, Networks, Operation, TransactionBuilder, rpc } from '@stellar/stellar-sdk'
import { NextRequest } from 'next/server'

import { GET } from '../app/api/x402/demo/route'
import { HEADER_PAYMENT_REQUIRED, HEADER_PAYMENT_RESPONSE, HEADER_PAYMENT_SIGNATURE, parsePaymentRequired, parseSettlement, preparePayment } from '../lib/x402'

const USDC = new Asset('USDC', 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5')
const URL_ = 'https://app.example/api/x402/demo'
const log = (...a: unknown[]) => console.log('X402DEMO', ...a)

it('pays the demo endpoint', async () => {
  const h = new Horizon.Server('https://horizon-testnet.stellar.org')
  const server = new rpc.Server('https://soroban-testnet.stellar.org')
  const payer = Keypair.random()
  log('payer', payer.publicKey())
  log('friendbot', (await fetch(`https://friendbot.stellar.org/?addr=${payer.publicKey()}`)).status)
  const acct = await h.loadAccount(payer.publicKey())
  const fund = new TransactionBuilder(acct, { fee: '1000', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.changeTrust({ asset: USDC }))
    .addOperation(Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: '50', destination: payer.publicKey(), destAsset: USDC, destAmount: '0.05', path: [] }))
    .setTimeout(60)
    .build()
  fund.sign(payer)
  log('got test USDC', (await h.submitTransaction(fund)).hash)

  // 1. No payment: a price.
  const first = await GET(new NextRequest(URL_))
  log('without payment ->', first.status)
  const required = parsePaymentRequired(first.headers.get(HEADER_PAYMENT_REQUIRED))
  log('price', JSON.stringify(required.accepts[0]))
  expect(first.status).toBe(402)

  // 2. Pay it.
  const prepared = await preparePayment({
    required,
    policy: { network: 'stellar:testnet', asset: required.accepts[0].asset, maxAmountUnits: 100_000n },
    payer,
    networkPassphrase: Networks.TESTNET,
    server,
    latestLedger: (await server.getLatestLedger()).sequence,
  })
  const paidReq = () => new NextRequest(URL_, { headers: { [HEADER_PAYMENT_SIGNATURE]: prepared.header } })
  const second = await GET(paidReq())
  const body = await second.json()
  const receipt = parseSettlement(second.headers.get(HEADER_PAYMENT_RESPONSE))
  log('with payment ->', second.status, JSON.stringify(body))
  log('receipt', JSON.stringify(receipt))
  expect(second.status).toBe(200)
  expect(receipt?.success).toBe(true)

  // 3. The same payment again must not be served.
  const third = await GET(paidReq())
  log('same payment again ->', third.status, JSON.stringify(await third.json()))
  expect(third.status).not.toBe(200)
}, 240000)
