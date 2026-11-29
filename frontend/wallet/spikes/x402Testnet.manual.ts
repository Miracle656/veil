/**
 * @jest-environment node
 *
 * A real x402 payment on Stellar TESTNET, with keys made on the spot.
 *
 * Not part of the test suite: it needs the network, friendbot and the public
 * testnet facilitator, and jest's testMatch does not pick it up. Run it by
 * hand from frontend/wallet:
 *
 *   npx jest --testMatch "<rootDir>/spikes/x402Testnet.manual.ts"
 *
 * It funds two new accounts, buys 0.05 testnet USDC on the testnet DEX,
 * builds a payment with lib/x402.ts, and asks the reference facilitator at
 * x402.org to verify and settle it. docs/X402_PAYER.md records a run.
 */
import { Asset, BASE_FEE, Horizon, Keypair, Networks, Operation, TransactionBuilder, rpc } from '@stellar/stellar-sdk'

import { decodeX402Header, preparePayment, type PaymentRequired } from '../lib/x402'

const HORIZON = 'https://horizon-testnet.stellar.org'
const RPC = 'https://soroban-testnet.stellar.org'
const FACILITATOR = 'https://x402.org/facilitator'
const USDC = new Asset('USDC', 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5')

const log = (...a: unknown[]) => console.log('X402LIVE', ...a)

async function submit(h: Horizon.Server, kp: Keypair, ops: ReturnType<typeof Operation.changeTrust>[]) {
  const acct = await h.loadAccount(kp.publicKey())
  const b = new TransactionBuilder(acct, { fee: String(Number(BASE_FEE) * 10), networkPassphrase: Networks.TESTNET })
  for (const op of ops) b.addOperation(op)
  const tx = b.setTimeout(60).build()
  tx.sign(kp)
  const res = await h.submitTransaction(tx)
  return res.hash
}

it('live', async () => {
  const h = new Horizon.Server(HORIZON)
  const server = new rpc.Server(RPC)
  const payer = Keypair.random()
  const seller = Keypair.random()
  log('payer', payer.publicKey(), 'seller', seller.publicKey())
  for (const kp of [payer, seller]) {
    const r = await fetch(`https://friendbot.stellar.org/?addr=${kp.publicKey()}`)
    log('friendbot', r.status)
  }
  log('trust payer', await submit(h, payer, [Operation.changeTrust({ asset: USDC })]))
  log('trust seller', await submit(h, seller, [Operation.changeTrust({ asset: USDC })]))

  try {
    const hash = await submit(h, payer, [
      Operation.pathPaymentStrictReceive({
        sendAsset: Asset.native(),
        sendMax: '500',
        destination: payer.publicKey(),
        destAsset: USDC,
        destAmount: '0.05',
        path: [],
      }) as never,
    ])
    log('bought USDC', hash)
  } catch (e) {
    const codes = (e as { response?: { data?: { extras?: { result_codes?: unknown } } } }).response?.data?.extras?.result_codes
    log('could not buy USDC on the testnet DEX', JSON.stringify(codes))
    throw e
  }

  const asset = USDC.contractId(Networks.TESTNET)
  log('asset contract', asset)
  const required: PaymentRequired = {
    x402Version: 2,
    resource: { url: 'https://veil.example/demo' },
    accepts: [{ scheme: 'exact', network: 'stellar:testnet', amount: '10000', asset, payTo: seller.publicKey(), maxTimeoutSeconds: 60, extra: { areFeesSponsored: true } }],
  }
  const latest = (await server.getLatestLedger()).sequence
  const prepared = await preparePayment({
    required,
    policy: { network: 'stellar:testnet', asset, maxAmountUnits: 100_000n },
    payer,
    networkPassphrase: Networks.TESTNET,
    server,
    latestLedger: latest,
  })
  log('prepared; network simulation with the signature attached succeeded; expires at ledger', prepared.expirationLedger, 'latest', latest)

  const paymentPayload = decodeX402Header(prepared.header, 'payload')
  const body = JSON.stringify({ x402Version: 2, paymentPayload, paymentRequirements: required.accepts[0] })

  const sup = await fetch(`${FACILITATOR}/supported`)
  log('supported', sup.status, (await sup.text()).slice(0, 400))

  const verify = await fetch(`${FACILITATOR}/verify`, { method: 'POST', headers: { 'content-type': 'application/json' }, body })
  const verifyText = await verify.text()
  log('verify', verify.status, verifyText.slice(0, 500))

  const settle = await fetch(`${FACILITATOR}/settle`, { method: 'POST', headers: { 'content-type': 'application/json' }, body })
  const settleText = await settle.text()
  log('settle', settle.status, settleText.slice(0, 500))

  const after = await h.loadAccount(seller.publicKey())
  log('seller USDC after', after.balances.find((b) => 'asset_code' in b && b.asset_code === 'USDC')?.balance)
}, 240000)
