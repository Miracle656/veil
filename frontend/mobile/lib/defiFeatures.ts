/**
 * The DeFi screens, in the order the home panel and the DeFi page list them.
 *
 * The same list as the web wallet's `frontend/wallet/lib/defiFeatures.ts`, word
 * for word, so a person moving between the app and the site reads the same
 * promises. Only `meanwhile` differs, because it points at screens this app
 * has: the web's Invest page has no counterpart here.
 *
 * `status` must say what is true today: a feature is `building` until it works
 * on testnet from this wallet, and the screens say so in words rather than
 * pretending.
 */

export type DefiStatus = 'building' | 'testnet' | 'live';

export type DefiFeature = {
  slug: string;
  name: string;
  /** One line for the DeFi page's list. */
  summary: string;
  /** What the screen will let you do, in a few plain sentences. */
  plan: string;
  status: DefiStatus;
  /** Something in the app today that does part of the job, if anything. */
  meanwhile?: { label: string; href: string };
};

export const DEFI_FEATURES: DefiFeature[] = [
  {
    slug: 'perps',
    name: 'Perps',
    summary: 'Go long or short on a price, with leverage.',
    plan:
      'Open a long or short position against USDC collateral and close it whenever you like. ' +
      'Prices come from on-chain oracles, and a trade is refused when they are out of date or disagree.',
    status: 'building',
  },
  {
    slug: 'stocks',
    name: 'Stocks',
    summary: 'Tokenized shares, next to your other assets.',
    plan:
      'Buy and hold stocks issued as tokens on Stellar, see their prices beside your other assets, ' +
      'and sell back to USDC at any time.',
    status: 'building',
  },
  {
    slug: 'yield',
    name: 'Yield',
    summary: 'Idle balances, earning where the rate is best.',
    plan:
      'Compare what the Stellar lending and vault protocols pay on each asset, and move a balance ' +
      'to the best one in a single approval.',
    status: 'building',
    meanwhile: { label: 'Earn', href: '/earn' },
  },
  {
    slug: 'cross-chain',
    name: 'Cross-chain',
    summary: 'USDC from other chains, straight into this wallet.',
    plan:
      'Bring USDC in from Ethereum, Base and other chains with Circle’s transfer protocol, ' +
      'without going through an exchange.',
    status: 'building',
  },
];

export function defiFeature(slug: string): DefiFeature | undefined {
  return DEFI_FEATURES.find((f) => f.slug === slug);
}

export const DEFI_STATUS_LABEL: Record<DefiStatus, string> = {
  building: 'Being built',
  testnet: 'Testnet',
  live: 'Live',
};
