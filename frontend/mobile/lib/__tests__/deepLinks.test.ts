import { Keypair } from '@stellar/stellar-sdk';

import {
  FALLBACK_ROUTE,
  MAX_DEEP_LINK_LENGTH,
  carried,
  inLink,
  resolveDeepLink,
} from '../deepLinks';
import { resolveRequestedAsset } from '../requestedAsset';

const DESTINATION = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
// A well-formed account that holds no registered asset: the resolver must say
// so rather than guess from the code (#704).
const UNKNOWN_ISSUER = 'GB6KGMCJWSWVNWAJI63R2766NDHYQF2KPW3KA7CM4GVXVICLBADECCFN';

describe('resolveDeepLink — veil:// custom scheme', () => {
  it('routes a bare screen link', () => {
    expect(resolveDeepLink('veil://receive')).toBe('/receive');
  });

  it('forwards known query parameters', () => {
    expect(resolveDeepLink(`veil://pay?to=${DESTINATION}&amount=10`)).toBe(
      `/pay?to=${DESTINATION}&amount=10`,
    );
  });

  it.each(['perps', 'yield', 'agent-limits', 'pools'])('opens the card on Home for %s, and carries nothing along', (tool) => {
    expect(resolveDeepLink(`veil://${tool}`)).toBe(`/dashboard?tool=${tool}`);
    expect(resolveDeepLink(`https://app.useveilapp.xyz/${tool}/?amount=5&tool=other`)).toBe(`/dashboard?tool=${tool}`);
  });

  it('accepts the host-less form', () => {
    expect(resolveDeepLink('veil:send')).toBe('/send');
  });

  it('tolerates a trailing slash and mixed case', () => {
    expect(resolveDeepLink('veil://Receive/')).toBe('/receive');
  });

  it('drops the fragment', () => {
    expect(resolveDeepLink('veil://send?amount=5#top')).toBe('/send?amount=5');
  });

  it('sends an unknown screen to the fallback route', () => {
    expect(resolveDeepLink('veil://settings/admin')).toBe(FALLBACK_ROUTE);
  });

  it('sends the scheme root to the fallback route', () => {
    expect(resolveDeepLink('veil://')).toBe(FALLBACK_ROUTE);
  });
});

describe('resolveDeepLink — read-only launcher destinations', () => {
  it('opens the dashboard', () => {
    expect(resolveDeepLink('veil://dashboard')).toBe('/dashboard');
  });

  it('opens the XLM token page, keeping the asset code upper-case', () => {
    // Paths are lowercased before lookup; the token screen's id is not.
    expect(resolveDeepLink('veil://token/XLM')).toBe('/token/XLM');
    expect(resolveDeepLink('veil://token/xlm')).toBe('/token/XLM');
  });

  it('exposes no other token page', () => {
    expect(resolveDeepLink('veil://token/USDC')).toBe(FALLBACK_ROUTE);
  });

  it('forwards no parameters to either', () => {
    expect(resolveDeepLink(`veil://dashboard?to=${DESTINATION}&amount=10`)).toBe('/dashboard');
    expect(resolveDeepLink('veil://token/XLM?asset=USDC')).toBe('/token/XLM');
  });
});

describe('resolveDeepLink — universal / app links', () => {
  it('routes an associated-domain link', () => {
    expect(resolveDeepLink(`https://app.useveilapp.xyz/pay?to=${DESTINATION}`)).toBe(
      `/pay?to=${DESTINATION}`,
    );
  });

  it('ignores the port', () => {
    expect(resolveDeepLink('https://app.useveilapp.xyz:443/receive')).toBe('/receive');
  });

  it('matches the host case-insensitively', () => {
    expect(resolveDeepLink('https://APP.USEVEILAPP.XYZ/send')).toBe('/send');
  });

  it('rejects a foreign host', () => {
    expect(resolveDeepLink('https://evil.example/pay?to=ATTACKER')).toBe(FALLBACK_ROUTE);
  });

  it('rejects a look-alike subdomain', () => {
    expect(resolveDeepLink('https://app.useveilapp.xyz.evil.example/pay')).toBe(FALLBACK_ROUTE);
  });

  it('rejects userinfo smuggling', () => {
    expect(resolveDeepLink('https://app.useveilapp.xyz@evil.example/pay')).toBe(FALLBACK_ROUTE);
  });
});

