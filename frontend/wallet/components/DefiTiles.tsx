/**
 * DeFi on the home screen, in DeFi mode: the first of the DeFi screens
 * (lib/defiFeatures.ts) with its button, and the others in a list that says
 * plainly which are not built yet. The DeFi page shows each at work
 * (app/defi/page.tsx).
 */
import { ArrowUpRight } from 'lucide-react'
import Link from 'next/link'

import { ShowAround } from '@/components/tour/ShowAround'
import { DEFI_FEATURES, DEFI_STATUS_LABEL, workingScreen } from '@/lib/defiFeatures'

/** A feature that works opens the screen that does it; the others, their own page. */
const screenOf = (feature: (typeof DEFI_FEATURES)[number]) => workingScreen(feature) ?? `/defi/${feature.slug}`

export function DefiTiles() {
  const [first, ...others] = DEFI_FEATURES
  return (
    <div className="veil-fit">
      <section className="veil-panel on-gold vw-defi" aria-label="DeFi">
        <div className="vw-defi__first" data-tour={`defi-${first.slug}`}>
          <h2 className="veil-h2">{first.summary.replace(/\.$/, '')}</h2>
          <p className="veil-text">
            Each trade settles on Stellar and needs your passkey. On testnet, with test dollars.
          </p>
          <Link href={screenOf(first)} className="veil-btn">{first.works?.label ?? first.name}</Link>
        </div>
        <ul className="vw-defi__list veil-list">
          {others.map((feature) => (
            <li key={feature.slug}>
              <Link href={screenOf(feature)} data-tour={`defi-${feature.slug}`}>
                <span>
                  <span className="vw-defi__name">{feature.name}</span>
                  <span className="vw-defi__sum">{feature.summary}</span>
                </span>
                {feature.status === 'building'
                  ? <span className="vw-defi__state">{DEFI_STATUS_LABEL.building}</span>
                  : <ArrowUpRight size={20} strokeWidth={1.75} aria-hidden="true" />}
              </Link>
            </li>
          ))}
        </ul>
        <ShowAround place="home" className="vw-defi__around" />
      </section>
    </div>
  )
}
