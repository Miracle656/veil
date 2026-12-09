/**
 * Which way the wallet reaches the backend. The module reads its address at
 * import, so each case sets the environment and loads a fresh copy.
 */
const DIRECT = 'https://backend.example.test'

function load() {
  let mod!: typeof import('../wraithBase')
  jest.isolateModules(() => {
    mod = require('../wraithBase')
  })
  mod._resetWraithRouteForTests()
  return mod
}

describe('wraithBase', () => {
  const realFetch = global.fetch

  beforeEach(() => {
    process.env.NEXT_PUBLIC_WRAITH_URL = DIRECT
    window.sessionStorage.clear()
    // The module starts deciding when it loads; give that a fetch that never
    // settles so each test controls the decision itself.
    global.fetch = jest.fn(() => new Promise(() => {})) as unknown as typeof fetch
  })

  afterEach(() => {
    global.fetch = realFetch
    delete process.env.NEXT_PUBLIC_WRAITH_URL
  })

  it('goes direct when the backend answers, even with an error status', async () => {
    const { wraithBase, wraithReady } = load()
    await wraithReady(jest.fn().mockResolvedValue({ ok: false, status: 503 }) as unknown as typeof fetch)
    expect(wraithBase()).toBe(DIRECT)
  })

  it('goes through this site when the backend cannot be reached', async () => {
    const { wraithBase, wraithReady, WRAITH_PROXY_PATH } = load()
    await wraithReady(jest.fn().mockRejectedValue(new TypeError('Failed to fetch')) as unknown as typeof fetch)
    expect(wraithBase()).toBe(WRAITH_PROXY_PATH)
  })

  it('goes through this site when the connection hangs', async () => {
    jest.useFakeTimers()
    try {
      const { wraithBase, wraithReady, WRAITH_PROXY_PATH } = load()
      // Hangs until aborted, the way the unreachable host behaves.
      const hanging = jest.fn(
        (_url: string, init?: RequestInit) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
          }),
      ) as unknown as typeof fetch
      const ready = wraithReady(hanging)
      await jest.advanceTimersByTimeAsync(4_000)
      await ready
      expect(wraithBase()).toBe(WRAITH_PROXY_PATH)
    } finally {
      jest.useRealTimers()
    }
  })

  it('checks once, however many callers ask', async () => {
    const { wraithReady } = load()
    const probe = jest.fn().mockResolvedValue({ ok: true, status: 200 }) as unknown as typeof fetch
    await Promise.all([wraithReady(probe), wraithReady(probe), wraithReady(probe)])
    expect(probe).toHaveBeenCalledTimes(1)
  })

  it('remembers the answer for the next page', async () => {
    const first = load()
    await first.wraithReady(jest.fn().mockRejectedValue(new TypeError('Failed to fetch')) as unknown as typeof fetch)

    const second = load()
    const probe = jest.fn() as unknown as typeof fetch
    await second.wraithReady(probe)
    expect(probe).not.toHaveBeenCalled()
    expect(second.wraithBase()).toBe(second.WRAITH_PROXY_PATH)
  })

  it('is empty when no backend is configured', async () => {
    delete process.env.NEXT_PUBLIC_WRAITH_URL
    const { wraithBase, wraithReady } = load()
    await wraithReady()
    expect(wraithBase()).toBe('')
  })
})
