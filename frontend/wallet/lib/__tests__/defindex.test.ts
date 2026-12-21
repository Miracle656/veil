/**
 * @jest-environment node
 *
 * Reading DeFindex's USDC vault on testnet, from what it and its strategy
 * answered on 18 December 2026 (fixtures/yield).
 */
import { Keypair, StrKey, nativeToScVal, xdr } from '@stellar/stellar-sdk'

import {
  parseManagedFunds,
  parseStrategyTarget,
  parseUpgradable,
  parseVaultAssets,
  parseVaultFees,
  readManagedFunds,
  readStrategyTarget,
  readVaultHolding,
  readVaultRoles,
} from '../defindex'
import { parseContractInstance } from '../sorobanRead'
import { BLEND_LENDING_POOLS_TESTNET, BLEND_TEST_USDC, DEFINDEX_USDC_VAULT_TESTNET } from '../yield/testnet'
import {
  answerLedgerEntries,
  answerSimulations,
  asJson,
  recordedEntry,
  recordedNative,
  withStorage,
} from './fixtures/yield/testnetChain'

const net = { rpcUrl: 'https://rpc.invalid', networkPassphrase: 'Test SDF Network ; September 2015' }
const vault = DEFINDEX_USDC_VAULT_TESTNET.id
const testnetV2 = BLEND_LENDING_POOLS_TESTNET[0]

/** The vault's one strategy, by the id its `get_assets` answer gives. */
function strategyOfVault(): string {
  const [usdc] = parseVaultAssets(recordedNative(vault, 'get_assets'))
  return usdc.strategies[0].strategy
}

/** The account the vault named as its manager. */
const managerOfVault = () => recordedNative(vault, 'get_manager') as string

afterEach(() => jest.restoreAllMocks())

describe('what the vault answered', () => {
  it('manages 4,648.90 of USDC (Blend test), all of it idle, none in its strategy', () => {
    const managed = parseManagedFunds(recordedNative(vault, 'fetch_total_managed_funds'))
    expect(managed).toHaveLength(1)
    const [usdc] = managed
    expect(usdc.asset).toBe(BLEND_TEST_USDC.contract)
    expect([usdc.idle, usdc.invested, usdc.total]).toEqual([46_488_982_308n, 0n, 46_488_982_308n])
    expect(usdc.strategies).toEqual([{ strategy: strategyOfVault(), amount: 0n, paused: false }])
  })

  it('takes a fee of 1% of its gains, and gives DeFindex 20% of that fee', () => {
    expect(parseVaultFees(recordedNative(vault, 'get_fees'))).toEqual({ vaultFeeBps: 100, protocolShareBps: 2000 })
  })

  it('names its one strategy for the asset', () => {
    const assets = parseVaultAssets(recordedNative(vault, 'get_assets'))
    expect(assets.map(({ asset, strategies }) => [asset, strategies.map(({ name, paused }) => [name, paused])])).toEqual([
      [BLEND_TEST_USDC.contract, [['USDC Blend Strategy', false]]],
    ])
    expect(StrKey.isValidContract(strategyOfVault())).toBe(true)
  })

  it('keeps Upgradable set in its instance storage', () => {
    expect(parseUpgradable(parseContractInstance(recordedEntry(vault)))).toBe(true)
    expect(parseUpgradable(parseContractInstance(withStorage(vault, 'Upgradable', xdr.ScVal.scvBool(false))))).toBe(false)
  })

  it('is upgradable without the flag, as DeFindex reads a vault that has none', () => {
    expect(parseUpgradable(parseContractInstance(withStorage(vault, 'Upgradable', null)))).toBe(true)
  })

  it('will not guess from a flag that is not true or false', () => {
    expect(() => parseUpgradable({ wasmHash: null, storage: { Upgradable: 1 } })).toThrow('unexpected shape (Upgradable)')
  })
})