describe('resolveDeepLink — SEP-7 payment requests', () => {
  it('maps SEP-7 fields onto the pay route and keeps the raw URI', () => {
    const uri = `web+stellar:pay?destination=${DESTINATION}&amount=12.5&asset_code=USDC`;
    const target = resolveDeepLink(uri);

    expect(target.startsWith('/pay?')).toBe(true);

    const query = new URLSearchParams(target.slice(target.indexOf('?') + 1));
    expect(query.get('to')).toBe(DESTINATION);
    expect(query.get('amount')).toBe('12.5');
    expect(query.get('asset')).toBe('USDC');
    expect(query.get('uri')).toBe(uri);
  });

  it('maps SEP-7 memo and memo_type (MEMO_ID) onto pay route (#704)', () => {
    const uri = `web+stellar:pay?destination=${DESTINATION}&amount=50&memo=987654321&memo_type=MEMO_ID`;
    const target = resolveDeepLink(uri);

    expect(target.startsWith('/pay?')).toBe(true);
    const query = new URLSearchParams(target.slice(target.indexOf('?') + 1));
    expect(query.get('to')).toBe(DESTINATION);
    expect(query.get('amount')).toBe('50');
    expect(query.get('memo')).toBe('987654321');
    expect(query.get('memo_type')).toBe('MEMO_ID');
  });

  it('forwards memo_type on /send route (#704)', () => {
    expect(
      resolveDeepLink(
        `veil://send?to=${DESTINATION}&amount=5&memo=12345&memo_type=MEMO_ID`,
      ),
    ).toBe(`/send?to=${DESTINATION}&amount=5&memo=12345&memo_type=MEMO_ID`);
  });

  it('carries asset_issuer alongside asset_code (#791)', () => {
    const issuer = 'GATISXX6BZ6NC7IKQBY37CJD4SOZL3CYZJWXEDG6JVIY4WBS6KXJHN6Q';
    const target = resolveDeepLink(
      `web+stellar:pay?destination=${DESTINATION}&asset_code=USDT0&asset_issuer=${issuer}`,
    );
    const query = new URLSearchParams(target.slice(target.indexOf('?') + 1));
    expect(query.get('asset')).toBe('USDT0');
    expect(query.get('issuer')).toBe(issuer);
  });

  it('forwards the raw URI even when no fields map', () => {
    expect(resolveDeepLink('web+stellar:pay')).toBe(
      `/pay?uri=${encodeURIComponent('web+stellar:pay')}`,
    );
  });

  it('rejects a non-pay SEP-7 operation', () => {
    expect(resolveDeepLink('web+stellar:tx?xdr=AAAA')).toBe(FALLBACK_ROUTE);
  });
});

describe('resolveDeepLink — paths handed over by expo-router', () => {
  it('accepts an already-stripped path', () => {
    expect(resolveDeepLink('/send?amount=3')).toBe('/send?amount=3');
  });

  it('resolves an alias', () => {
    expect(resolveDeepLink('/request?amount=3')).toBe('/receive?amount=3');
  });
});

describe('resolveDeepLink — hostile and malformed input', () => {
  it.each([
    ['empty string', ''],
    ['whitespace', '   '],
    ['no scheme', 'pay?to=GABC'],
    ['unknown scheme', 'javascript:alert(1)'],
    ['file scheme', 'file:///etc/passwd'],
  ])('sends %s to the fallback route', (_label, input) => {
    expect(resolveDeepLink(input)).toBe(FALLBACK_ROUTE);
  });

  it('rejects an over-long URL without parsing it', () => {
    const oversized = `veil://pay?to=${'G'.repeat(MAX_DEEP_LINK_LENGTH)}`;
    expect(resolveDeepLink(oversized)).toBe(FALLBACK_ROUTE);
  });

  it('drops parameters the target route does not accept', () => {
    expect(resolveDeepLink('veil://receive?amount=5&callback=https://evil.example')).toBe(
      '/receive?amount=5',
    );
  });

  it('keeps the first value of a repeated parameter', () => {
    expect(resolveDeepLink('veil://send?amount=1&amount=999')).toBe('/send?amount=1');
  });

  it('survives a malformed percent-escape', () => {
    expect(resolveDeepLink('veil://%E0%A4%A')).toBe(FALLBACK_ROUTE);
  });

  it('ignores a non-string input', () => {
    expect(resolveDeepLink(undefined as unknown as string)).toBe(FALLBACK_ROUTE);
  });
});

