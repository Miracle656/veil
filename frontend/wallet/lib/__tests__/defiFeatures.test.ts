import { DEFI_FEATURES, featureOfScreen } from '../defiFeatures'

describe('featureOfScreen', () => {
  it("names the feature a working screen belongs to, so the sidebar can light that feature's entry", () => {
    expect(featureOfScreen('/receive/other-chain')?.slug).toBe('cross-chain')
    expect(featureOfScreen('/perps')?.slug).toBe('perps')
    expect(featureOfScreen('/agent-limits')?.slug).toBe('agent-limits')
  })

  it('leaves every other screen alone, including the one a feature is opened from', () => {
    for (const path of ['/receive', '/dashboard', '/defi', '/defi/perps', '/']) expect(featureOfScreen(path)).toBeUndefined()
  })

  it('finds every working screen the list names', () => {
    const working = DEFI_FEATURES.filter((f) => f.works)
    expect(working.length).toBeGreaterThan(0)
    for (const feature of working) expect(featureOfScreen(feature.works!.href)?.slug).toBe(feature.slug)
  })
})
