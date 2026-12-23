/**
 * @jest-environment node
 */

/**
 * What the service worker may keep (next.config.js). next-pwa is replaced by a
 * stub that keeps the options it is given; its default rules are the real ones.
 */

type Rule = {
  urlPattern: RegExp | string | ((context: { url: URL }) => boolean)
  handler: string
  method?: string
  options?: Record<string, unknown>
}

const mockGiven: { runtimeCaching?: Rule[] } = {}
jest.mock('next-pwa', () => (options: { runtimeCaching: Rule[] }) => {
  mockGiven.runtimeCaching = options.runtimeCaching
  return (config: unknown) => config
})

const SITE = 'https://app.useveilapp.xyz'

/** The rule that decides a GET for `path`: the first that matches, as in Workbox. */
function ruleFor(path: string): Rule | undefined {
  const url = new URL(path, SITE)
  return mockGiven.runtimeCaching?.find(({ urlPattern, method = 'GET' }) => {
    if (method !== 'GET') return false
    if (typeof urlPattern === 'function') return urlPattern({ url })
    return typeof urlPattern === 'string' ? urlPattern === url.href : urlPattern.test(url.href)
  })
}

describe("the service worker's rules", () => {
  beforeAll(() => {
    // The default rules ask where the service worker runs.
    Object.assign(globalThis, { self: { origin: SITE } })
    jest.requireActual('../../next.config.js')
  })
  afterAll(() => {
    delete (globalThis as { self?: unknown }).self
  })

  // Breaks: yesterday's answer says Veil delivers, and a person burns USDC that Veil cannot deliver today.
  it.each(['/api/cctp/deliver', '/api/cctp/deliver?network=mainnet'])('never answer %s from the cache', (path) => {
    const rule = ruleFor(path)
    expect(rule?.handler).toBe('NetworkOnly')
    // next-pwa adds the offline page's plugin to each rule's options, and stops the build without them.
    expect(rule?.options).toBeDefined()
  })

  it('leave the other routes as they were', () => {
    expect(ruleFor('/api/rates')).toMatchObject({ handler: 'NetworkFirst', options: { cacheName: 'apis' } })
  })
})
