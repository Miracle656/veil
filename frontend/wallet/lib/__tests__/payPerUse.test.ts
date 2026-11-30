/**
 * @jest-environment node
 */
jest.mock('@/lib/network', () => ({
  getNetwork: () => ({
    name: 'testnet',
    networkPassphrase: 'Test SDF Network ; September 2015',
    horizonUrl: 'https://horizon.invalid',
    rpcUrl: 'https://rpc.invalid',
  }),
  getUsdcIssuer: () => 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
}))
jest.mock('../passkeySigner', () => ({ getFeePayerKeypair: () => { throw new Error('not used in these tests') } }))
jest.mock('../assistantAllowance', () => {
  const { Asset } = jest.requireActual('@stellar/stellar-sdk')
  return {
    USDC_UNITS: 10_000_000n,
    usdcTokenId: () =>
      new Asset('USDC', 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5').contractId('Test SDF Network ; September 2015'),
    unitsToUsdc: (u: bigint) => u.toString(),
    readAssistantAllowance: jest.fn(),
    drawFromAllowance: jest.fn(),
  }
})

import { Keypair } from '@stellar/stellar-sdk'

import {
  DEFAULT_LIMIT_USDC,
  checkPrice,
  entryFor,
  limitUnits,
  loadLimit,
  loadPaid,
  payPerUseAvailable,
  policyFor,
  recordPaid,
  saveLimit,
  whereOf,
  type PaidEntry,
} from '../payPerUse'
import { HEADER_PAYMENT_REQUIRED, encodeX402Header, type X402FetchResult } from '../x402'

const USDC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA'
const seller = Keypair.random().publicKey()
const WALLET = 'C' + 'A'.repeat(55)

function store(initial: Record<string, string> = {}) {
  const data = { ...initial }
  return { data, getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => { data[k] = v } }
}

const offer = (amount = '10000') => ({ scheme: 'exact', network: 'stellar:testnet', amount, asset: USDC, payTo: seller, maxTimeoutSeconds: 60 })
const reply = (status: number, headers: Record<string, string> = {}) => ({ status, headers: new Headers(headers) }) as unknown as Response

describe('the limit', () => {
  it('turns each choice into units', () => {
    expect(limitUnits('0.001')).toBe(10_000n)
    expect(limitUnits('0.01')).toBe(100_000n)
    expect(limitUnits('0.1')).toBe(1_000_000n)
  })

  it('accepts only the offered choices', () => {
    for (const bad of ['1', '100', '0.5', '', 'abc', '0.0100']) expect(limitUnits(bad)).toBeNull()
  })

  it('falls back to the default for a saved value that is not a choice', () => {
    expect(loadLimit(store())).toBe(DEFAULT_LIMIT_USDC)
    expect(loadLimit(store({ veil_x402_limit_usdc: '1000' }))).toBe(DEFAULT_LIMIT_USDC)
    expect(loadLimit(store({ veil_x402_limit_usdc: '0.1' }))).toBe('0.1')
  })

  it('does not save a value that is not a choice', () => {
    const s = store()
    saveLimit(s, '500')
    expect(s.data).toEqual({})
    saveLimit(s, '0.001')
    expect(s.data).toEqual({ veil_x402_limit_usdc: '0.001' })
  })

  it('builds the policy from the active network and USDC by contract id', () => {
    expect(policyFor('0.01')).toEqual({ network: 'stellar:testnet', asset: USDC, maxAmountUnits: 100_000n })
    // An unknown choice can never widen the limit.
    expect(policyFor('999').maxAmountUnits).toBe(100_000n)
  })
})

describe('where paying is switched on', () => {
  it('is on for testnet, and for mainnet only with the flag', () => {
    expect(payPerUseAvailable('testnet', undefined)).toBe(true)
    expect(payPerUseAvailable('mainnet', undefined)).toBe(false)
    expect(payPerUseAvailable('mainnet', '0')).toBe(false)
    expect(payPerUseAvailable('mainnet', 'true')).toBe(false)
    expect(payPerUseAvailable('mainnet', '1')).toBe(true)
  })
})

describe('checkPrice', () => {
  it('reports an address that does not ask for payment', async () => {
    const f = jest.fn(async () => reply(200)) as unknown as typeof fetch
    expect(await checkPrice('https://api.example/free', '0.01', f)).toEqual({ kind: 'free', status: 200 })
  })

  it('reports the price when it is inside the limit', async () => {
    const header = encodeX402Header({ x402Version: 2, resource: { url: 'x', description: 'Weather' }, accepts: [offer()] })
    const f = jest.fn(async () => reply(402, { [HEADER_PAYMENT_REQUIRED]: header })) as unknown as typeof fetch
    expect(await checkPrice('https://api.example/paid', '0.01', f)).toEqual({ kind: 'priced', offer: offer(), description: 'Weather' })
  })

  it('says why it will not pay, without throwing, when the price is over the limit', async () => {
    const header = encodeX402Header({ x402Version: 2, accepts: [offer('5000000')] })
    const f = jest.fn(async () => reply(402, { [HEADER_PAYMENT_REQUIRED]: header })) as unknown as typeof fetch
    const got = await checkPrice('https://api.example/paid', '0.01', f)
    expect(got.kind).toBe('refused')
    expect((got as { message: string }).message).toMatch(/more than your limit/)
  })

  it('sends no cookies when asking', async () => {
    const f = jest.fn(async () => reply(200)) as unknown as typeof fetch
    await checkPrice('https://api.example/x', '0.01', f)
    expect((f as unknown as jest.Mock).mock.calls[0][1]).toEqual({ credentials: 'omit', redirect: 'error' })
  })

  it('refuses an address that is not https before asking', async () => {
    const f = jest.fn() as unknown as typeof fetch
    await expect(checkPrice('http://api.example/x', '0.01', f)).rejects.toThrow(/https/)
    expect(f).not.toHaveBeenCalled()
  })
})

describe('the record of what was paid', () => {
  const paidResult = (status: number, settlement: unknown): X402FetchResult =>
    ({ response: { status } as Response, paid: { offer: offer(), settlement } }) as unknown as X402FetchResult

  it('keeps host and path only, never the query string', () => {
    expect(whereOf('https://api.example/weather?city=Lagos&key=secret')).toBe('api.example/weather')
    expect(whereOf('nonsense')).toBe('unknown address')
  })

  it('records a confirmed payment with its full transaction hash', () => {
    const tx = 'ab'.repeat(32)
    expect(entryFor('https://api.example/w?x=1', paidResult(200, { success: true, transaction: tx }), 1000)).toEqual({
      at: 1000,
      where: 'api.example/w',
      amountUnits: '10000',
      payTo: seller,
      transaction: tx,
      confirmed: true,
    })
  })

  it('marks a payment as not confirmed when there is no receipt, a failed receipt, or a non-200 answer', () => {
    expect(entryFor('https://a.example/', paidResult(200, null), 1)!.confirmed).toBe(false)
    expect(entryFor('https://a.example/', paidResult(200, { success: false }), 1)!.confirmed).toBe(false)
    expect(entryFor('https://a.example/', paidResult(402, { success: true, transaction: 'x' }), 1)!.confirmed).toBe(false)
  })

  it('records nothing when nothing was paid', () => {
    expect(entryFor('https://a.example/', { response: { status: 200 } as Response, paid: null }, 1)).toBeNull()
  })

  it('stores newest first, per wallet, capped at 50', () => {
    const s = store()
    const entry = (at: number): PaidEntry => ({ at, where: 'a.example/', amountUnits: '10000', payTo: seller, transaction: null, confirmed: true })
    for (let i = 1; i <= 55; i++) recordPaid(s, WALLET, entry(i))
    const list = loadPaid(s, WALLET)
    expect(list).toHaveLength(50)
    expect(list[0].at).toBe(55)
    expect(loadPaid(s, 'C' + 'B'.repeat(55))).toEqual([])
  })

  it('drops stored rows that are not payments', () => {
    const s = store({ [`veil_x402_paid:${WALLET}`]: JSON.stringify([{ at: 'x' }, null, { at: 1, where: 'a', amountUnits: '-5', payTo: 'p', transaction: null, confirmed: true }]) })
    expect(loadPaid(s, WALLET)).toEqual([])
    expect(loadPaid(store({ [`veil_x402_paid:${WALLET}`]: 'not json' }), WALLET)).toEqual([])
  })

  it('a full browser store does not turn a made payment into an error', () => {
    const s = { getItem: () => null, setItem: () => { throw new Error('quota') } }
    expect(() => recordPaid(s, WALLET, { at: 1, where: 'a', amountUnits: '1', payTo: seller, transaction: null, confirmed: true })).not.toThrow()
  })
})
