/**
 * @jest-environment node
 *
 * The labels on each place of the yield screen, and the reads behind each,
 * from what testnet and Horizon answered on 18 December 2026 (fixtures/yield).
 */
// The SDK ships as ES modules, which this test runner does not load. Labels
// read the pools by simulation and ledger reads, never through it.
jest.mock('@blend-capital/blend-sdk', () => ({
  PoolV1: {},
  PoolV2: {},
  PoolContractV1: class {},
  PoolContractV2: class {},
  RequestType: {},
}))

import { Address, Keypair, xdr } from '@stellar/stellar-sdk'

import { parseVaultAssets } from '../defindex'
import { TESTNET_PRICE_GUARD } from '../priceGuard'
import { SIMULATION_SOURCE, type Sep40Price } from '../sep40'
import { parseContractInstance } from '../sorobanRead'
import {
  BLEND_AUDITS,
  BLEND_POOL_RELEASE,
  BLEND_TESTNET_LIST,
  DEFINDEX_AUDITS,
  DEFINDEX_PUBLISHED,
  describeGap,
  instanceCommand,
  invokeCommand,
  keysNeeded,
  parseHorizonAccount,
  percent,
  readPoolLabels,
  readVaultLabels,
  readVenueLabels,
  reserveTotals,
  showValue,
  signersText,
  type AccountSigners,
  type LabelId,
  type PlaceLabel,
} from '../yield/labels'
import {
  BLEND_LENDING_POOLS_TESTNET,
  BLEND_TEST_USDC,
  BLEND_TESTNET_MOCK_ORACLE,
  DEFINDEX_USDC_VAULT_TESTNET,
  TESTNET_XLM_CONTRACT,
} from '../yield/testnet'
import {
  answerHorizon,
  answerLedgerEntries,
  answerSimulations,
  horizonAccount,
  recordedEntry,
  recordedNative,
  withCode,
  withStorage,
} from './fixtures/yield/testnetChain'

const net = {
  rpcUrl: 'https://rpc.invalid',
  networkPassphrase: 'Test SDF Network ; September 2015',
  horizonUrl: 'https://horizon.invalid',
}
const [v2, v21] = BLEND_LENDING_POOLS_TESTNET
const vault = DEFINDEX_USDC_VAULT_TESTNET.id
const usdc = BLEND_TEST_USDC

/** As the labels write an id: its first and last four characters. */
const short = (id: string) => `${id.slice(0, 4)}…${id.slice(-4)}`

/** The command that repeats a simulated call. */
const invoked = (contract: string, rest: string) =>
  `stellar contract invoke --network testnet --source ${SIMULATION_SOURCE} --send=no --id ${contract} -- ${rest}`

const ORDER: LabelId[] = ['lent-out', 'size', 'safety-fund', 'oracle', 'who-can-change', 'code-hash', 'money-goes', 'audits']

function labelOf(labels: PlaceLabel[], id: LabelId): PlaceLabel {
  const label = labels.find((item) => item.id === id)
  if (!label) throw new Error(`No ${id} label.`)
  return label
}

/** The vault's one strategy, by the id its `get_assets` answer gives. */
const strategyOfVault = () => parseVaultAssets(recordedNative(vault, 'get_assets'))[0].strategies[0].strategy

const realFetch = global.fetch

beforeEach(() => {
  answerSimulations()
  answerLedgerEntries()
  answerHorizon()
})

afterEach(() => {
  jest.restoreAllMocks()
  global.fetch = realFetch
})

