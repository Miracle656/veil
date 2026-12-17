/**
 * DeFi overview: every DeFi screen, and whether it works yet. What works on
 * testnet comes first, with a picture of what it does; what is still being
 * built follows in dashes. Each group keeps the menu's order.
 */
import type { CSSProperties } from 'react'
import Link from 'next/link'
import { ArrowRight } from 'lucide-react'

import { FeatureVisual } from '@/components/defi/FeatureVisual'
import { MarkBackdrop } from '@/components/defi/MarkBackdrop'
import { PerpsCardLive, PerpsLiveProvider } from '@/components/defi/PerpsShowcase'
import { NAV_DEFI } from '@/components/navItems'
import { DEFI_FEATURES, DEFI_STATUS_LABEL, workingScreen, type DefiFeature } from '@/lib/defiFeatures'

const enter = (step: number) => ({ '--d': step }) as CSSProperties

function DefiCard({ feature, step }: { feature: DefiFeature; step: number }) {
  const page = `/defi/${feature.slug}`
  // The menu's icon for the same screen, so the two always match.
  const Icon = NAV_DEFI.find((item) => item.href === page)?.Icon
  // A feature that works opens the screen that does it; the others, their own page.
  const screen = workingScreen(feature)
  return (
    <li
      className={`veil-defi-card is-${feature.slug}${feature.status === 'building' ? ' is-building' : ''} veil-enter`}
      style={enter(step)}
    >
      <Link href={screen ?? page} className="veil-defi-card__link">
        <div className="veil-defi-card__head">
          {Icon ? <Icon size={20} strokeWidth={1.6} aria-hidden="true" /> : null}
          <h2>{feature.name}</h2>
          <span className={`veil-feature-status is-${feature.status}`}>{DEFI_STATUS_LABEL[feature.status]}</span>
        </div>
        <p className="veil-defi-card__sum">{feature.summary}</p>
        <div className="veil-defi-card__visual" aria-hidden="true">
          {feature.slug === 'perps' ? (
            <PerpsLiveProvider>
              <PerpsCardLive />
            </PerpsLiveProvider>
          ) : (
            <FeatureVisual slug={feature.slug} />
          )}
        </div>
        <span className="veil-defi-card__go">
          {screen && feature.works ? feature.works.label : 'See what it will do'}
          <ArrowRight size={16} strokeWidth={2} aria-hidden="true" />
        </span>
      </Link>
    </li>
  )
}

export default function DefiPage() {
  const features = [
    ...DEFI_FEATURES.filter((f) => f.status !== 'building'),
    ...DEFI_FEATURES.filter((f) => f.status === 'building'),
  ]
  return (
    <div className="veil-feature">
      <section aria-labelledby="defi-title" className="veil-feature-hero veil-feature-hero--overview">
        <div className="veil-feature-hero__ground" aria-hidden="true" />
        <MarkBackdrop />
        <div className="veil-feature-hero__copy">
          <h1 id="defi-title" className="veil-feature-title veil-enter" style={enter(0)}>
            DeFi
          </h1>
          <p className="veil-feature-lead veil-enter" style={enter(1)}>
            Trading and yield tools for people who already know crypto.
          </p>
          <p className="veil-feature-text veil-enter" style={enter(2)}>
            They use the same wallet, balance and passkey as the rest of Veil, and nothing moves until you approve it.
          </p>
        </div>
      </section>

      <ul className="veil-defi-grid">
        {features.map((feature, i) => (
          <DefiCard key={feature.slug} feature={feature} step={i + 2} />
        ))}
      </ul>

      <p className="veil-defi-note">
        Switch back to Basic at the top of the screen whenever you like. It only hides these screens: your money stays
        where it is.
      </p>
    </div>
  )
}
