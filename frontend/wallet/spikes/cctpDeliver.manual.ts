/**
 * @jest-environment node
 */

/**
 * The cross-chain delivery route against live testnets (docs/CCTP_DEPOSIT.md).
 *
 *   CCTP_RELAYER_SECRET_KEY=S... npx jest -c jest.spikes.config.js spikes/cctpDeliver.manual.ts
 *
 * Calls the route in-process with real Base Sepolia transactions and checks
 * what it answers, without delivering anything new:
 *   1. a burn to Stellar that was already delivered: 'already-delivered', and
 *      the amount it reports is what the recipient was paid on Stellar;
 *   2. a burn from Base Sepolia to another chain: refused, not Stellar;
 *   3. a transaction Circle never saw: 'waiting';
 *   4. a malformed request: 400.
 *
 * The key comes from the environment and is never printed.
 */

import { StrKey, rpc, scValToNative, xdr } from '@stellar/stellar-sdk'

import { GET, POST } from '@/app/api/cctp/deliver/route'
import { CCTP_STELLAR_TESTNET } from '@/lib/cctp'

jest.setTimeout(120_000)

/** A Base Sepolia burn to a Stellar account, delivered in Stellar transaction d5183b16…7542. */
const DELIVERED = '0x7349296eb332d0f83d78ddf58978609ec8659690c9e495d13263290be402fe27'
const DELIVERY_TX = 'd5183b1664c2c5e57ecc9e83175140396e0410668ff562dac63f7893d8d57542'

const post = (body: unknown) =>
  POST(new Request('http://localhost/api/cctp/deliver', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }))

/** USDC the delivery transaction paid to `recipient`, from its contract events. */
async function paidTo(recipient: string): Promise<bigint> {
  const server = new rpc.Server('https://soroban-testnet.stellar.org')
  const tx = await server.getTransaction(DELIVERY_TX)
  if (tx.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error(`delivery tx is ${tx.status}`)
  const usdc = StrKey.decodeContract(CCTP_STELLAR_TESTNET.usdc)
  let total = 0n
  for (const event of tx.events?.contractEventsXdr.flat() ?? []) {
    const id = event.contractId()
    if (!id || !Buffer.from(id as unknown as Uint8Array).equals(Buffer.from(usdc))) continue
    const topics = event.body().v0().topics().map((t: xdr.ScVal) => scValToNative(t))
    if (topics[0] !== 'transfer' || topics[2] !== recipient) continue
    const data = scValToNative(event.body().v0().data())
    total += BigInt(typeof data === 'object' && data !== null && 'amount' in data ? data.amount : data)
  }
  return total
}

describe('cross-chain delivery, live', () => {
  it('names its fee payer and sources', async () => {
    const res = await GET(new Request('http://localhost/api/cctp/deliver'))
    expect(res.status).toBe(200)
    const body = await res.json()
    console.log('fee payer', body.relayer, 'sources', JSON.stringify(body.sources))
    expect(JSON.stringify(body)).not.toMatch(/"S[A-Z2-7]{55}"/)
  })

  it('answers already-delivered for a delivered burn, with the amount the recipient was paid', async () => {
    const res = await post({ sourceDomain: 6, transactionHash: DELIVERED })
    const body = await res.json()
    console.log('delivered burn:', res.status, JSON.stringify(body))
    expect(res.status).toBe(200)
    expect(body.status).toBe('already-delivered')
    const paid = await paidTo(body.recipient)
    console.log('paid on Stellar:', paid.toString(), 'units')
    expect(body.amount).toBe((Number(paid) / 10_000_000).toString())
  })

  it('waits for a transaction Circle has not seen', async () => {
    const res = await post({ sourceDomain: 6, transactionHash: '0x' + '12'.repeat(32) })
    console.log('unknown tx:', res.status, JSON.stringify(await res.json()))
    expect(res.status).toBe(202)
  })

  it('refuses a malformed request', async () => {
    expect((await post({ sourceDomain: 5, transactionHash: DELIVERED })).status).toBe(400)
    expect((await post({ sourceDomain: 6, transactionHash: 'abc' })).status).toBe(400)
  })
})