describe('resolveDeepLink — the Discord link', () => {
  it('opens the link screen with the code, from the web link and the app scheme', () => {
    expect(resolveDeepLink('https://app.useveilapp.xyz/link-discord?code=ABCD2345')).toBe(
      '/link-discord?code=ABCD2345',
    );
    expect(resolveDeepLink('veil://link-discord?code=ABCD2345')).toBe('/link-discord?code=ABCD2345');
  });

  it('forwards the code and nothing else', () => {
    expect(resolveDeepLink('veil://link-discord?code=ABCD2345&wallet=CEVIL&to=GEVIL')).toBe(
      '/link-discord?code=ABCD2345',
    );
  });

  it('is not opened from another site', () => {
    expect(resolveDeepLink('https://evil.example/link-discord?code=ABCD2345')).toBe(FALLBACK_ROUTE);
  });
});

describe('resolveDeepLink — cold start vs warm resume', () => {
  const links = [
    'veil://pay?to=' + DESTINATION,
    'https://app.useveilapp.xyz/receive',
    'web+stellar:pay?destination=' + DESTINATION,
    'veil://create-wallet',
  ];

  it.each(links)('resolves %s identically on both launch paths', (link) => {
    expect(resolveDeepLink(link, { initial: true })).toBe(
      resolveDeepLink(link, { initial: false }),
    );
  });
});

describe('resolveDeepLink — asset issuer and memo carrying (#704)', () => {
  // Asset resolution requires code + issuer (`lib/requestedAsset.ts`): these
  // tests prove the issuer survives the link so the resolver has both halves.
  it('carries asset and issuer through veil://pay', () => {
    const link = `veil://pay?to=${DESTINATION}&amount=50&asset=USDC&issuer=${ISSUER}&memo=inv-99`;
    expect(resolveDeepLink(link)).toBe(
      `/pay?to=${DESTINATION}&amount=50&asset=USDC&issuer=${ISSUER}&memo=inv-99`,
    );
  });

  it('carries asset and issuer through veil://send', () => {
    const link = `veil://send?to=${DESTINATION}&amount=10&asset=USDC&issuer=${ISSUER}&memo=rent`;
    expect(resolveDeepLink(link)).toBe(
      `/send?to=${DESTINATION}&amount=10&asset=USDC&issuer=${ISSUER}&memo=rent`,
    );
  });

  it('carries issuer through universal links', () => {
    const link = `https://app.useveilapp.xyz/pay?to=${DESTINATION}&asset=USDC&issuer=${ISSUER}`;
    expect(resolveDeepLink(link)).toBe(
      `/pay?to=${DESTINATION}&asset=USDC&issuer=${ISSUER}`,
    );
  });

  it('maps asset_issuer and memo from SEP-7 URIs onto the issuer param', () => {
    const uri = `web+stellar:pay?destination=${DESTINATION}&amount=25&asset_code=USDC&asset_issuer=${ISSUER}&memo=deposit-ref`;
    const target = resolveDeepLink(uri);

    expect(target.startsWith('/pay?')).toBe(true);
    const query = new URLSearchParams(target.slice(target.indexOf('?') + 1));
    expect(query.get('to')).toBe(DESTINATION);
    expect(query.get('amount')).toBe('25');
    expect(query.get('asset')).toBe('USDC');
    expect(query.get('issuer')).toBe(ISSUER);
    expect(query.get('memo')).toBe('deposit-ref');
    expect(query.get('uri')).toBe(uri);
  });

  it('a link naming an asset with an unknown issuer is refused by requestedAsset — not guessed (#704)', () => {
    // The deep link delivers code + issuer; `lib/requestedAsset.ts` refuses an
    // unknown issuer with the reason in words rather than picking a holding.
    // See `__tests__/requestedAsset.test.ts` for the full refusal matrix.
    const refused = resolveRequestedAsset('USDC', UNKNOWN_ISSUER, 'testnet', [
      { code: 'USDC', issuer: ISSUER },
    ]);
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.reason).toContain('Unregistered issuer');
      expect(refused.reason).toContain(UNKNOWN_ISSUER);
    }
    const bare = resolveRequestedAsset('USDC', undefined, 'testnet', [
      { code: 'USDC', issuer: ISSUER },
    ]);
    expect(bare.ok).toBe(false);
    if (!bare.ok) {
      expect(bare.reason).toContain('does not say who issued it');
    }
  });
});

