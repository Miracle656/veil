/**
 * One DeFi screen. Until a feature works on testnet from this wallet, its
 * screen says what it will do and that it does nothing yet, and points to
 * whatever in the wallet already does part of the job. Once it works, it says
 * what works today and opens the screen that does it, when this build has it.
 */
import Link from 'next/link'
import { notFound } from 'next/navigation'

import { Card, PRIMARY_ACTION_CLASS, PageHeader, Tag } from '@/components/ui/primitives'
import { DEFI_FEATURES, DEFI_STATUS_LABEL, defiFeature, workingScreen } from '@/lib/defiFeatures'

export const dynamicParams = false

export function generateStaticParams() {
  return DEFI_FEATURES.map((feature) => ({ feature: feature.slug }))
}

export default async function DefiFeaturePage({ params }: { params: Promise<{ feature: string }> }) {
  const feature = defiFeature((await params).feature)
  if (!feature) notFound()
  const screen = workingScreen(feature)

  return (
    <>
      <PageHeader
        title={feature.name}
        action={
          <Tag tone={feature.status === 'building' ? 'dim' : 'teal'}>{DEFI_STATUS_LABEL[feature.status]}</Tag>
        }
      />

      <div className="mt-[26px] max-w-[560px] flex flex-col gap-5">
        <Card>
          <p className="text-[15px] font-semibold text-off-white mb-2">{feature.summary}</p>
          <p className="text-[13px] leading-relaxed text-white/55">{feature.plan}</p>
        </Card>

        {feature.works ? (
          <>
            <p className="text-[13px] leading-relaxed text-white/55">{feature.works.now}</p>
            {screen ? (
              <Link href={screen} className={PRIMARY_ACTION_CLASS}>
                {feature.works.label}
              </Link>
            ) : (
              <p className="text-[13px] leading-relaxed text-white/45">
                This build does not include the testnet screen. It is in development builds, and in previews that turn
                on the v2 wallet test.
              </p>
            )}
          </>
        ) : null}

        {feature.status === 'building' ? (
          <p className="text-[13px] leading-relaxed text-white/45">
            This screen is being built and does nothing yet.
            {feature.meanwhile ? (
              <>
                {' '}Until it is ready,{' '}
                <Link href={feature.meanwhile.href} className="text-gold hover:underline">
                  {feature.meanwhile.label}
                </Link>{' '}
                does part of the job.
              </>
            ) : null}
          </p>
        ) : null}

        <Link href="/defi" className="vw-link self-start">
          All DeFi screens
        </Link>
      </div>
    </>
  )
}
