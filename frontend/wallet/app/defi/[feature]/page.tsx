/**
 * One DeFi screen. Until a feature works on testnet from this wallet, its
 * screen says what it will do and that it does nothing yet, and points to
 * whatever in the wallet already does part of the job. Once it works, it says
 * what works today and opens the screen that does it, when this build has it.
 *
 * The page is a hero that fills the column: the faded Veil mark behind it,
 * the feature's own picture beside the words. Perps has a live one, read from
 * its market (components/defi/PerpsShowcase.tsx); the rest show the picture
 * from their card on /defi (components/defi/FeatureVisual.tsx).
 */
import type { CSSProperties } from 'react'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowRight } from 'lucide-react'

import { FeatureVisual } from '@/components/defi/FeatureVisual'
import { MarkBackdrop } from '@/components/defi/MarkBackdrop'
import {
  PerpsHeroLine,
  PerpsHeroStats,
  PerpsHowItWorks,
  PerpsLiveProvider,
  PerpsTicketPreview,
} from '@/components/defi/PerpsShowcase'
import { DEFI_FEATURES, DEFI_STATUS_LABEL, defiFeature, workingScreen } from '@/lib/defiFeatures'

export const dynamicParams = false

export function generateStaticParams() {
  return DEFI_FEATURES.map((feature) => ({ feature: feature.slug }))
}

/** The hero's parts come in one after another, `step` apart. */
const enter = (step: number) => ({ '--d': step }) as CSSProperties

export default async function DefiFeaturePage({ params }: { params: Promise<{ feature: string }> }) {
  const feature = defiFeature((await params).feature)
  if (!feature) notFound()
  const screen = workingScreen(feature)
  // Perps explains its plan below the hero, with the market's own figures, so
  // its hero says only what works today.
  const live = feature.slug === 'perps'

  const page = (
    <div className="veil-feature">
      <section
        aria-labelledby="feature-title"
        className={`veil-feature-hero${live ? ' veil-feature-hero--live' : ''}`}
      >
        <div className="veil-feature-hero__ground" aria-hidden="true" />
        <MarkBackdrop />
        {live ? <PerpsHeroLine /> : null}

        <div className="veil-feature-hero__copy">
          <p className="veil-feature-eyebrow veil-enter" style={enter(0)}>
            <span>DeFi</span>
            <span className={`veil-feature-status is-${feature.status}`}>{DEFI_STATUS_LABEL[feature.status]}</span>
          </p>
          <h1 id="feature-title" className="veil-feature-title veil-enter" style={enter(1)}>
            {feature.name}
          </h1>
          <p className="veil-feature-lead veil-enter" style={enter(2)}>
            {feature.summary}
          </p>
          <div className="veil-feature-text veil-enter" style={enter(3)}>
            {live ? null : <p>{feature.plan}</p>}
            {feature.works ? <p>{feature.works.now}</p> : null}
            {feature.status === 'building' ? (
              <p>
                This screen is being built and does nothing yet.
                {feature.meanwhile ? (
                  <>
                    {' '}Until it is ready,{' '}
                    <Link href={feature.meanwhile.href} className="veil-feature-inline">
                      {feature.meanwhile.label}
                    </Link>{' '}
                    does part of the job.
                  </>
                ) : null}
              </p>
            ) : null}
            {feature.works && !screen ? (
              <p>
                This build does not include the testnet screen. It is in development builds, and in previews that turn
                on the v2 wallet test.
              </p>
            ) : null}
          </div>
          <div className="veil-feature-actions veil-enter" style={enter(4)}>
            {feature.works && screen ? (
              <Link href={screen} className="veil-feature-cta">
                {feature.works.label}
                <ArrowRight size={18} strokeWidth={2} aria-hidden="true" />
              </Link>
            ) : null}
            <Link href="/defi" className="veil-feature-back">
              All DeFi screens
            </Link>
          </div>
        </div>

        <div className="veil-feature-hero__visual veil-enter" style={enter(3)}>
          {live ? (
            <PerpsTicketPreview />
          ) : (
            <div
              className={`veil-feature-panel${feature.status === 'building' ? ' is-building' : ''}`}
              aria-hidden="true"
            >
              <FeatureVisual slug={feature.slug} />
            </div>
          )}
        </div>

        {live ? <PerpsHeroStats /> : null}
      </section>

      {live ? <PerpsHowItWorks /> : null}
    </div>
  )

  return live ? <PerpsLiveProvider>{page}</PerpsLiveProvider> : page
}
