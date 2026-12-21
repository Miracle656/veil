/**
 * @jest-environment node
 *
 * Veil's own paid endpoint, paid in EURC, on Stellar TESTNET.
 *
 * Not part of the test suite (it needs the network, the price guard and the
 * public testnet facilitator). Run it by hand from frontend/wallet:
 *
 *   X402_PAYER_FILE=/path/to/payer.json \
 *     npx jest --testMatch "<rootDir>/spikes/x402EurcDemo.manual.ts"
 *
 * payer.json holds `{ "secret": "S…" }` for a TESTNET account funded with
 * test XLM. The secret is read from the file, never printed.
 *
 * Testnet has no market that sells EURC; it comes from Circle's faucet
 * (https://faucet.circle.com, Stellar Testnet, EURC). The run gives the payer
 * an EURC trustline if it has none. If the payer holds too little EURC it says
 * so, prints only the payer's address to send test EURC to, and stops.
 *
 * It calls the route handler in app/api/x402/demo directly: once with no
 * payment (expects 402 with a USDC price and an EURC price set by the price
 * guard), then with an EURC payment built by lib/x402.ts (expects 200 and a
 * receipt), then with the SAME payment again (expects a refusal).
 */
import { readFileSync } from 'node:fs'

import { Asset, Horizon, Keypair, Networks, Operation, TransactionBuilder, rpc } from '@stellar/stellar-sdk'
import { NextRequest } from 'next/server'

import { GET } from '../app/api/x402/demo/route'
import { EURC_TESTNET_ISSUER } from '../lib/assets'
import { HEADER_PAYMENT_REQUIRED, HEADER_PAYMENT_RESPONSE, HEADER_PAYMENT_SIGNATURE, parsePaymentRequired, parseSettlement, preparePayment } from '../lib/x402'
import { TESTNET_EURC_CONTRACT, TESTNET_USDC_CONTRACT } from '../lib/x402Seller'

const EURC = new Asset('EURC', EURC_TESTNET_ISSUER)
const URL_ = 'https://app.example/api/x402/demo'
const log = (...a: unknown[]) => console.log('X402EURC', ...a)

it('pays the demo endpoint in EURC', async () => {
  const file = process.env.X402_PAYER_FILE
  if (!file) throw new Error('Set X402_PAYER_FILE to a JSON file holding a testnet secret.')
  const payer = Keypair.fromSecret(JSON.parse(readFileSync(file, 'utf8')).secret)
  const h = new Horizon.Server('https://horizon-testnet.stellar.org')
  const server = new rpc.Server('https://soroban-testnet.stellar.org')
  log('payer', payer.publicKey())

  // 1. No payment: two prices, the euro one from the price guard.
  const first = await GET(new NextRequest(URL_))
  const required = parsePaymentRequired(first.headers.get(HEADER_PAYMENT_REQUIRED))
  log('without payment ->', first.status)
  for (const offer of required.accepts) log('offer', JSON.stringify(offer))
  log('description', required.resource?.description)
  expect(first.status).toBe(402)
  expect(required.accepts.map((o) => o.asset)).toEqual([TESTNET_USDC_CONTRACT, TESTNET_EURC_CONTRACT])
  const euroOffer = required.accepts[1]

  // 2. The payer can hold EURC, and holds enough.
  let account = await h.loadAccount(payer.publicKey())
  const line = () => account.balances.find((b) => 'asset_code' in b && b.asset_code === 'EURC' && b.asset_issuer === EURC_TESTNET_ISSUER)
  if (!line()) {
    const trust = new TransactionBuilder(account, { fee: '1000', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.changeTrust({ asset: EURC }))
      .setTimeout(60)
      .build()
    trust.sign(payer)
    log('added an EURC trustline', (await h.submitTransaction(trust)).hash)
    account = await h.loadAccount(payer.publicKey())
  }
  const held = BigInt(Math.round(Number(line()!.balance) * 1e7))
  log('payer holds', line()!.balance, 'EURC; price', euroOffer.amount, 'units')
  if (held < BigInt(euroOffer.amount)) {
    log(`NOT FUNDED: send test EURC to ${payer.publicKey()} from https://faucet.circle.com (Stellar Testnet, EURC), then run again.`)
    return
  }

  // 3. Pay it in EURC.
  const prepared = await preparePayment({
    required,
    policy: { network: 'stellar:testnet', asset: TESTNET_EURC_CONTRACT, assetName: 'EURC', maxAmountUnits: 100_000n },
    payer,
    networkPassphrase: Networks.TESTNET,
    server,
    latestLedger: (await server.getLatestLedger()).sequence,
  })
  expect(prepared.offer.asset).toBe(TESTNET_EURC_CONTRACT)
  const paidReq = () => new NextRequest(URL_, { headers: { [HEADER_PAYMENT_SIGNATURE]: prepared.header } })
  const second = await GET(paidReq())
  const body = await second.json()
  const receipt = parseSettlement(second.headers.get(HEADER_PAYMENT_RESPONSE))
  log('with payment ->', second.status, JSON.stringify(body))
  log('receipt', JSON.stringify(receipt))
  expect(second.status).toBe(200)
  expect(receipt?.success).toBe(true)
  expect(body.paid.asset).toBe('EURC (testnet)')

  // 4. The same payment again must not be served.
  const third = await GET(paidReq())
  log('same payment again ->', third.status, JSON.stringify(await third.json()))
  expect(third.status).not.toBe(200)
}, 240000)
