/**
 * One card per DeFi screen (lib/defiFeatures.ts): on the home screen in DeFi
 * mode and on /defi. Each card says plainly whether the screen works yet.
 */
import Link from 'next/link'

import { DEFI_FEATURES, DEFI_STATUS_LABEL, workingScreen } from '@/lib/defiFeatures'

import { NAV_DEFI } from './navItems'
import { Tag } from './ui/primitives'

export function DefiTiles({ page = false }: { page?: boolean }) {
  return (
    <div className={`vw-defi__grid${page ? ' vw-defi__grid--page' : ''}`}>
      {DEFI_FEATURES.map((feature) => {
        const screen = `/defi/${feature.slug}`
        // The menu's icon for the same screen, so the two always match.
        const Icon = NAV_DEFI.find((item) => item.href === screen)?.Icon
        // A feature that works opens the screen that does it; the others, their own page.
        const href = workingScreen(feature) ?? screen
        return (
          <Link key={feature.slug} href={href} className="vw-defi__tile">
            <span className="vw-defi__tile-name">
              {Icon ? <Icon size={18} strokeWidth={1.6} aria-hidden="true" /> : null}
              {feature.name}
            </span>
            <span className="vw-defi__tile-sum">{feature.summary}</span>
            {/* At the foot, so a long name never has to share its line. */}
            <span className="vw-defi__tile-foot">
              <Tag tone={feature.status === 'building' ? 'dim' : 'teal'}>
                {DEFI_STATUS_LABEL[feature.status]}
              </Tag>
            </span>
          </Link>
        )
      })}
    </div>
  )
}
