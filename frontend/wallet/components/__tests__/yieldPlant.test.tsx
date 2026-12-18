/**
 * Yield's plant (components/yield/Plant.tsx) and how grown it is for the
 * spending account's money in the places (components/yield/ui.ts).
 */
import * as React from 'react'
Object.assign(globalThis, { React })

import { render } from '@testing-library/react'

// What ui.ts reads besides its own sums: the network's SDKs stay out of this test.
jest.mock('@/lib/blendStatus', () => ({ poolStatusInfo: () => ({ canSupply: true }) }))
jest.mock('@/lib/yield/venues', () => ({ betterRate: () => null }))
jest.mock('@/lib/yield/testnet', () => ({ BLEND_TEST_USDC: { label: 'USDC (Blend test)' } }))

import { Plant } from '@/components/yield/Plant'
import { plantStage, rateOnHeld } from '@/components/yield/ui'
import type { YieldVenue } from '@/lib/yield/venues'

/** One whole test USDC, in its smallest units. */
const WHOLE = 10_000_000n

describe('plantStage', () => {
  it('is a seed for nothing, then grows a stage at 10, 100 and 1,000', () => {
    expect(plantStage(0n)).toBe(0)
    expect(plantStage(-1n)).toBe(0)
    expect(plantStage(1n)).toBe(1)
    expect(plantStage(10n * WHOLE - 1n)).toBe(1)
    expect(plantStage(10n * WHOLE)).toBe(2)
    expect(plantStage(100n * WHOLE - 1n)).toBe(2)
    expect(plantStage(100n * WHOLE)).toBe(3)
    expect(plantStage(1_000n * WHOLE - 1n)).toBe(3)
    expect(plantStage(1_000n * WHOLE)).toBe(4)
  })
})

describe('rateOnHeld', () => {
  const place = (rate: number, held: bigint | null, read = true) =>
    ({ figures: read ? { rate, held } : null }) as unknown as YieldVenue

  it('weights each rate by the money in its place', () => {
    expect(rateOnHeld([place(0.2, 30n * WHOLE), place(0, 10n * WHOLE)])).toBeCloseTo(0.15)
  })

  it('leaves out places with nothing in them, and places not read', () => {
    expect(rateOnHeld([place(0.2, 10n * WHOLE), place(0.9, 0n), place(0.9, null), place(0.9, 5n * WHOLE, false)])).toBeCloseTo(0.2)
  })

  it('is null when nothing is in a place that was read', () => {
    expect(rateOnHeld([place(0.2, 0n), place(0.3, null)])).toBeNull()
    expect(rateOnHeld([])).toBeNull()
  })
})

describe('Plant', () => {
  const parts = (stage: 0 | 1 | 2 | 3 | 4) => {
    const { container } = render(<Plant stage={stage} />)
    const svg = container.querySelector('svg')!
    return {
      svg,
      seed: svg.querySelectorAll('.veil-plant__seed').length,
      stem: svg.querySelectorAll('.veil-plant__stem').length,
      leaves: svg.querySelectorAll('.veil-plant__leaf').length,
      bloom: svg.querySelectorAll('.veil-plant__bloom').length,
    }
  }

  it('is a seed in its pot with nothing in the places', () => {
    expect(parts(0)).toMatchObject({ seed: 1, stem: 0, leaves: 0, bloom: 0 })
  })

  it('grows a pair of leaves a stage, each with a leaf at its tip, and flowers last', () => {
    expect(parts(1)).toMatchObject({ seed: 0, stem: 1, leaves: 3, bloom: 0 })
    expect(parts(2)).toMatchObject({ stem: 1, leaves: 5, bloom: 0 })
    expect(parts(3)).toMatchObject({ stem: 1, leaves: 7, bloom: 0 })
    expect(parts(4)).toMatchObject({ stem: 1, leaves: 6, bloom: 1 })
  })

  it('is a picture only, hidden from screen readers', () => {
    const { svg } = parts(2)
    expect(svg.getAttribute('aria-hidden')).toBe('true')
    expect(svg.getAttribute('data-stage')).toBe('2')
  })
})