describe("TestnetV2's labels", () => {
  it('are the eight, in order, each read', async () => {
    const labels = await readPoolLabels(v2, net)
    expect(labels.map((label) => label.id)).toEqual(ORDER)
    expect(labels.map((label) => [label.title, label.unread])).toEqual([
      ['84.59% lent out', false],
      ['179,356.33 in, 27,633.13 free', false],
      ['Safety fund takes 10% of interest', false],
      ["Oracle 259.87% above Veil's guard", false],
      ['One key can change it', false],
      ["Code matches Blend's release", false],
      ['Lent to its borrowers', false],
      ['Audited: Code4rena, Certora', false],
    ])
  })

  it('say how much of it is lent out, how that was worked out, and the call that read it', async () => {
    const label = labelOf(await readPoolLabels(v2, net), 'lent-out')
    expect(label.text).toBe('84.59% of the USDC (Blend test) in TestnetV2 is lent out. Borrowers can take up to 95% of it.')
    expect(label.working).toBe(
      'Lent: d_supply × d_rate ÷ 10^12 = 151,723.19. Supplied: b_supply × b_rate ÷ 10^12 = 179,356.33. ' +
        '151,723.19 ÷ 179,356.33 = 84.59%. max_util 9500000 ÷ 10^7 = 95%.',
    )
    expect(label.reads).toHaveLength(1)
    expect(label.reads[0].command).toBe(invoked(v2.id, `get_reserve --asset ${usdc.contract}`))
    expect(label.reads[0].returned).toContain('"b_rate":"1079905665484"')
    expect(label.reads[0].returned).toContain('"max_util":9500000')
  })

  it('say how big it is and how much of it can be withdrawn now', async () => {
    expect(labelOf(await readPoolLabels(v2, net), 'size').text).toBe(
      'TestnetV2 holds 179,356.33 USDC (Blend test), interest included. 27,633.13 of it is not lent out: that much can be withdrawn now.',
    )
  })

  it('say what its safety fund holds, and what it takes', async () => {
    const backstop = parseContractInstance(recordedEntry(v2.id)).storage.Backstop as string
    const label = labelOf(await readPoolLabels(v2, net), 'safety-fund')
    expect(label.text).toBe(
      `Its safety fund is Blend's backstop, ${short(backstop)}: if borrowers do not repay, it pays first. ` +
        'For TestnetV2 it holds 55,922.95 backstop tokens, which it prices at 2.9617 USDC each: 165,629.00 USDC in all. ' +
        'It takes 10% of the interest borrowers pay. 4.15% of it is queued to leave.',
    )
    expect(label.reads.map((read) => read.command)).toEqual([instanceCommand(v2.id), invoked(backstop, `pool_data --pool ${v2.id}`)])
  })

  it("set its oracle's XLM price against Veil's price guard", async () => {
    const label = labelOf(await readPoolLabels(v2, net), 'oracle')
    expect(label.text).toBe(
      `TestnetV2 prices XLM at $0.4200, from its oracle ${short(BLEND_TESTNET_MOCK_ORACLE)}. Veil's price guard has $0.1167. ` +
        "The pool's price is 259.87% above the guard's, 3.60 times it. " +
        `Blend's own list of its testnet contracts names this oracle "oraclemock". ` +
        "The pool prices borrowers' collateral and debts at its oracle's prices, to decide who can be liquidated. " +
        'A wrong price can leave debts unpaid: the safety fund covers them first, and suppliers bear what it cannot.',
    )
    expect(label.working).toBe("(4200000 ÷ 10^7) against (11670717538657 ÷ 10^14): 25987 basis points of the guard's price.")
    const xlm = `--asset '{"Stellar":"${TESTNET_XLM_CONTRACT}"}'`
    expect(label.reads.map((read) => read.command)).toEqual(
      expect.arrayContaining([
        invoked(BLEND_TESTNET_MOCK_ORACLE, `lastprice ${xlm}`),
        invoked(BLEND_TESTNET_MOCK_ORACLE, 'decimals'),
        invoked(TESTNET_PRICE_GUARD, `lastprice ${xlm}`),
        invoked(TESTNET_PRICE_GUARD, 'decimals'),
      ]),
    )
    expect(label.links).toEqual([{ title: "Blend's testnet contracts (blend-utils)", url: BLEND_TESTNET_LIST.page }])
  })

  it('say one key can change it, and that the same key issues the test USDC', async () => {
    const label = labelOf(await readPoolLabels(v2, net), 'who-can-change')
    expect(label.text).toBe(
      `Its admin, ${short(usdc.issuer)}, can change the pool's settings, its reserves and its status, and hand the pool to a new admin. ` +
        'That admin is a single key: one signature is enough to act for it. The same key issues USDC (Blend test). ' +
        'Nobody can replace its code: the pool has no upgrade function.',
    )
    const horizon = label.reads.find((read) => read.command === `https://horizon.invalid/accounts/${usdc.issuer}`)
    expect(horizon?.returned).toBe(`signers: ${usdc.issuer} weight 1; thresholds: low 0, medium 0, high 0`)
    expect(label.reads.map((read) => read.command)).toContain(`stellar contract info interface --network testnet --id ${v2.id}`)
  })

  it('say how many signers its admin needs when one key is not enough', async () => {
    const others = [Keypair.random().publicKey(), Keypair.random().publicKey()]
    answerHorizon((id) =>
      id === usdc.issuer
        ? {
            thresholds: { low_threshold: 1, med_threshold: 2, high_threshold: 3 },
            signers: [usdc.issuer, ...others].map((signer) => ({ key: signer, weight: 1, type: 'ed25519_public_key' })),
          }
        : undefined,
    )
    const label = labelOf(await readPoolLabels(v2, net), 'who-can-change')
    expect(label.title).toBe('Its admin needs 2 of its 3 signers')
    expect(label.text).toContain('That admin needs 2 of its 3 signers to act.')
  })

  it("say its code is Blend's release, as Blend lists it and as its factory deploys it", async () => {
    const label = labelOf(await readPoolLabels(v2, net), 'code-hash')
    expect(label.text).toBe(
      `TestnetV2 runs code ${short(BLEND_POOL_RELEASE.sha256)}. That is the SHA-256 of pool_v2.0.0.wasm in Blend's GitHub release ` +
        'v2.0.0_pool_cli22.0.1, which Veil hashed on 18 December 2026, the lendingPoolV2 hash Blend lists in blend-utils ' +
        `and the pool hash its factory, ${short(v2.factory)}, deploys.`,
    )
    const hash = BLEND_POOL_RELEASE.sha256
    expect(label.working).toBe(`Running: ${hash}. Release: ${hash}. Factory: ${hash}.`)
    expect(label.reads.map((read) => read.command).slice(0, 2)).toEqual([instanceCommand(v2.id), instanceCommand(v2.factory)])
  })

  it('say so when it runs other code, and lean on no function list for that code', async () => {
    answerLedgerEntries((contract) => (contract === v2.id ? withCode(v2.id, Buffer.alloc(32, 7)) : undefined))
    const labels = await readPoolLabels(v2, net)
    const code = labelOf(labels, 'code-hash')
    expect(code.title).toBe("Code differs from Blend's release")
    expect(code.text).toBe(
      "TestnetV2 runs code 0707…0707. It is not the SHA-256 of pool_v2.0.0.wasm in Blend's GitHub release " +
        'v2.0.0_pool_cli22.0.1, which Veil hashed on 18 December 2026, the lendingPoolV2 hash Blend lists in blend-utils ' +
        `and the pool hash its factory, ${short(v2.factory)}, deploys.`,
    )
    expect(labelOf(labels, 'who-can-change').text).toMatch(/Veil has no function list for the code it runs\.$/)
  })

  it('say when its factory could not be read', async () => {
    answerLedgerEntries((contract) => (contract === v2.factory ? null : undefined))
    const code = labelOf(await readPoolLabels(v2, net), 'code-hash')
    expect(code.title).toBe("Code matches Blend's release")
    expect(code.text).toMatch(
      /which Veil hashed on 18 December 2026 and the lendingPoolV2 hash Blend lists in blend-utils\. Its factory, .+, could not be read\.$/,
    )
  })

  it('say who its money is lent to, and which assets it lends', async () => {
    const [, second, third] = recordedNative(v2.id, 'get_reserve_list') as string[]
    expect(labelOf(await readPoolLabels(v2, net), 'money-goes').text).toBe(
      'It is lent to people who borrow it from TestnetV2, against collateral they keep in the pool. ' +
        `The pool lends 4 assets: XLM, ${short(second)}, ${short(third)} and USDC (Blend test).`,
    )
  })

  it('link its audits, and say they are not matched to the code it runs', async () => {
    const label = labelOf(await readPoolLabels(v2, net), 'audits')
    expect(label.text).toMatch(/Veil has not matched these reports to the code TestnetV2 runs\.$/)
    expect(label.links.slice(0, BLEND_AUDITS.length)).toEqual(BLEND_AUDITS)
  })

  it('make each read once, however many labels rest on it', async () => {
    const calls = answerSimulations()
    const entries = answerLedgerEntries()
    const accounts = answerHorizon()
    await readPoolLabels(v2, net)
    expect(calls.filter(({ fn }) => fn === 'get_reserve')).toHaveLength(1)
    expect(entries.filter((contract) => contract === v2.id)).toHaveLength(1)
    expect(accounts).toEqual([`https://horizon.invalid/accounts/${usdc.issuer}`])
  })

  it('say a read gave no answer, and guess nothing, when the RPC cannot be reached', async () => {
    answerSimulations(() => new Error('connect ECONNREFUSED'))
    answerLedgerEntries(() => null)
    const labels = await readPoolLabels(v2, net)
    expect(labels.map((label) => [label.id, label.unread])).toEqual(ORDER.map((id) => [id, id !== 'audits']))
    const lent = labelOf(labels, 'lent-out')
    expect(lent.title).toBe('Lent out: not read')
    expect(lent.text).toBe('Could not read how much of TestnetV2 is lent out just now.')
    expect(lent.reads[0].returned).toBe('No answer: connect ECONNREFUSED')
    expect(labelOf(labels, 'code-hash').reads[0].returned).toBe('No answer: the entry could not be read.')
  })

  it("say so when Horizon gives no answer for the admin's signers", async () => {
    answerHorizon(() => null)
    const label = labelOf(await readPoolLabels(v2, net), 'who-can-change')
    expect(label.unread).toBe(true)
    expect(label.text).toBe("Could not read the signers of TestnetV2's admin just now.")
    expect(label.reads.map((read) => read.returned)).toContain('No answer: Horizon answered 404.')
  })
})