describe('resolveDeepLink — memo-carrying SEP-7 URIs (#704)', () => {
  // A URI carrying a memo must deliver it to the pay route: exchange deposits
  // sent without their memo are typically lost.
  it('maps a memo from a SEP-7 URI onto /pay', () => {
    const uri = `web+stellar:pay?destination=${DESTINATION}&amount=25&memo=deposit-ref-42`;
    const target = resolveDeepLink(uri);

    expect(target.startsWith('/pay?')).toBe(true);
    const query = new URLSearchParams(target.slice(target.indexOf('?') + 1));
    expect(query.get('to')).toBe(DESTINATION);
    expect(query.get('amount')).toBe('25');
    expect(query.get('memo')).toBe('deposit-ref-42');
    expect(query.get('uri')).toBe(uri);
  });

  it('carries a memo on veil://pay and veil://send links', () => {
    expect(
      resolveDeepLink(`veil://pay?to=${DESTINATION}&amount=7.25&memo=invoice-7`),
    ).toBe(`/pay?to=${DESTINATION}&amount=7.25&memo=invoice-7`);
    expect(
      resolveDeepLink(`veil://send?to=${DESTINATION}&amount=9&memo=invoice-9`),
    ).toBe(`/send?to=${DESTINATION}&amount=9&memo=invoice-9`);
  });
});

describe('resolveDeepLink, a money link', () => {
  const SITE = 'https://app.useveilapp.xyz';
  const [REAL, TEST] = ['5v9cmkFT11VW1CFFTQmSmBDoR', '9hb49quAnHYENiZW69YDuPR65'];
  const keyOf = (route: string) => new URLSearchParams(route.split('?')[1]).get('k')!;
  const accountOf = (route: string) => Keypair.fromSecret(inLink(keyOf(route))!.secret).publicKey();

  it('opens with its network, and keeps the key and the note in memory', () => {
    const route = resolveDeepLink(`${SITE}/m#${REAL}.For_the_taxi`);
    expect(route).toMatch(/^\/claim\?n=mainnet&k=link-\d+$/);
    expect(accountOf(route)).toBe('GBBC7TML6X7BVPAFSAXAVNAYKSKAS5PAFJ5NPR6F7N4JCU6C5FKQEX2P');
    expect(inLink(keyOf(route))!.note).toBe('For the taxi');
  });
  it('for test money opens with that, and with no note when there is none', () => {
    const route = resolveDeepLink(`${SITE}/mt#${TEST}`);
    expect(route).toMatch(/^\/claim\?n=testnet&k=link-\d+$/);
    expect(accountOf(route)).toBe('GDDAUTH33CVZJGWHRDHVQ76GBL5Y5HLFDP4PETDONFRCHRLTF65SABG2');
    expect(inLink(keyOf(route))!.note).toBeNull();
  });
  it.each([`veil://m#${REAL}`, `/m#${REAL}`, `${SITE}/m/#${REAL}`, `${SITE}/m?fbclid=x&k=link-1#${REAL}).`])('is read from %s', (url) => {
    expect(accountOf(resolveDeepLink(url))).toBe('GBBC7TML6X7BVPAFSAXAVNAYKSKAS5PAFJ5NPR6F7N4JCU6C5FKQEX2P');
  });
  it('gives each link that is opened a place of its own', () => {
    const [one, two] = [resolveDeepLink(`${SITE}/m#${REAL}`), resolveDeepLink(`${SITE}/m#${REAL}`)];
    expect(one).not.toBe(two);
  });
  it.each([
    ['', '/claim?n=mainnet'],
    [`#${REAL.slice(0, 20)}`, '/claim?n=mainnet'],
    [`#${REAL.slice(0, 24)}S`, '/claim?n=mainnet&wrong=changed'],
    [`#${TEST}`, '/claim?n=mainnet&wrong=other-network'],
  ])('that is not whole or not right says only that: /m%s', (after, route) => {
    expect(resolveDeepLink(`${SITE}/m${after}`)).toBe(route);
  });
  it('leaves nothing of the code in a route, however it was written', () => {
    for (const url of [`${SITE}/m#${REAL}`, `${SITE}/m#${REAL}.a%2Fb`, `${SITE}/mt#${REAL}`, `${SITE}/m#${REAL}x`, `${SITE}/m/${REAL}`, `${SITE}/m?s=${REAL}`]) expect(resolveDeepLink(url)).not.toContain(REAL.slice(0, 8));
  });
  it('is no page that only begins like it, and none of another site', () => {
    for (const url of [`${SITE}/me#${REAL}`, `${SITE}/manifest.json`, `${SITE}/M#${REAL}`, `https://evil.example/m#${REAL}`, `https://${'app.useveilapp.xyz'}.evil.example/m#${REAL}`]) expect(resolveDeepLink(url)).toBe('/');
  });
});

