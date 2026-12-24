import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const repoRoot = process.cwd()
const docPath = join(repoRoot, 'docs', 'RESTAKING_DECISION.md')
const scriptPath = join(repoRoot, 'scripts', 'restaking-mainnet-read.mjs')
const doc = () => readFileSync(docPath, 'utf8')

describe('Issue #1296 restaking decision', () => {
  test('docs/RESTAKING_DECISION.md exists and covers each acceptance point', () => {
    assert(existsSync(docPath), 'docs/RESTAKING_DECISION.md must exist')
    const content = doc()

    // bToken non-transferability, checked against the deployed contract (its WASM hash)
    assert(content.includes('Blend bTokens: Deployed Contract Verification'))
    assert(content.includes('DataKey::Positions'))
    assert(content.includes('a41fc53d6753b6c04eb15b021c55052366a4c8e0e21bc72700f461264ec1350e'))

    // what accepts LP tokens as collateral, with the limit of the survey stated
    assert(content.includes('Nothing we found on Stellar mainnet accepts a Soroswap or Aquarius LP token as collateral'))
    assert(content.includes('Limit of this survey'))

    // a decision naming the mechanism, with rejected options
    assert(content.includes('The Blend Backstop'))
    assert(content.includes('Rejected Options'))

    // separate risk for each layer
    assert(content.includes('Layer 1 Risks'))
    assert(content.includes('Layer 2 Risks'))

    // the mandatory warning, verbatim
    const requiredWarning =
      'Restaking stacks risk as well as yield. A user in the backstop is holding the most junior claim in the protocol: their shares are what absorbs bad debt, and the 17-day queue exists precisely so they cannot leave before that happens. Whatever this becomes, it is not a savings account, and it must never be presented beside one as though it were a slightly better rate.'
    assert(content.includes(requiredWarning), 'Must contain the mandatory restaking warning verbatim')
  })

  test('the doc states the current pool state and what it means for a depositor', () => {
    const content = doc()
    assert(content.includes('on ice'), 'Must state the pool is on ice')
    assert(content.includes('What it means for a depositor'))
    assert(content.includes('reward_zone'), 'Must state the reward zone (emissions) state')
  })

  test('the doc does not claim evidence it does not have', () => {
    const content = doc()
    // No testnet run and no transactions were made; the doc must say so and not claim otherwise.
    assert(!/proved through an end-to-end testnet spike/i.test(content))
    assert(!/verified directly against deployed mainnet contracts/i.test(content))
    assert(!content.includes('op_not_supported_mint'), 'not a real Stellar result code')
    assert(content.includes('there are no transaction hashes'))
    // Ids carry a source; reads carry a ledger.
    assert(content.includes('Where each id comes from'))
    assert(/@6573\d{4}/.test(content), 'reads must cite the ledger they were made at')
    // Contract function names, not the SDK wrappers, are the primary names.
    assert(content.includes('queue_withdrawal(from, pool_address, amount)'))
    assert(content.includes('dequeue_withdrawal(from, pool_address, amount)'))
  })

  test('the doc states the 17-day queue in seconds', () => {
    assert.equal(17 * 24 * 60 * 60, 1_468_800)
    assert(doc().includes('1,468,800 seconds'))
  })

  test('the mainnet read script is read-only', () => {
    assert(existsSync(scriptPath), 'scripts/restaking-mainnet-read.mjs must exist')
    const src = readFileSync(scriptPath, 'utf8')
    for (const call of ['sendTransaction', '.sign(', 'signTransaction', 'Keypair.fromSecret']) {
      assert(!src.includes(call), `read script must not call ${call}`)
    }
    assert(src.includes('Networks.PUBLIC'), 'script must target mainnet')
  })
})
