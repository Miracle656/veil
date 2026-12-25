/**
 * @jest-environment node
 *
 * The /api/toml route (#971) fetches a URL derived from untrusted input inside
 * the deploy environment, so these pin the SSRF boundary: what a `domain` may
 * be, which resolved addresses are refused, the body cap, the redirect rules,
 * and that errors never echo anything from upstream.
 */

import type { LookupAddress } from 'dns'

import {
  MAX_TOML_BYTES,
  TOML_CACHE_TTL_MS,
  fetchStellarTomlText,
  isPublicAddress,
  publicOnlyLookup,
  serveStellarToml,
  validateTomlDomain,
  type TomlFetcher,
  type TomlFetchResult,
} from '../stellarTomlProxy'

const TOML = 'FEDERATION_SERVER="https://anchor.example.org/federation"\n'

function route(domain: string): string {
  return `https://wallet.test/api/toml?domain=${encodeURIComponent(domain)}`
}

function okFetcher(body = TOML): jest.MockedFunction<TomlFetcher> {
  return jest.fn<Promise<TomlFetchResult>, Parameters<TomlFetcher>>(async () => ({ status: 200, body }))
}

describe('validateTomlDomain', () => {
  it('accepts a bare public hostname, lower-cased', () => {
    expect(validateTomlDomain('Circle.com')).toBe('circle.com')
    expect(validateTomlDomain('testanchor.stellar.org')).toBe('testanchor.stellar.org')
    expect(validateTomlDomain('xn--bcher-kva.example.org')).toBe('xn--bcher-kva.example.org')
  })

  it.each([
    ['a scheme', 'https://circle.com'],
    ['a path', 'circle.com/.well-known/stellar.toml'],
    ['a port', 'circle.com:8443'],
    ['userinfo', 'user@circle.com'],
    ['a query', 'circle.com?x=1'],
    ['an IPv4 literal', '169.254.169.254'],
    ['an IPv4 shorthand', '127.1'],
    ['a hex IPv4 label', '0x7f.0x1'],
    ['an IPv6 literal', '[::1]'],
    ['a bare IPv6 literal', '::1'],
    ['a single label', 'localhost'],
    ['a localhost subdomain', 'metadata.localhost'],
    ['an internal name', 'metadata.google.internal'],
    ['whitespace', ' circle.com'],
    ['an empty string', ''],
    ['a leading hyphen label', '-bad.example.org'],
    ['an over-long label', `${'a'.repeat(64)}.com`],
  ])('refuses %s', (_label, input) => {
    expect(validateTomlDomain(input)).toBeNull()
  })
})

describe('isPublicAddress', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '::1',
    '::',
    'fe80::1',
    'fd00::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:a9fe:a9fe',
    '64:ff9b::a9fe:a9fe',
    '2002:a00:1::',
    'not-an-ip',
  ])('refuses %s', address => {
    expect(isPublicAddress(address)).toBe(false)
  })

  it.each(['104.18.30.12', '8.8.8.8', '2606:4700::6810:1e0c', '::ffff:8.8.8.8'])('allows %s', address => {
    expect(isPublicAddress(address)).toBe(true)
  })
})

describe('publicOnlyLookup', () => {
  function resolver(addresses: LookupAddress[]) {
    return ((_host: string, _opts: unknown, cb: (err: null, a: LookupAddress[]) => void) =>
      cb(null, addresses)) as never
  }

  it('refuses a host that resolves to the metadata service', done => {
    publicOnlyLookup('rebind.example.org', {}, (err) => {
      expect(err?.code).toBe('forbidden_address')
      done()
    }, resolver([{ address: '169.254.169.254', family: 4 }]))
  })

  it('refuses when any one of several answers is private', done => {
    publicOnlyLookup('mixed.example.org', { all: true }, (err) => {
      expect(err?.code).toBe('forbidden_address')
      done()
    }, resolver([
      { address: '104.18.30.12', family: 4 },
      { address: '10.0.0.5', family: 4 },
    ]))
  })

  it('passes public answers through in either callback shape', done => {
    publicOnlyLookup('circle.com', {}, (err, address, family) => {
      expect(err).toBeNull()
      expect(address).toBe('104.18.30.12')
      expect(family).toBe(4)
      done()
    }, resolver([{ address: '104.18.30.12', family: 4 }]))
  })
})