describe("Testnet v2.1's labels", () => {
  it('give its own figures', async () => {
    const labels = await readPoolLabels(v21, net)
    expect(labels.map((label) => [label.title, label.unread])).toEqual([
      ['85.15% lent out', false],
      ['116,146.61 in, 17,251.26 free', false],
      ['Safety fund takes 10% of interest', false],
      ["Oracle 259.87% above Veil's guard", false],
      ['One key can set its status', false],
      ["Code matches Blend's release", false],
      ['Lent to its borrowers', false],
      ['Audited: Code4rena, Certora', false],
    ])
    const fund = labelOf(labels, 'safety-fund').text
    expect(fund).toContain('For Testnet v2.1 it holds 611.66 backstop tokens, which it prices at 34.1615 USDC each: 20,895.23 USDC in all.')
    expect(fund).toMatch(/0\.85% of it is queued to leave\.$/)
  })

  it('say its admin is a contract that can only set its status, owned by one key', async () => {
    const admin = recordedNative(v21.id, 'get_admin') as string
    const owner = recordedNative(admin, 'get_owner') as string
    const label = labelOf(await readPoolLabels(v21, net), 'who-can-change')
    expect(label.text).toBe(
      `Its admin is a contract, ${short(admin)}. That contract's functions are get_owner, set_status(pool, pool_status), ` +
        'accept_admin(pool), __constructor(owner), accept_ownership, renounce_ownership, transfer_ownership: ' +
        "through it, the pool's status can be set, and none of the pool's settings or reserves can be changed. " +
        `The contract's owner, ${short(owner)}, is a single key: one signature is enough to act for it. ` +
        'Nobody can replace its code: the pool has no upgrade function.',
    )
    expect(label.reads.map((read) => read.command)).toEqual(
      expect.arrayContaining([
        instanceCommand(admin),
        invokeCommand(admin, 'get_owner'),
        `https://horizon.invalid/accounts/${owner}`,
        `stellar contract info interface --network testnet --id ${admin}`,
      ]),
    )
  })
})

