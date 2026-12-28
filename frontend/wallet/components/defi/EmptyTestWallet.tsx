'use client'

/**
 * On testnet, over a page whose spending account has no test money yet: what is
 * wrong, and one button. No tour starts by itself while this is on the page, or
 * before it is known whether it will be (lib/defiTourState.ts).
 */
import type { TestMoney } from '@/hooks/useTestMoney'

export function EmptyTestWallet({ money: { checking, empty, filling, fill } }: { money: TestMoney }) {
  if (checking) return <span hidden data-tour-wait="" />
  if (!empty) return null
  return (
    <section className="vw-prompt on-sand" aria-label="Test money" data-tour-hold="self">
      <div className="vw-prompt__text">
        <h2 className="veil-h3">Your test wallet is empty</h2>
        <p className="veil-small" role="status">
          {filling
            ? 'Test money is on its way. This takes a few seconds.'
            : 'The test money did not arrive, so there is nothing to try things with yet. It is free and has no value.'}
        </p>
      </div>
      <div className="vw-prompt__go">
        <button type="button" className="veil-btn veil-btn--sm" onClick={fill} disabled={filling}>
          {filling ? 'Filling it…' : 'Fill it with test money'}
        </button>
      </div>
    </section>
  )
}