describe('its strategy', () => {
  it('lends USDC (Blend test) to TestnetV2, reserve 3, with the vault’s manager as its keeper', () => {
    const strategy = strategyOfVault()
    const target = parseStrategyTarget(strategy, parseContractInstance(recordedEntry(strategy)))
    expect(target).toEqual({
      strategy,
      asset: BLEND_TEST_USDC.contract,
      pool: testnetV2.id,
      reserveIndex: 3,
      keeper: managerOfVault(),
      wasmHash: expect.stringMatching(/^[0-9a-f]{64}$/),
    })
    expect(testnetV2.name).toBe('TestnetV2')
  })

  it('is read from the ledger, and the read throws when the entry is not there', async () => {
    const strategy = strategyOfVault()
    const asked = answerLedgerEntries()
    expect((await readStrategyTarget(strategy, net)).pool).toBe(testnetV2.id)
    expect(asked).toEqual([strategy])

    answerLedgerEntries(() => null)
    await expect(readStrategyTarget(strategy, net)).rejects.toThrow(`DeFindex contract ${strategy} could not be read.`)
  })

  it('will not read a strategy without a Config', () => {
    expect(() => parseStrategyTarget('CSTRATEGY', { wasmHash: null, storage: {} })).toThrow('unexpected shape (strategy Config)')
  })
})

describe('reading the vault', () => {
  it('reads what it manages by simulation', async () => {
    const asked = answerSimulations()
    const [usdc] = await readManagedFunds(vault, net)
    expect(usdc.total).toBe(46_488_982_308n)
    expect(asked.map(({ contract, fn }) => [contract, fn])).toEqual([[vault, 'fetch_total_managed_funds']])
  })

  it('throws when the vault does not answer, asked twice, rather than read it as empty', async () => {
    const asked = answerSimulations(() => 'fail')
    await expect(readManagedFunds(vault, net)).rejects.toThrow(`DeFindex contract ${vault} did not answer fetch_total_managed_funds.`)
    expect(asked).toHaveLength(2)
  })

  it('asks once more when the first read did not answer, and takes the second answer', async () => {
    let calls = 0
    const asked = answerSimulations(() => (calls++ === 0 ? 'fail' : undefined))
    const [usdc] = await readManagedFunds(vault, net)
    expect(usdc.total).toBe(46_488_982_308n)
    expect(asked.map(({ fn }) => fn)).toEqual(['fetch_total_managed_funds', 'fetch_total_managed_funds'])
  })

  it('finds one account in every role, and that account can replace the code', async () => {
    answerSimulations()
    answerLedgerEntries()
    const manager = managerOfVault()
    expect(StrKey.isValidEd25519PublicKey(manager)).toBe(true)
    expect(await readVaultRoles(vault, net)).toEqual({
      manager,
      emergencyManager: manager,
      rebalanceManager: manager,
      feeReceiver: manager,
      upgradable: true,
      upgrader: manager,
      wasmHash: expect.stringMatching(/^[0-9a-f]{64}$/),
    })
  })

  it('finds nobody who can replace the code of a vault that is not upgradable', async () => {
    answerSimulations()
    answerLedgerEntries((contract) => (contract === vault ? withStorage(vault, 'Upgradable', xdr.ScVal.scvBool(false)) : undefined))
    expect(await readVaultRoles(vault, net)).toMatchObject({ upgradable: false, upgrader: null })
  })

  it("reads a holder's shares and what they are worth", async () => {
    const holder = Keypair.random().publicKey()
    const asked = answerSimulations((call) =>
      call.fn === 'balance' && call.args === asJson([holder]) ? nativeToScVal(10_000_000n, { type: 'i128' }) : undefined,
    )
    expect(await readVaultHolding(vault, holder, net)).toEqual({ shares: 10_000_000n, worth: [10_005_146n] })
    expect(asked.map(({ fn, args }) => [fn, args])).toEqual([
      ['balance', asJson([holder])],
      ['get_asset_amounts_per_shares', asJson(['10000000'])],
    ])
  })

  it('reads no worth for a holder with no shares, and does not ask for it', async () => {
    const asked = answerSimulations()
    expect(await readVaultHolding(vault, managerOfVault(), net)).toEqual({ shares: 0n, worth: [] })
    expect(asked.map(({ fn }) => fn)).toEqual(['balance'])
  })
})

describe('answers in another shape', () => {
  it('are refused, not guessed at', () => {
    expect(() => parseManagedFunds([{ asset: BLEND_TEST_USDC.contract }])).toThrow('unexpected shape (idle_amount)')
    expect(() => parseManagedFunds(null)).toThrow('unexpected shape (managed funds)')
    expect(() => parseVaultFees([100])).toThrow('unexpected shape (protocol fee)')
    expect(() => parseVaultAssets([{ address: BLEND_TEST_USDC.contract, strategies: [{ address: 'C1' }] }])).toThrow(
      'unexpected shape (strategy paused)',
    )
  })
})