describe("the DeFindex vault's labels", () => {
  it('are the eight, in order, each read', async () => {
    const labels = await readVaultLabels(net)
    expect(labels.map((label) => label.id)).toEqual(ORDER)
    expect(labels.map((label) => [label.title, label.unread])).toEqual([
      ['None lent out', false],
      ['4,648.90 in, all idle', false],
      ["Safety fund: TestnetV2's backstop", false],
      ["Its pool's oracle 259.87% above Veil's guard", false],
      ['One key can change it, code included', false],
      ["Code matches DeFindex's published hashes", false],
      ['All idle in the vault', false],
      ['Audited: OtterSec; its pool: Code4rena, Certora', false],
    ])
  })

  it('say none of its money is lent out: all of it sits idle', async () => {
    const labels = await readVaultLabels(net)
    expect(labelOf(labels, 'lent-out').text).toBe('None of it is lent out: all 4,648.90 USDC (Blend test) sits idle in the vault.')
    expect(labelOf(labels, 'size').text).toBe(
      'The vault holds 4,648.90 USDC (Blend test). All of it is idle: in the vault itself, not in a strategy.',
    )
  })

  it("look through its strategy to TestnetV2's safety fund and oracle", async () => {
    const backstop = parseContractInstance(recordedEntry(v2.id)).storage.Backstop as string
    const labels = await readVaultLabels(net)
    expect(labelOf(labels, 'safety-fund').text).toBe(
      "What sits idle in the vault is not lent. What it puts in its strategy is lent in TestnetV2, whose safety fund is Blend's " +
        `backstop ${short(backstop)}: it pays first if borrowers there do not repay, and takes 10% of the interest they pay. ` +
        "None of the vault's money is there now.",
    )
    const oracle = labelOf(labels, 'oracle').text
    expect(oracle).toMatch(/^The vault's strategy lends in TestnetV2\. TestnetV2 prices XLM at \$0\.4200/)
    expect(oracle).toContain("The pool's price is 259.87% above the guard's, 3.60 times it.")
    expect(oracle).toMatch(/None of the vault's money is in that pool now\.$/)
  })

  it('say one key holds every role and can replace its code', async () => {
    const manager = recordedNative(vault, 'get_manager') as string
    const label = labelOf(await readVaultLabels(net), 'who-can-change')
    expect(label.text).toBe(
      `One account holds every role: ${short(manager)} is its manager, emergency manager, rebalance manager and fee receiver. ` +
        "As manager it can move the vault's money between idle and its strategies, and change the vault's fee and roles. " +
        'The vault is upgradable: its manager can replace its code with other code. ' +
        `${short(manager)} is a single key: one signature is enough to act for it. ` +
        `Its strategy, ${short(strategyOfVault())}, has no upgrade function.`,
    )
    expect(label.working).toBe("Upgradable in the vault's instance storage: true.")
  })

  it('say when its code cannot be replaced', async () => {
    answerLedgerEntries((contract) => (contract === vault ? withStorage(vault, 'Upgradable', xdr.ScVal.scvBool(false)) : undefined))
    const label = labelOf(await readVaultLabels(net), 'who-can-change')
    expect(label.title).toBe('One key manages it')
    expect(label.text).toContain('Its code cannot be replaced: the vault is not upgradable.')
    expect(label.working).toBe("Upgradable in the vault's instance storage: false.")
  })

  it('name each role when different accounts hold them', async () => {
    const emergency = Keypair.random().publicKey()
    answerSimulations((call) =>
      call.contract === vault && call.fn === 'get_emergency_manager' ? new Address(emergency).toScVal() : undefined,
    )
    answerHorizon((id) => (id === emergency ? null : undefined))
    const text = labelOf(await readVaultLabels(net), 'who-can-change').text
    expect(text).toContain(`Its emergency manager, ${short(emergency)}, can pull a strategy's money back into the vault and pause a strategy.`)
    expect(text).toContain(`The signers of ${short(emergency)} could not be read.`)
    expect(text).not.toContain('One account holds every role')
  })

  it("say its code and its strategy's are the hashes DeFindex publishes", async () => {
    expect(labelOf(await readVaultLabels(net), 'code-hash').text).toBe(
      `The vault runs code ${short(DEFINDEX_PUBLISHED.vault)}, the hash DeFindex publishes for its vault. ` +
        `Its strategy, ${short(strategyOfVault())}, runs ${short(DEFINDEX_PUBLISHED.blendStrategy)}, ` +
        "the hash published for DeFindex's Blend strategy. DeFindex publishes them in public/testnet.contracts.json.",
    )
  })

  it('say so when its code is not the published one', async () => {
    answerLedgerEntries((contract) => (contract === vault ? withCode(vault, Buffer.alloc(32, 255)) : undefined))
    const label = labelOf(await readVaultLabels(net), 'code-hash')
    expect(label.title).toBe("Code differs from DeFindex's published hashes")
    expect(label.text).toMatch(new RegExp(`^The vault runs code ffff…ffff, not the ${short(DEFINDEX_PUBLISHED.vault)} DeFindex publishes`))
  })

  it('say where its money is, where its strategy would lend it, and its fee', async () => {
    expect(labelOf(await readVaultLabels(net), 'money-goes').text).toBe(
      'All 4,648.90 sits idle in the vault. ' +
        `Its one strategy is USDC Blend Strategy (${short(strategyOfVault())}), which supplies USDC (Blend test) to TestnetV2 ` +
        `(${short(v2.id)}), reserve 3, holds none of the vault's money now. ` +
        'Its fee is 1% of what it earns, and DeFindex takes 20% of that fee.',
    )
  })

  it('link its audits', async () => {
    const label = labelOf(await readVaultLabels(net), 'audits')
    expect(label.links.slice(0, DEFINDEX_AUDITS.length)).toEqual(DEFINDEX_AUDITS)
    expect(label.text).toMatch(/Veil has not matched these reports to the code deployed here\.$/)
    // Halborn's report in DeFindex's folder is about two other strategies: named, and not counted for this vault.
    expect(label.text).toContain(
      "Halborn's assessment from August 2026 of two other DeFindex strategies, for Kinetic and for Etherfuse's stablebonds. " +
        'This vault does not use them, so that assessment is not counted here.',
    )
    expect(label.title).not.toMatch(/Halborn/)
    expect(DEFINDEX_AUDITS.map((link) => link.url)).toContain(
      'https://github.com/defindex-io/stellar-contracts/blob/main/docs/audits/2026_09_07_halborn_stellar_strategies_audit.pdf',
    )
  })

  it('say what could not be read, and guess nothing, when the vault does not answer', async () => {
    answerSimulations(() => 'fail')
    const labels = await readVaultLabels(net)
    expect(labels.filter((label) => label.unread).map((label) => label.id)).toEqual([
      'lent-out',
      'size',
      'safety-fund',
      'oracle',
      'who-can-change',
      'money-goes',
    ])
    expect(labelOf(labels, 'lent-out').text).toBe('Could not read what the vault manages just now.')
    expect(labelOf(labels, 'lent-out').reads[0].returned).toBe('No answer: the call failed.')
  })
})

describe('labels by place', () => {
  it('are read for the two testnet pools and the vault, and for nothing else', async () => {
    expect((await readVenueLabels({ kind: 'pool', id: v21.id }, net))?.map((label) => label.id)).toEqual(ORDER)
    expect((await readVenueLabels({ kind: 'vault', id: vault }, net))?.map((label) => label.id)).toEqual(ORDER)
    expect(await readVenueLabels({ kind: 'pool', id: vault }, net)).toBeNull()
    expect(await readVenueLabels({ kind: 'vault', id: v2.id }, net)).toBeNull()
  })
})

describe('the words and figures labels are made of', () => {
  it('write a share as a percentage, without trailing zeros', () => {
    expect(percent(0.845931)).toBe('84.59%')
    expect(percent(0.1)).toBe('10%')
    expect(percent(0.041466)).toBe('4.15%')
    expect(percent(0.105)).toBe('10.5%')
    expect(percent(0)).toBe('0%')
    expect(percent(1)).toBe('100%')
  })

  it("describe a price's gap from the guard's", () => {
    const oracle: Sep40Price = { price: 4_200_000n, timestamp: 0, decimals: 7 }
    const guard: Sep40Price = { price: 11_670_717_538_657n, timestamp: 0, decimals: 14 }
    expect(describeGap(oracle, guard)).toEqual({ bps: 25_987n, words: "259.87% above the guard's, 3.60 times it", short: '259.87% above' })
    expect(describeGap(guard, oracle)).toEqual({ bps: -7_221n, words: "72.21% below the guard's", short: '72.21% below' })
    const ten: Sep40Price = { price: 10_000_000_000_000n, timestamp: 0, decimals: 14 }
    expect(describeGap({ ...ten, price: 15_000_000_000_000n }, ten).words).toBe("50% above the guard's")
    expect(describeGap({ ...ten, price: 20_000_000_000_000n }, ten).words).toBe("100% above the guard's, 2.00 times it")
    expect(describeGap(oracle, { ...oracle })).toEqual({ bps: 0n, words: "the same as the guard's, to 0.01%", short: 'matches' })
  })

  it('count the signers an account needs to act', () => {
    const account = (med: number, weights: number[]): AccountSigners => ({
      thresholds: { low: 0, med, high: 0 },
      signers: weights.map((weight, i) => ({ signer: `signer-${i}`, weight, type: 'ed25519_public_key' })),
    })
    expect(keysNeeded(account(0, [1]))).toBe(1)
    expect(signersText(account(0, [1]))).toBe('is a single key: one signature is enough to act for it')
    expect(keysNeeded(account(2, [1, 1, 1]))).toBe(2)
    expect(signersText(account(2, [1, 1, 1]))).toBe('needs 2 of its 3 signers to act')
    expect(keysNeeded(account(3, [0, 2, 1]))).toBe(2)
    expect(signersText(account(3, [0, 2, 1]))).toBe('needs 2 of its 2 signers to act')
    expect(keysNeeded(account(2, [2, 1]))).toBe(1)
    expect(keysNeeded(account(5, [1, 1]))).toBeNull()
    expect(signersText(account(5, [1, 1]))).toBe('cannot act at all: its signers together do not reach its threshold')
    expect(keysNeeded(account(0, [0]))).toBeNull()
  })

  it("read an account's signers as Horizon gives them", () => {
    expect(parseHorizonAccount(horizonAccount(usdc.issuer))).toEqual({
      thresholds: { low: 0, med: 0, high: 0 },
      signers: [{ signer: usdc.issuer, weight: 1, type: 'ed25519_public_key' }],
    })
    expect(parseHorizonAccount({ thresholds: {}, signers: [] })).toBeNull()
    expect(parseHorizonAccount({ status: 404 })).toBeNull()
    expect(parseHorizonAccount(null)).toBeNull()
  })

  it('show what a read returned: bigints as digits, bytes as hex', () => {
    expect(showValue(null)).toBe('nothing (None)')
    expect(showValue({ price: 4_200_000n, hash: Buffer.from([0, 15, 255]), list: [1n, 'a'] })).toBe(
      '{"price":"4200000","hash":"000fff","list":["1","a"]}',
    )
  })

  it('give commands that repeat each read with full ids, sending nothing', () => {
    expect(invokeCommand(v2.id, 'get_reserve_list')).toBe(
      `stellar contract invoke --network testnet --source ${SIMULATION_SOURCE} --send=no --id ${v2.id} -- get_reserve_list`,
    )
    expect(instanceCommand(vault)).toBe(`stellar ledger entry fetch contract-data --network testnet --contract ${vault} --instance --output json`)
  })

  it("work out a reserve's totals as the pool rounds them", () => {
    expect(reserveTotals(recordedNative(v2.id, 'get_reserve', [usdc.contract]))).toEqual({
      supply: 1_793_563_280_678n,
      borrowed: 1_517_231_938_705n,
      maxUtil: 0.95,
    })
    expect(reserveTotals({ config: {}, data: {} })).toBeNull()
    expect(reserveTotals(null)).toBeNull()
  })
})
