/**
 * Which way the app reaches the backend: directly, or through the web wallet
 * when the backend's host cannot be reached from this network.
 */
import {
  _resetWraithRouteForTests,
  routedWraithUrl,
  wraithBase,
  wraithReady,
} from '../wraithBase';

const DIRECT = 'https://backend.example.test';
const FALLBACK = 'https://app.useveilapp.xyz/api/wraith';

const answers = () => jest.fn().mockResolvedValue({ ok: true, status: 200 }) as unknown as typeof fetch;
const unreachable = () =>
  jest.fn().mockRejectedValue(new TypeError('Network request failed')) as unknown as typeof fetch;

describe('wraithBase', () => {
  beforeEach(() => {
    process.env['EXPO_PUBLIC_WRAITH_URL'] = `${DIRECT}/`;
    delete process.env['EXPO_PUBLIC_WRAITH_FALLBACK_URL'];
    _resetWraithRouteForTests();
  });

  afterEach(() => {
    jest.useRealTimers();
    delete process.env['EXPO_PUBLIC_WRAITH_URL'];
  });

  it('goes direct when the backend answers, even with an error status', async () => {
    await wraithReady(jest.fn().mockResolvedValue({ ok: false, status: 503 }) as unknown as typeof fetch);
    expect(wraithBase()).toBe(DIRECT);
  });

  it('goes through the web wallet when the backend cannot be reached', async () => {
    await wraithReady(unreachable());
    expect(wraithBase()).toBe(FALLBACK);
  });

  it('goes through the web wallet when the connection hangs', async () => {
    jest.useFakeTimers();
    // Hangs until aborted, the way the unreachable host behaves.
    const hanging = jest.fn(
      (_url: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    ) as unknown as typeof fetch;
    const ready = wraithReady(hanging);
    await jest.advanceTimersByTimeAsync(4_000);
    await ready;
    expect(wraithBase()).toBe(FALLBACK);
  });

  it('checks once, however many callers ask', async () => {
    const probe = answers();
    await Promise.all([wraithReady(probe), wraithReady(probe), wraithReady(probe)]);
    await wraithReady(probe);
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('checks again once the answer is stale, so a change of network is noticed', async () => {
    jest.useFakeTimers();
    await wraithReady(unreachable());
    expect(wraithBase()).toBe(FALLBACK);

    jest.setSystemTime(Date.now() + 11 * 60_000);
    await wraithReady(answers());
    expect(wraithBase()).toBe(DIRECT);
  });

  it('uses the fallback address a build sets', async () => {
    process.env['EXPO_PUBLIC_WRAITH_FALLBACK_URL'] = 'https://other.example.test/api/wraith/';
    await wraithReady(unreachable());
    expect(wraithBase()).toBe('https://other.example.test/api/wraith');
  });

  it('is empty when no backend is configured', async () => {
    delete process.env['EXPO_PUBLIC_WRAITH_URL'];
    const probe = answers();
    await wraithReady(probe);
    expect(probe).not.toHaveBeenCalled();
    expect(wraithBase()).toBe('');
  });

  it('leaves an address other than the configured backend alone', async () => {
    await wraithReady(unreachable());
    expect(await routedWraithUrl('https://some-test-server.example/')).toBe('https://some-test-server.example');
    expect(await routedWraithUrl(DIRECT)).toBe(FALLBACK);
  });
});
