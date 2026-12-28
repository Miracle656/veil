/**
 * @jest-environment node
 *
 * What the labels say of Blend's two Fixed pools on mainnet, from what mainnet
 * and Horizon answered on 22 December 2026 (fixtures/yield/mainnet-reads.json).
 */
jest.mock('@blend-capital/blend-sdk', () => ({ PoolV1: {}, PoolV2: {}, PoolContractV1: class {}, PoolContractV2: class {}, RequestType: {} }))

import { xdr } from '@stellar/stellar-sdk'

import { TESTNET_PRICE_GUARD } from '../priceGuard'
import { BLEND_MAINNET_LIST, BLEND_MAINNET_PAGE, REDSTONE_MAINNET, REFLECTOR_MAINNET, readVenueLabels, type LabelId, type PlaceLabel } from '../yield/labels'
import { BLEND_FIXED_V2, BLEND_FIXED_V21 } from '../yield/mainnet'
import { BLEND_LENDING_POOLS_TESTNET, BLEND_TEST_USDC, BLEND_TESTNET_MOCK_ORACLE, DEFINDEX_USDC_VAULT_TESTNET } from '../yield/testnet'
import recorded from './fixtures/yield/mainnet-reads.json'
import { answerHorizon, answerLedgerEntries, answerSimulations, asJson, type Call, type Change } from './fixtures/yield/testnetChain'

const net = {
  rpcUrl: 'https://rpc.invalid',
  networkPassphrase: 'Public Global Stellar Network ; September 2015',
  horizonUrl: 'https://horizon.invalid',
}

/** Mainnet's answer to a call; one the recording does not have fails, and never falls back to testnet's. */
const onMainnet = ({ contract, fn, args }: Call): Change => {
  const found = recorded.simulations.find((sim) => sim.contract === contract && sim.fn === fn && asJson(sim.args) === args)
  return found ? xdr.ScVal.fromXDR(found.retval, 'base64') : 'fail'
}
const account = (id: string) => {
  const found = recorded.accounts.find((item) => item.account === id)
  return found
    ? {
        thresholds: { low_threshold: found.thresholds.low, med_threshold: found.thresholds.med, high_threshold: found.thresholds.high },
        signers: found.signers.map(({ signer, weight, type }) => ({ key: signer, weight, type })),
      }
    : null
}

const realFetch = global.fetch
beforeEach(() => {
  answerSimulations(onMainnet)
  answerLedgerEntries((contract) => {
    const found = recorded.entries.find((item) => item.contract === contract)
    return found ? xdr.LedgerEntryData.fromXDR(found.entry, 'base64') : null
  })
  answerHorizon(account)
})
afterEach(() => {
  jest.restoreAllMocks()
  global.fetch = realFetch
})

const labelsOf = async (pool: { id: string }) => {
  const labels = await readVenueLabels({ kind: 'pool', id: pool.id }, net)
  if (!labels) throw new Error('No labels.')
  return labels
}
const textOf = (labels: PlaceLabel[], id: LabelId) => labels.find((label) => label.id === id)?.text

const ORDER: LabelId[] = ['lent-out', 'size', 'safety-fund', 'listed', 'oracle', 'who-can-change', 'code-hash', 'money-goes', 'audits']

it('are all read for both pools, in order', async () => {
  for (const pool of [BLEND_FIXED_V21, BLEND_FIXED_V2]) {
    const labels = await labelsOf(pool)
    expect(labels.map((label) => label.id)).toEqual(ORDER)
    expect(labels.filter((label) => label.unread)).toEqual([])
  }
})

it('never name testnet, its contracts, its asset, or Veil’s price guard, which Blend does not use', async () => {
  const testnetOnly = [
    TESTNET_PRICE_GUARD,
    BLEND_TESTNET_MOCK_ORACLE,
    BLEND_TEST_USDC.contract,
    DEFINDEX_USDC_VAULT_TESTNET.id,
    ...BLEND_LENDING_POOLS_TESTNET.flatMap((pool) => [pool.id, pool.factory]),
  ]
  for (const pool of [BLEND_FIXED_V21, BLEND_FIXED_V2]) {
    const all = JSON.stringify(await labelsOf(pool))
    expect(all).not.toMatch(/testnet|Blend test|price guard|the guard|oraclemock/i)
    expect(testnetOnly.filter((id) => all.includes(id))).toEqual([])
  }
})

it('give a command that repeats each read on mainnet', async () => {
  const labels = await labelsOf(BLEND_FIXED_V21)
  const commands = labels.flatMap((label) => label.reads).map((read) => read.command).filter((command) => command.startsWith('stellar '))
  expect(commands.length).toBeGreaterThan(8)
  for (const command of commands) {
    expect(command).toContain('--rpc-url https://mainnet.sorobanrpc.com --network-passphrase "Public Global Stellar Network ; September 2015"')
  }
})

