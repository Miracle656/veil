/**
 * @jest-environment node
 *
 * The browser half of #971: every arbitrary-domain SEP-1 read goes to the
 * wallet's own /api/toml, never straight to the domain.
 */

jest.mock('../network', () => ({
  getNetwork: jest.fn(() => ({
    name: 'mainnet',
    displayName: 'Stellar Mainnet',
    networkPassphrase: 'Public Global Network',
    horizonUrl: 'https://horizon.stellar.org',
    rpcUrl: 'https://example.test/rpc',
    factoryContractId: 'CMAINNETFACTORY',
    friendbotUrl: null,
  })),
}))

import { fetchAnchorToml } from '../anchorDirectory'
import { discoverAnchorInfo } from '../sep24'
import { fetchStellarToml, resolveStellarToml, StellarTomlError, toTomlDomain } from '../stellarToml'
import { resolveAnchorAssets } from '../trustlines'

const ANCHOR_TOML = [
  'TRANSFER_SERVER_SEP0024 = "https://anchor.example.org/sep24"',
  'WEB_AUTH_ENDPOINT = "https://anchor.example.org/auth"',
  'NETWORK_PASSPHRASE = "Public Global Network"',
  '',
  '[[CURRENCIES]]',
  'code = "USDC"',
  'issuer = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN"',
].join('\n')

function proxyFetch(body = ANCHOR_TOML) {
  return jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (!url.startsWith('/api/toml?')) throw new Error(`unexpected direct fetch: ${url}`)
    return { ok: true, status: 200, text: async () => body } as Response
  })
}

describe('toTomlDomain', () => {
  it('reduces typed input to a bare hostname', () => {
    expect(toTomlDomain('  HTTPS://Anchor.Example.org:443/path?q#x ')).toBe('anchor.example.org')
    expect(toTomlDomain('anchor.example.org.')).toBe('anchor.example.org')
  })
})

describe('fetchStellarToml', () => {
  it('asks the same-origin route, naming only the domain', async () => {
    const fetchFn = proxyFetch()
    await fetchStellarToml('https://Anchor.example.org/', fetchFn as unknown as typeof fetch)
    expect(fetchFn).toHaveBeenCalledWith('/api/toml?domain=anchor.example.org', expect.anything())
  })

  it('surfaces the route error code and status', async () => {
    const fetchFn = jest.fn(async () => ({
      ok: false,
      status: 403,
      json: async () => ({ error: 'forbidden_address' }),
    })) as unknown as typeof fetch
    await expect(fetchStellarToml('rebind.example.org', fetchFn)).rejects.toEqual(
      expect.objectContaining({ code: 'forbidden_address', status: 403 }),
    )
    await expect(fetchStellarToml('rebind.example.org', fetchFn)).rejects.toBeInstanceOf(StellarTomlError)
  })

  it('parses CURRENCIES tables', async () => {
    const toml = await resolveStellarToml<{ CURRENCIES: Array<{ code: string }> }>(
      'anchor.example.org',
      proxyFetch() as unknown as typeof fetch,
    )
    expect(toml.CURRENCIES[0].code).toBe('USDC')
  })
})

describe('callers read SEP-1 through /api/toml', () => {
  const realFetch = global.fetch
  afterEach(() => {
    global.fetch = realFetch
  })

  it('SEP-24 anchor discovery', async () => {
    const fetchFn = proxyFetch()
    global.fetch = fetchFn as unknown as typeof fetch
    await expect(discoverAnchorInfo('anchor.example.org')).resolves.toMatchObject({
      transferServerUrl: 'https://anchor.example.org/sep24',
    })
    expect(fetchFn).toHaveBeenCalledTimes(1)
  })

  it('anchor directory lookup', async () => {
    const fetchFn = proxyFetch()
    const info = await fetchAnchorToml('anchor.example.org', fetchFn as unknown as typeof fetch)
    expect(info.homeDomain).toBe('anchor.example.org')
    expect(fetchFn).toHaveBeenCalledTimes(1)
  })

  it('add asset by domain', async () => {
    const fetchFn = proxyFetch()
    global.fetch = fetchFn as unknown as typeof fetch
    await expect(resolveAnchorAssets('anchor.example.org')).resolves.toEqual([
      { code: 'USDC', issuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN' },
    ])
    expect(fetchFn).toHaveBeenCalledTimes(1)
  })
})
