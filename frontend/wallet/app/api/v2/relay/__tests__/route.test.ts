/**
 * @jest-environment node
 */

/**
 * The fee payer route's answers that need no network: off, malformed and not
 * covered. Paying for a real call is shown on testnet by
 * spikes/v2Relay.manual.ts (docs/V2_FEE_RELAY.md).
 */

import { Address, Keypair, StrKey, xdr } from '@stellar/stellar-sdk'

import { GET, POST } from '../route'

const KEY = 'V2_RELAYER_SECRET_KEY'
const relayer = Keypair.random()

const post = (body: unknown) =>
  POST(new Request('http://localhost/api/v2/relay', { method: 'POST', body: JSON.stringify(body) }))

const call = (contract: string, fn: string) =>
  xdr.HostFunction.hostFunctionTypeInvokeContract(
    new xdr.InvokeContractArgs({ contractAddress: new Address(contract).toScAddress(), functionName: fn, args: [] }),
  ).toXDR('base64')

afterEach(() => {
  delete process.env[KEY]
})

describe('without a fee payer key', () => {
  it('says Veil is not paying fees here, to both GET and POST', async () => {
    expect((await GET()).status).toBe(503)
    expect((await post({ func: '', auth: [] })).status).toBe(503)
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

  it('gives the fee payer address and the most it pays for one call, and never the key', async () => {
    const res = await GET()
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toEqual({ relayer: relayer.publicKey(), network: 'testnet', maxFeeXlm: 2000, maxCreateFeeXlm: 2000 })
    expect(JSON.stringify(body)).not.toContain(relayer.secret())
  })

  it.each([
    ['no body', undefined],
    ['no auth list', { func: 'AAAA' }],
    ['XDR that does not decode', { func: 'not xdr', auth: [] }],
    ['an auth entry that is not a string', { func: call(StrKey.encodeContract(Buffer.alloc(32, 9)), 'f'), auth: [1] }],
  ])('refuses %s with 400', async (_name, body) => {
    expect((await post(body)).status).toBe(400)
  })

  it('refuses a call Veil does not pay for with 403, before going to the network', async () => {
    const res = await post({ func: call(StrKey.encodeContract(Buffer.alloc(32, 9)), 'spin'), auth: [] })
    expect(res.status).toBe(403)
    expect((await res.json()).error).toMatch(/Veil pays fees only for Veil v2 wallets/)
  })
})
