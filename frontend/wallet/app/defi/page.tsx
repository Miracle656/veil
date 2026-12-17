/**
 * DeFi overview: every DeFi screen, and whether it works yet.
 */
import { DefiTiles } from '@/components/DefiTiles'
import { PageHeader } from '@/components/ui/primitives'

export default function DefiPage() {
  return (
    <>
      <PageHeader title="DeFi" />

      <p className="mt-3 max-w-[620px] text-[14px] leading-relaxed text-white/60">
        Trading and yield tools for people who already know crypto. They use the same wallet, balance and passkey as
        the rest of Veil, and nothing moves until you approve it.
      </p>

      <div className="max-w-[860px]">
        <DefiTiles page />
      </div>

      <p className="mt-6 max-w-[620px] text-[13px] leading-relaxed text-white/45">
        Switch back to Basic at the top of the screen whenever you like. It only hides these screens: your money stays
        where it is.
      </p>
    </>
  )
}
