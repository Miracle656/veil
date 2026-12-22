import { forwardedHeaders, proxiedPath } from '../wraithProxy'

describe('proxiedPath', () => {
  it('carries the paths the wallet calls', () => {
    expect(proxiedPath(['fees'])).toBe('/fees')
    expect(proxiedPath(['ngn', 'onramp', 'rate'])).toBe('/ngn/onramp/rate')
    expect(proxiedPath(['offramp', 'orders', 'abc'])).toBe('/offramp/orders/abc')
    expect(proxiedPath(['transfers', 'incoming', 'GABC'])).toBe('/transfers/incoming/GABC')
    expect(proxiedPath(['discord', 'link'])).toBe('/discord/link')
    // The Android app's activity feed.
    expect(proxiedPath(['accounts', 'GABC', 'transfers'])).toBe('/accounts/GABC/transfers')
  })

  it('refuses the operator and webhook routes', () => {
    // The backend gates these itself; this site must still not be a second way in.
    expect(proxiedPath(['ops', 'push'])).toBeNull()
    expect(proxiedPath(['ops', 'failures'])).toBeNull()
    expect(proxiedPath(['webhooks', 'linq'])).toBeNull()
    expect(proxiedPath(['discord', 'interactions'])).toBeNull()
    expect(proxiedPath(['graphql'])).toBeNull()
    expect(proxiedPath(['status'])).toBeNull()
  })

  it('does not match on a shared beginning', () => {
    expect(proxiedPath(['feesomething'])).toBeNull()
    expect(proxiedPath(['ngnx', 'bills'])).toBeNull()
  })

  it('refuses segments that could resolve somewhere else', () => {
    expect(proxiedPath([])).toBeNull()
    expect(proxiedPath(['ngn', '..', 'ops', 'push'])).toBeNull()
    expect(proxiedPath(['ngn', '.', 'bills'])).toBeNull()
    expect(proxiedPath(['ngn', ''])).toBeNull()
    expect(proxiedPath(['ngn', '%2e%2e%2fops'])).toBeNull()
    expect(proxiedPath(['ngn', 'a/b'])).toBeNull()
    expect(proxiedPath(['ngn', 'a?x=1'])).toBeNull()
  })
})

describe('forwardedHeaders', () => {
  it('passes on what the backend needs and nothing else', () => {
    const out = forwardedHeaders(
      new Headers({
        'content-type': 'application/json',
        'x-network': 'mainnet',
        authorization: 'Bearer token-for-an-order',
        cookie: 'session=should-not-leave',
        'x-vercel-id': 'abc',
        host: 'app.useveilapp.xyz',
      }),
    )
    expect(out.get('content-type')).toBe('application/json')
    expect(out.get('x-network')).toBe('mainnet')
    expect(out.get('authorization')).toBe('Bearer token-for-an-order')
    expect(out.get('cookie')).toBeNull()
    expect(out.get('x-vercel-id')).toBeNull()
    expect(out.get('host')).toBeNull()
  })

  it("names the browser's address, not the hops after it", () => {
    const out = forwardedHeaders(new Headers({ 'x-forwarded-for': '102.89.1.2, 76.76.21.21' }))
    expect(out.get('x-forwarded-for')).toBe('102.89.1.2')
  })
})
