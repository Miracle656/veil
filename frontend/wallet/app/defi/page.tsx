/**
 * DeFi overview: what works on testnet, each in a block of its own colour with
 * a piece of the screen that does it, and then what is not built yet, in words
 * only. Cross-chain and Liquidity pools also run on mainnet, and Yield is built
 * for it, so there the words say what is true of them.
 */
import type { CSSProperties, ReactNode } from 'react'
import Link from 'next/link'
import { ArrowUpRight } from 'lucide-react'

import { FeaturePiece } from '@/components/defi/FeaturePiece'
import { OnNetwork } from '@/components/defi/OnNetwork'
import { PerpsLiveProvider, PerpsPanel } from '@/components/defi/PerpsShowcase'
import { Shout } from '@/components/defi/Shout'
import { CROSS_CHAIN_TRIED, DEFI_FEATURES, OPEN_ON_MAINNET, defiFeature, testnetOnly, workingScreen, type DefiFeature } from '@/lib/defiFeatures'
import { PERPS_MARKETS, leverageWords } from '@/lib/perpsMarkets'
import { MAINNET_OPEN_TO_ALL } from '@/lib/yield/openToAll'

const enter = (step: number) => ({ '--d': step }) as CSSProperties

/** A feature that works opens the screen that does it; the others, their own page. */
const screenOf = (feature: DefiFeature) => workingScreen(feature) ?? `/defi/${feature.slug}`
const doorOf = (feature: DefiFeature) =>
  workingScreen(feature) && feature.works ? feature.works.label : 'See what it does'

/** A feature at work: what it is, the way in, and a piece of its screen. */
function FeatureBlock({ slug, ground, title, text }: { slug: string; ground: string; title: string; text: ReactNode }) {
  const feature = defiFeature(slug)!
  return (
    <section className={`veil-panel veil-panel--center ${ground}`} aria-label={feature.name}>
      <h2 className="veil-h2">{title}</h2>
      <p className="veil-text">{text}</p>
      <Link href={screenOf(feature)} className="veil-link">
        {doorOf(feature)} <ArrowUpRight size={18} aria-hidden="true" />
      </Link>
      <FeaturePiece slug={slug} />
    </section>
  )
}

export default function DefiPage() {
  const perps = defiFeature('perps')!
  const crossChain = defiFeature('cross-chain')!
  const toCome = DEFI_FEATURES.filter((f) => f.status === 'building')
  return (
    <div className="veil-feature">
      <header className="veil-hero">
        <Shout lines={['DeFi you approve', 'with a passkey *']} thing="card" />
        <p className="veil-lead veil-enter" style={enter(1)}>
          Trade, bring dollars in from other chains, fill a pool, see where dollars earn, and give an agent a spending
          limit. It is the same wallet, and nothing moves until you approve it.
        </p>
        <div className="veil-hero__go veil-enter" style={enter(2)}>
          <Link href={screenOf(perps)} className="veil-btn">{doorOf(perps)}</Link>
          <Link href={screenOf(crossChain)} className="veil-btn veil-btn--line">{doorOf(crossChain)}</Link>
        </div>
        <ul className="veil-facts veil-enter" style={enter(3)}>
          <OnNetwork
            testnet={
              <>
                <li>Runs on Stellar’s testnet</li>
                <li>Test dollars only</li>
                <li>Open on mainnet: {OPEN_ON_MAINNET}</li>
              </>
            }
            mainnet={
              <>
                <li>Cross-chain takes real USDC, to Veil wallets</li>
                <li>Cross-chain: {CROSS_CHAIN_TRIED.charAt(0).toLowerCase() + CROSS_CHAIN_TRIED.slice(1)}</li>
                <li>Liquidity pools take real tokens, only those Veil has checked</li>
                <li>
                  {MAINNET_OPEN_TO_ALL
                    ? 'Yield lends real USDC, 1 to 100 at a time'
                    : 'Yield is closed for now. You can still take out what you have in, with your passkey'}
                </li>
                <li>{testnetOnly()} run on testnet</li>
              </>
            }
          />
        </ul>
      </header>

      <PerpsLiveProvider>
        <PerpsPanel
          title={`Go long or short, up to ${leverageWords(PERPS_MARKETS)}`}
          text="Put in a few dollars of USDC, pick a side and confirm with your passkey. Each trade settles on Stellar."
        >
          <Link href={screenOf(perps)} className="veil-btn">{doorOf(perps)}</Link>
        </PerpsPanel>
      </PerpsLiveProvider>

      <div className="veil-panels">
        <FeatureBlock
          slug="cross-chain"
          ground="on-sand"
          title="Bring dollars in from other chains"
          text="Circle moves your USDC across, it lands in this wallet, and Veil pays the Stellar fee."
        />
        <FeatureBlock
          slug="pools"
          ground="on-teal"
          title="Fill a pool, share its fees"
          text="Put in two tokens for others to swap between. If their prices move apart, you can get back less than you put in."
        />
      </div>

      <FeatureBlock
        slug="agent-limits"
        ground="on-lilac"
        title="An agent that pays only who you say"
        text="Give it a daily limit and a list of shops. The wallet itself refuses everything else."
      />

      <FeatureBlock
        slug="yield"
        ground="on-teal"
        title="Lend your dollars, earn interest"
        text={
          <OnNetwork
            testnet="Two Blend lending pools and a DeFindex vault, by estimated rate, each label with the read behind it. A move is two transactions, approved with your passkey once."
            mainnet="Your USDC is lent out through one Blend pool, another team’s contracts, and it can be lost. The rate changes all the time."
          />
        }
      />

      <section className="veil-later" aria-labelledby="defi-later">
        <h2 id="defi-later" className="veil-h2">Not built yet</h2>
        <ul className="veil-list">
          {toCome.map((feature) => (
            <li key={feature.slug}>
              <Link href={`/defi/${feature.slug}`}>
                <span className="veil-h3">{feature.name}</span>
                <span className="veil-text">{feature.plan}</span>
                <ArrowUpRight size={22} strokeWidth={1.75} aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>
        <p className="veil-small">
          Switch back to Basic at the top of the screen whenever you like. It only hides these screens: your money stays
          where it is.
        </p>
      </section>
    </div>
  )
}