describe('resolveDeepLink, an older money link', () => {
  const keyOf = (route: string) => new URLSearchParams(route.split('?')[1]).get('k')!;
  const balanceId = '00000000da0d57da7d4850e7fc10d2a9d0ebc731f7afb40574c03395b17d49149b91f5be';

  it('opens with its balance, network and note, and keeps its key in memory', () => {
    const route = resolveDeepLink(`https://app.useveilapp.xyz/claim/${balanceId}?network=mainnet&amount=100&asset=USDC&note=Taxi&wrong=changed#s=STESTSECRETSEED`);
    expect(route).toMatch(new RegExp(`^/claim\\?id=${balanceId}&network=mainnet&note=Taxi&k=link-\\d+$`));
    expect(inLink(keyOf(route))).toEqual({ secret: 'STESTSECRETSEED', note: null });
  });
  it('without its key has no place in memory', () => {
    expect(resolveDeepLink(`https://app.useveilapp.xyz/claim/${balanceId}?network=mainnet&k=link-1`)).toBe(`/claim?id=${balanceId}&network=mainnet`);
  });
  it('without its balance is not whole', () => {
    expect(resolveDeepLink('https://app.useveilapp.xyz/claim')).toBe('/claim');
    expect(resolveDeepLink('https://app.useveilapp.xyz/claim?network=mainnet#s=STESTSECRETSEED')).toBe('/claim?network=mainnet');
  });
});

describe('the pay link of a deposit address', () => {
  const link = 'https://app.useveilapp.xyz/pay/MAFCHAJF7Q?n=testnet&asset=XLM&amount=5&for=Rent%20for%20May';
  it('opens Send with the whole of it, in capitals as it was', () => {
    const target = resolveDeepLink(link);
    expect(target.startsWith('/send?link=')).toBe(true);
    expect(carried(decodeURIComponent(target.slice('/send?link='.length)))).toBe(link);
  });
  it('keeps what is said twice, so that Send can refuse it', () => {
    expect(decodeURIComponent(resolveDeepLink('/pay/MAFC?amount=5&amount=50'))).toContain('amount=5&amount=50');
  });
  it('takes nothing that is not an address, and no other site', () => {
    expect(resolveDeepLink('https://app.useveilapp.xyz/pay/../dashboard')).toBe('/');
    expect(resolveDeepLink('https://evil.example/pay/MAFC')).toBe('/');
  });
});