describe('Fixed v2.1', () => {
  it('says who lists it: Blend’s page names the factory and no pool, and the factory answers for this one', async () => {
    const label = (await labelsOf(BLEND_FIXED_V21)).find((item) => item.id === 'listed')
    expect(label?.title).toBe("Deployed by Blend's factory")
    expect(label?.text).toBe(
      "Blend's documentation names CACU…63AL as its v2.1 pool factory on mainnet. It lists Blend's contracts, not pools, so it does not name Fixed v2.1. " +
        "That factory says it deployed this pool. It is in its backstop's reward zone, the pools that can earn BLND.",
    )
    expect(label?.reads.map((read) => read.returned)).toEqual([
      expect.stringContaining(BLEND_FIXED_V21.factory),
      'true',
      `["${BLEND_FIXED_V21.id}"]`,
    ])
    expect(label?.links).toEqual([{ title: 'Blend: mainnet deployments', url: BLEND_MAINNET_PAGE.url }])
  })

  it('says which oracle it uses, whose prices that passes on, and how they stand beside RedStone’s', async () => {
    const labels = await labelsOf(BLEND_FIXED_V21)
    const label = labels.find((item) => item.id === 'oracle')
    expect(label?.title).toMatch(/^Oracle (\d+(\.\d+)?% (above|below)|matches) RedStone's price$/)
    expect(label?.text).toMatch(/^Fixed v2\.1 prices XLM at \$0\.1\d{3}, from its oracle CCVT…OATS\./)
    expect(label?.text).toContain(`That oracle takes its prices from one source, Reflector's feed, CAFJ…4DLN. RedStone, which the pool does not use, has $0.1`)
    const returned = label?.reads.map((read) => read.returned).join(' ')
    expect(returned).toContain(REFLECTOR_MAINNET)
    expect(label?.reads.some((read) => read.command.includes(REDSTONE_MAINNET))).toBe(true)
  })

  it('says it runs Blend’s release, and leaves out the list that is for testnet', async () => {
    const label = (await labelsOf(BLEND_FIXED_V21)).find((item) => item.id === 'code-hash')
    expect(label?.title).toBe("Code matches Blend's release")
    expect(label?.text).toBe(
      'Fixed v2.1 runs code a41f…350e. That is the SHA-256 of pool_v2.0.0.wasm in Blend\'s GitHub release v2.0.0_pool_cli22.0.1, ' +
        'which Veil hashed on 18 December 2026 and the pool hash its factory, CACU…63AL, deploys.',
    )
  })

  it('says a contract is its admin, what that can do, and how many keys its owner needs', async () => {
    const text = textOf(await labelsOf(BLEND_FIXED_V21), 'who-can-change')
    expect(text).toContain("the pool's status can be set, and none of the pool's settings or reserves can be changed.")
    expect(text).toContain('needs 4 of its 7 signers to act')
  })

  it('says what is free, that a larger withdrawal waits, and what it lends', async () => {
    const labels = await labelsOf(BLEND_FIXED_V21)
    expect(textOf(labels, 'size')).toMatch(/A larger withdrawal waits until borrowers repay or others lend more\.$/)
    expect(textOf(labels, 'money-goes')).toMatch(/The pool lends 3 assets: XLM, USDC and EURC\.$/)
  })
})

describe('Fixed V2', () => {
  it('says that Blend’s own list names it, that its admin cannot act, and that its safety fund is worth nothing', async () => {
    const labels = await labelsOf(BLEND_FIXED_V2)
    expect(labels.map((label) => label.title)).toEqual(
      expect.arrayContaining(["On Blend's own list", 'Its admin cannot act', 'Its safety fund is worth nothing now']),
    )
    expect(textOf(labels, 'listed')).toBe(
      "Blend's list of its mainnet contracts names this pool, as FixedV2, and its factory, CDSY…4QSU. That factory says it deployed this pool. " +
        "It is not in its backstop's reward zone, the pools that can earn BLND.",
    )
    expect(labels.find((label) => label.id === 'listed')?.links).toEqual([{ title: "Blend's mainnet contracts (blend-utils)", url: BLEND_MAINNET_LIST.page }])
    expect(textOf(labels, 'lent-out')).toBe('0.22% of the USDC in Fixed V2 is lent out. New borrowing is paused there now.')
    expect(textOf(await labelsOf(BLEND_FIXED_V21), 'lent-out')).toMatch(/Borrowers can take up to 90% of it\.$/)
    expect(textOf(labels, 'who-can-change')).toContain('could change the pool\'s settings')
  })
})

it('guess nothing when a read fails: the label says so', async () => {
  jest.restoreAllMocks()
  answerLedgerEntries(() => null)
  answerSimulations(() => 'fail')
  answerHorizon(() => null)
  const labels = await labelsOf(BLEND_FIXED_V21)
  expect(labels.filter((label) => !label.unread).map((label) => label.id)).toEqual(['audits'])
})

it('has none for a testnet place on mainnet, or a mainnet place on testnet', async () => {
  const testnet = { ...net, networkPassphrase: 'Test SDF Network ; September 2015' }
  expect(await readVenueLabels({ kind: 'pool', id: BLEND_LENDING_POOLS_TESTNET[0].id }, net)).toBeNull()
  expect(await readVenueLabels({ kind: 'vault', id: DEFINDEX_USDC_VAULT_TESTNET.id }, net)).toBeNull()
  expect(await readVenueLabels({ kind: 'pool', id: BLEND_FIXED_V21.id }, testnet)).toBeNull()
})
