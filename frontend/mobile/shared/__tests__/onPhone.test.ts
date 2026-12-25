import { deviceStore } from '../lib/deviceStore';
import { VEIL_SERVER, fetch, localStorage, window } from '../lib/onPhone';

describe('the storage of the shared code', () => {
  afterEach(() => jest.restoreAllMocks());

  it('keeps, gives back, lists and forgets, as a browser does', () => {
    localStorage.setItem('a', '1');
    window.localStorage.setItem('b', '2');
    expect(localStorage.getItem('a')).toBe('1');
    expect(localStorage.getItem('nothing')).toBeNull();
    expect(Object.keys(localStorage)).toEqual(['a', 'b']);
    localStorage.removeItem('a');
    expect(Object.keys(localStorage)).toEqual(['b']);
  });

  it('says so when the phone does not write: the shared code asks before it sends', () => {
    jest.spyOn(deviceStore, 'set').mockImplementation(() => {
      throw new Error('disk full');
    });
    expect(() => localStorage.setItem('a', '1')).toThrow('disk full');
  });

  it('is not put where other code finds it', () => {
    expect((globalThis as { localStorage?: unknown }).localStorage).toBeUndefined();
  });
});

describe('the server', () => {
  const asked: [unknown, RequestInit | undefined][] = [];
  const real = globalThis.fetch;
  let answersFrom: string | null = null;
  beforeEach(() => {
    asked.length = 0;
    answersFrom = null;
    globalThis.fetch = jest.fn(async (url: unknown, init?: RequestInit) => {
      asked.push([url, init]);
      return { ok: true, url: answersFrom ?? String(url) } as Response;
    }) as unknown as typeof globalThis.fetch;
  });
  afterEach(() => {
    globalThis.fetch = real;
  });

  it('is Veil’s own for "/api/…", and any other address stays as it is', async () => {
    await fetch('/api/v2/relay', { method: 'GET', cache: 'no-store' });
    await fetch('https://horizon-testnet.stellar.org/ledgers');
    expect(asked).toEqual([
      [`${VEIL_SERVER}/api/v2/relay`, { method: 'GET' }],
      ['https://horizon-testnet.stellar.org/ledgers', undefined],
    ]);
  });

  it('gives no answer from an address it was sent on to, when that was not wanted', async () => {
    answersFrom = 'https://elsewhere.example/shop';
    await expect(fetch('/api/x402/shop?to=G', { redirect: 'error' })).rejects.toThrow('sent Veil on to another one');
    await expect(fetch('/api/x402/shop?to=G')).resolves.toMatchObject({ ok: true });
  });
});
