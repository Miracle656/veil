/**
 * @jest-environment node
 */

/**
 * The delivery route's answers that need no Stellar network: off, malformed,
 * Circle not ready, and messages Veil must not deliver. Circle's attestation
 * service is replaced by a stub. Delivering for real is shown against
 * testnet by spikes/cctpDeliver.manual.ts (docs/CCTP_DEPOSIT.md).
 */

import { Keypair } from '@stellar/stellar-sdk'

import { bytesToHex, hexToBytes } from '@/lib/cctp'
import fixture from '@/lib/__tests__/fixtures/cctp-base-sepolia-to-stellar.json'

import { SOURCE_CHAINS } from '@/lib/cctp'

import { GET, POST } from '../route'

const KEY = 'CCTP_RELAYER_SECRET_KEY'
const relayer = Keypair.random()
const BURN = '0x' + 'ab'.repeat(32)
const realFetch = global.fetch

const post = (body: unknown) =>
  POST(new Request('http://localhost/api/cctp/deliver', { method: 'POST', body: JSON.stringify(body) }))

/** Circle's attestation service, answering `status` with `body`. */
function circleAnswers(status: number, body: unknown) {
  const stub = jest.fn(async () => new Response(JSON.stringify(body), { status }))
  global.fetch = stub as unknown as typeof fetch
  return stub
}

/** The real message with `bytes` written at `offset`. */
function edited(offset: number, bytes: number[]): string {
  const message = hexToBytes(fixture.message)
  message.set(bytes, offset)
  return bytesToHex(message)
}

afterEach(() => {
  delete process.env[KEY]
  global.fetch = realFetch
})

describe('without a fee payer key', () => {
  it('says Veil is not delivering here, to both GET and POST', async () => {
    expect((await GET()).status).toBe(503)
    expect((await post({ sourceDomain: 6, transactionHash: BURN })).status).toBe(503)
  })

  it('treats a key that is not a secret key as no key', async () => {
    process.env[KEY] = 'not-a-key'
    expect((await GET()).status).toBe(503)
  })
})

describe('with a fee payer key', () => {
  beforeEach(() => {
    process.env[KEY] = relayer.secret()
  })

  it("gives the fee payer address, the source chains and Circle's Fast fee for each, and never the key", async () => {
    const stub = circleAnswers(200, [{ finalityThreshold: 1000, minimumFee: 1.3 }, { finalityThreshold: 2000, minimumFee: 0 }])
    const res = await GET()
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toEqual({
      relayer: relayer.publicKey(),
      network: 'testnet',
      sources: SOURCE_CHAINS.map(({ name, domain, fast }) => ({ name, domain, fastFeeBps: fast ? 1.3 : null })),
    })
    expect(JSON.stringify(body)).not.toContain(relayer.secret())

    // Circle limits how often it is asked, so a second visit is answered from the first.
    const asked = stub.mock.calls.length
    expect(asked).toBe(SOURCE_CHAINS.filter((c) => c.fast).length)
    expect((await (await GET()).json()).sources).toEqual(body.sources)
    expect(stub).toHaveBeenCalledTimes(asked)
  })

  it.each([
    ['no body', undefined],
    ['a source chain it does not deliver from', { sourceDomain: 5, transactionHash: BURN }],
    ['a hash that is not one', { sourceDomain: 6, transactionHash: '0x1234' }],
    ['a missing hash', { sourceDomain: 6 }],
  ])('refuses %s', async (_case, body) => {
    const stub = circleAnswers(200, {})
    expect((await post(body)).status).toBe(400)
    expect(stub).not.toHaveBeenCalled()
  })

  it('asks Circle about the burn on the right chain', async () => {
    const stub = circleAnswers(404, {})
    await post({ sourceDomain: 6, transactionHash: BURN })
    expect(stub).toHaveBeenCalledWith(
      `https://iris-api-sandbox.circle.com/v2/messages/6?transactionHash=${BURN}`,
      expect.objectContaining({ cache: 'no-store' }),
    )
  })

  it('waits while Circle has not seen the burn', async () => {
    circleAnswers(404, {})
    const res = await post({ sourceDomain: 6, transactionHash: BURN })
    expect(res.status).toBe(202)
    expect(await res.json()).toEqual({ status: 'waiting', detail: 'Circle has not seen this Base Sepolia transaction yet.' })
  })

  it('waits while Circle is still attesting, and says why', async () => {
    circleAnswers(200, { messages: [{ status: 'pending_confirmations', message: '0x', attestation: 'PENDING', delayReason: 'insufficient_fee' }] })
    const res = await post({ sourceDomain: 6, transactionHash: BURN })
    expect(res.status).toBe(202)
    expect((await res.json()).detail).toBe('Circle is waiting: insufficient_fee.')
  })

  // Breaks: Veil would spend its fee payer's XLM on messages the forwarder cannot pass on.
  it.each([
    ['going to another chain', edited(8, [0, 0, 0, 6]), /not going to Stellar/],
    ['minted to someone other than the forwarder', edited(148 + 36, Array(32).fill(7)), /forwarder/],
    ['not a burn message', '0x' + '00'.repeat(100), /not a CCTP V2 USDC transfer/],
  ])('refuses a message %s, before touching Stellar', async (_case, message, reason) => {
    circleAnswers(200, { messages: [{ status: 'complete', message, attestation: fixture.attestation }] })
    const res = await post({ sourceDomain: 6, transactionHash: BURN })
    expect(res.status).toBe(422)
    expect((await res.json()).error).toMatch(reason)
  })

  it('says so when Circle cannot be reached', async () => {
    global.fetch = jest.fn(async () => {
      throw new Error('offline')
    }) as unknown as typeof fetch
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    const res = await post({ sourceDomain: 6, transactionHash: BURN })
    expect(res.status).toBe(502)
    expect((await res.json()).error).toMatch(/attestation service could not be reached/)
  })
})
