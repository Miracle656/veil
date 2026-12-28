/**
 * One DeFi screen, in the website's own shape: its opening words, one block of
 * colour with the thing at work, three points, and what is true of it today.
 * Until a feature works on testnet from this wallet, its page says plainly that
 * it is not built, and points to whatever in the wallet does part of the job.
 * One that also runs on mainnet says what is true on the network the wallet is on.
 */
import type { CSSProperties } from 'react'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowUpRight } from 'lucide-react'

import { FeaturePiece } from '@/components/defi/FeaturePiece'
import { OnNetwork } from '@/components/defi/OnNetwork'
import {
  PerpsFees,
  PerpsLiveProvider,
  PerpsPanel,
  PerpsReadings,
  PerpsTryout,
} from '@/components/defi/PerpsShowcase'
import { Shout } from '@/components/defi/Shout'
import { DEFI_FEATURES, defiFeature, workingScreen, type DefiFeature } from '@/lib/defiFeatures'
import { PERPS_MARKETS, oracleCountWords } from '@/lib/perpsMarkets'

export const dynamicParams = false

export function generateStaticParams() {
  return DEFI_FEATURES.map((feature) => ({ feature: feature.slug }))
}

/** The hero's parts come in one after another, `step` apart. */
const enter = (step: number) => ({ '--d': step }) as CSSProperties

/** The colour each one is told in: sand moves money, teal earns, lilac is the agent. Perps is gold (PerpsPanel). */
const GROUND: Record<string, string> = { 'cross-chain': 'on-sand', 'agent-limits': 'on-lilac', yield: 'on-teal', pools: 'on-teal' }

const BLOCK: Record<string, { title: string; mainnet?: string; text: string }> = {
  'cross-chain': {
    title: 'Nine test chains to come from',
    mainnet: 'Which chains are open',
    text: 'Pick the one your USDC is on. Circle destroys it there and issues it on Stellar, less its fee if you choose Fast.',
  },
  pools: {
    title: 'What goes in, and what comes out',
    text: 'You own a share of the pool, not the exact tokens you put in. What your share is made of moves with their prices.',
  },
  'agent-limits': {
    title: 'The wallet decides, not the agent',
    text: 'A shop on the list is paid. Any other is refused by the wallet’s own contract, whatever the agent asks.',
  },
  yield: {
    title: 'Each label says how Veil knows',
    text: 'How much a place has lent out, who can change it and whether its code matches the published release, each with the read behind it, for you to run again.',
  },
}

export default async function DefiFeaturePage({ params }: { params: Promise<{ feature: string }> }) {
  const feature = defiFeature((await params).feature)
  if (!feature) notFound()
  const screen = workingScreen(feature)
  const perps = feature.slug === 'perps'
  const block = BLOCK[feature.slug]
  const mainnet = feature.works?.mainnet
  const testnetFacts = (
    <>
      <li>Runs on Stellar’s testnet</li>
      <li>{feature.slug === 'agent-limits' ? 'Test XLM only' : 'Test money only'}</li>
      <li>{mainnet ? mainnet.elsewhere : 'Mainnet is not built yet'}</li>
    </>
  )

  const pointsOf = (points: DefiFeature['points']) =>
    points.map((point, i) => (
      <article key={point.title} className="veil-point">
        <h3 className="veil-h3">{point.title}</h3>
        <p className="veil-text">{point.text}</p>
        {perps && i === 1 ? <PerpsReadings /> : null}
        {perps && i === 2 ? <PerpsFees /> : null}
      </article>
    ))

  const page = (
    <div className="veil-feature">
      <header className="veil-hero">
        <Shout lines={feature.headline} thing={feature.thing} />
        <p className="veil-lead veil-enter" style={enter(1)}>
          {mainnet ? <OnNetwork testnet={feature.plan} mainnet={mainnet.plan} /> : feature.plan}
        </p>
        <div className="veil-hero__go veil-enter" style={enter(2)}>
          {screen && feature.works ? <Link href={screen} className="veil-btn">{feature.works.label}</Link> : null}
          {feature.meanwhile ? (
            <Link href={feature.meanwhile.href} className="veil-btn">{`Use ${feature.meanwhile.label} for now`}</Link>
          ) : null}
          <Link href="/defi" className="veil-btn veil-btn--line">All DeFi screens</Link>
        </div>
        <ul className="veil-facts veil-enter" style={enter(3)}>
          {feature.status === 'building' ? (
            <>
              <li>Not built yet</li>
              <li>Nothing here to try yet</li>
            </>
          ) : mainnet ? (
            <OnNetwork testnet={testnetFacts} mainnet={mainnet.facts.map((fact) => <li key={fact}>{fact}</li>)} />
          ) : (
            testnetFacts
          )}
        </ul>
      </header>

      {perps ? (
        <>
          <PerpsPanel
            title="The price a trade would use now"
            text={`It is the middle of ${oracleCountWords(PERPS_MARKETS)} oracles’ prices.`}
            sayLine
          />
          <PerpsTryout />
        </>
      ) : block ? (
        <section
          className={`veil-panel veil-panel--center ${GROUND[feature.slug] ?? 'on-sand'}`}
          aria-labelledby="feature-block"
        >
          <h2 id="feature-block" className="veil-h2">
            {block.mainnet ? <OnNetwork testnet={block.title} mainnet={block.mainnet} /> : block.title}
          </h2>
          <p className="veil-text">{block.text}</p>
          <FeaturePiece slug={feature.slug} whole />
        </section>
      ) : null}

      <section className="veil-points" aria-label={feature.status === 'building' ? 'What it will do' : 'How it works'}>
        {mainnet?.points ? <OnNetwork testnet={pointsOf(feature.points)} mainnet={pointsOf(mainnet.points)} /> : pointsOf(feature.points)}
      </section>

      {feature.works ? (
        <p className="veil-text veil-today">
          {mainnet ? <OnNetwork testnet={feature.works.now} mainnet={mainnet.now} /> : feature.works.now}
          {screen ? null : (
            <>
              {' '}This build does not include the testnet screen. It is in development builds, and in previews that turn
              on the v2 wallet test.
            </>
          )}
        </p>
      ) : null}
    </div>
  )

  return perps ? <PerpsLiveProvider>{page}</PerpsLiveProvider> : page
}
