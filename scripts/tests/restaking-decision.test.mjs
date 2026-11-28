import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const repoRoot = process.cwd()

describe('Issue #1296 Restaking Decision & Contract Verification', () => {
  test('docs/RESTAKING_DECISION.md exists and contains all required acceptance sections', () => {
    const docPath = join(repoRoot, 'docs', 'RESTAKING_DECISION.md')
    assert(existsSync(docPath), 'docs/RESTAKING_DECISION.md must exist')

    const content = readFileSync(docPath, 'utf8')

    // Acceptance criteria 1: bToken non-transferability verified against deployed contract
    assert(
      content.includes('Blend bTokens: Deployed Contract Verification'),
      'Must contain contract verification of bToken non-transferability'
    )
    assert(
      content.includes('DataKey::Positions'),
      'Must reference internal Positions storage key'
    )
    assert(
      content.includes('PoolContractV2.spec'),
      'Must document PoolContractV2 spec analysis'
    )

    // Acceptance criteria 2: List of what accepts LP tokens as collateral or statement that nothing does
    assert(
      content.includes('Nothing on Stellar mainnet currently accepts a Soroswap or Aquarius LP token as collateral'),
      'Must contain explicit statement on LP collateral'
    )

    // Acceptance criteria 3: A decision naming the mechanism, with rejected options
    assert(
      content.includes('The Blend Backstop'),
      'Must name the Blend Backstop as the chosen mechanism'
    )
    assert(
      content.includes('Rejected Options'),
      'Must document rejected options and rationale'
    )

    // Acceptance criteria 5: Separate risk for each layer
    assert(
      content.includes('Layer 1 Risks'),
      'Must explicitly state Layer 1 risks'
    )
    assert(
      content.includes('Layer 2 Risks'),
      'Must explicitly state Layer 2 risks'
    )

    // Acceptance criteria 6: Mandatory warning verbatim
    const requiredWarning =
      'Restaking stacks risk as well as yield. A user in the backstop is holding the most junior claim in the protocol: their shares are what absorbs bad debt, and the 17-day queue exists precisely so they cannot leave before that happens. Whatever this becomes, it is not a savings account, and it must never be presented beside one as though it were a slightly better rate.'
    assert(
      content.includes(requiredWarning),
      'Must contain the mandatory restaking warning verbatim'
    )
  })

  // The Blend contract checks (PoolContractV2 has no token interface; the
  // backstop lifecycle builds valid operations) live in
  // frontend/wallet/lib/__tests__/backstopSpike.test.ts. They need
  // @blend-capital/blend-sdk, which the wallet installs and this root
  // scripts suite does not, so this file checks only the decision doc.

  test('the decision doc states the 17-day unbonding queue in seconds', () => {
    const unbondingSeconds = 17 * 24 * 60 * 60
    assert.equal(unbondingSeconds, 1_468_800)
    const content = readFileSync(join(repoRoot, 'docs', 'RESTAKING_DECISION.md'), 'utf8')
    assert(content.includes('1,468,800 seconds'), 'Doc must state the 17-day queue as 1,468,800 seconds')
  })
})