describe('fetchStellarTomlText', () => {
  it('rejects a body over the SEP-1 size cap', async () => {
    await expect(fetchStellarTomlText('big.example.org', okFetcher('x'.repeat(MAX_TOML_BYTES + 1))))
      .rejects.toMatchObject({ code: 'too_large' })
  })

  it('follows a redirect only to the same SEP-1 path on another valid host', async () => {
    const fetcher: jest.MockedFunction<TomlFetcher> = jest.fn<Promise<TomlFetchResult>, Parameters<TomlFetcher>>(async (host: string) =>
      host === 'stellar.org'
        ? { status: 301, location: 'https://www.stellar.org/.well-known/stellar.toml' }
        : { status: 200, body: TOML })
    await expect(fetchStellarTomlText('stellar.org', fetcher)).resolves.toBe(TOML)
    expect(fetcher.mock.calls.map(([host]) => host)).toEqual(['stellar.org', 'www.stellar.org'])
  })

  it.each([
    ['an IP literal', 'https://169.254.169.254/.well-known/stellar.toml'],
    ['plain http', 'http://www.stellar.org/.well-known/stellar.toml'],
    ['another path', 'https://www.stellar.org/latest/meta-data'],
    ['a port', 'https://www.stellar.org:8080/.well-known/stellar.toml'],
    ['userinfo', 'https://a:b@www.stellar.org/.well-known/stellar.toml'],
  ])('refuses a redirect to %s', async (_label, location) => {
    const fetcher: jest.MockedFunction<TomlFetcher> = jest.fn<Promise<TomlFetchResult>, Parameters<TomlFetcher>>(async () => ({ status: 302, location }))
    await expect(fetchStellarTomlText('stellar.org', fetcher)).rejects.toMatchObject({ code: 'upstream_error' })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('gives up after a short redirect chain', async () => {
    const fetcher: jest.MockedFunction<TomlFetcher> = jest.fn<Promise<TomlFetchResult>, Parameters<TomlFetcher>>(async () => ({
      status: 302,
      location: 'https://loop.example.org/.well-known/stellar.toml',
    }))
    await expect(fetchStellarTomlText('loop.example.org', fetcher)).rejects.toMatchObject({ code: 'upstream_error' })
    expect(fetcher).toHaveBeenCalledTimes(4)
  })
})

describe('serveStellarToml', () => {
  it('serves the toml as inert text', async () => {
    const fetcher = okFetcher()
    const res = await serveStellarToml(route('anchor.example.org'), { fetcher, cache: new Map() })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(await res.text()).toBe(TOML)
    expect(fetcher).toHaveBeenCalledWith('anchor.example.org', expect.anything())
  })

  it.each([
    ['path-bearing', 'circle.com/../../latest/meta-data'],
    ['scheme-bearing', 'https://circle.com'],
    ['private-IP', '10.0.0.1'],
    ['metadata-IP', '169.254.169.254'],
    ['port-bearing', 'circle.com:22'],
    ['missing', ''],
  ])('refuses a %s domain without any network request', async (_label, domain) => {
    const fetcher = okFetcher()
    const res = await serveStellarToml(route(domain), { fetcher, cache: new Map() })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'invalid_domain' })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('refuses a repeated domain parameter', async () => {
    const fetcher = okFetcher()
    const res = await serveStellarToml('https://wallet.test/api/toml?domain=circle.com&domain=10.0.0.1', {
      fetcher,
      cache: new Map(),
    })
    expect(res.status).toBe(400)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('refuses a hostname that resolves to private address space', async () => {
    const { TomlFetchError } = jest.requireActual('../stellarTomlProxy')
    const fetcher: TomlFetcher = async () => {
      throw new TomlFetchError('forbidden_address')
    }
    const res = await serveStellarToml(route('rebind.example.org'), { fetcher, cache: new Map() })
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'forbidden_address' })
  })

  it('returns a stable error shape and never echoes upstream text or URLs', async () => {
    const fetcher: TomlFetcher = async () => {
      throw new Error('connect ECONNREFUSED https://secret-rpc.internal.example/?key=abc')
    }
    const res = await serveStellarToml(route('down.example.org'), { fetcher, cache: new Map() })
    expect(res.status).toBe(502)
    const text = await res.text()
    expect(JSON.parse(text)).toEqual({ error: 'unreachable' })
    expect(text).not.toMatch(/secret|ECONNREFUSED|https?:/)
  })

  it('maps an upstream 404 to not_found and other statuses to upstream_error', async () => {
    const cache = new Map()
    const missing = await serveStellarToml(route('nofile.example.org'), {
      fetcher: async () => ({ status: 404 }),
      cache,
    })
    expect(missing.status).toBe(404)
    expect(await missing.json()).toEqual({ error: 'not_found' })
    const broken = await serveStellarToml(route('broken.example.org'), {
      fetcher: async () => ({ status: 500 }),
      cache,
    })
    expect(broken.status).toBe(502)
    expect(await broken.json()).toEqual({ error: 'upstream_error' })
  })

  it('caches per domain for a day', async () => {
    let now = 1_000_000
    const fetcher = okFetcher()
    const deps = { fetcher, cache: new Map(), now: () => now }
    await serveStellarToml(route('anchor.example.org'), deps)
    await serveStellarToml(route('ANCHOR.example.org'), deps)
    expect(fetcher).toHaveBeenCalledTimes(1)
    await serveStellarToml(route('other.example.org'), deps)
    expect(fetcher).toHaveBeenCalledTimes(2)
    now += TOML_CACHE_TTL_MS + 1
    await serveStellarToml(route('anchor.example.org'), deps)
    expect(fetcher).toHaveBeenCalledTimes(3)
  })
})
