/**
 * @jest-environment node
 */

import { Keypair } from '@stellar/stellar-sdk'

import { KNOWN_SAC_CONTRACT_IDS } from '../assets'
import { assetOfContract, assetsOf, assetsToPrice, isRead, portfolioOf } from '../homePortfolio'
import { EMPTY_HOME, type Home } from '../homeSnapshot'
import { getNativeAssetContractId, getUsdcIssuer } from '../network'
import { BLEND_TEST_USDC } from '../yield/testnet'

const issuer = getUsdcIssuer()
const usdc = `USDC:${issuer}`
const home = (parts: Partial<Home>): Home => ({ ...EMPTY_HOME, ...parts })
const lent = (asset: string, deposited: string) => ({ asset, deposited }) as NonNullable<Home['lending']>[number]

describe('what the wallet holds', () => {
  it('is nothing at all until an account has been read, not a zero', () => {
    expect(isRead(EMPTY_HOME)).toBe(false)
    expect(assetsOf(EMPTY_HOME)).toEqual([])
  })

  it('adds up the wallet contract and the spending account', () => {
    const assets = assetsOf(home({
      contractXlm: 19,
      spendingXlm: 9995.5,
      contractAssets: [{ code: 'USDC', issuer, balance: '2.9996100' }],
      spendingAssets: [{ code: 'USDC', issuer, balance: '10.0000000' }],
    }))
    expect(assets).toEqual([
      { code: 'XLM', issuer: null, balance: '10014.5000000' },
      { code: 'USDC', issuer, balance: '12.9996100' },
    ])
  })

  it('shows one account while the other is still being read', () => {
    expect(assetsOf(home({ spendingXlm: 5 }))).toEqual([{ code: 'XLM', issuer: null, balance: '5.0000000' }])
  })
})

describe('assetOfContract', () => {
  it('names XLM and the assets Veil knows, and nothing else', () => {
    expect(assetOfContract(getNativeAssetContractId())).toEqual({ code: 'XLM', issuer: null })
    expect(assetOfContract(KNOWN_SAC_CONTRACT_IDS.testnet.USDC)).toEqual({ code: 'USDC', issuer })
    expect(assetOfContract(Keypair.random().publicKey())).toBeNull()
  })

  it("names Blend's test USDC on testnet, which the yield screen lends", () => {
    expect(assetOfContract(BLEND_TEST_USDC.contract)).toEqual({ code: 'USDC', issuer: BLEND_TEST_USDC.issuer })
  })
})

describe('what needs a price', () => {
  it('always asks for XLM, so its price is on its way before the balance is', () => {
    expect(assetsToPrice(EMPTY_HOME)).toEqual([{ code: 'XLM', issuer: null }])
  })

  it('asks once for an asset that is both held and lent', () => {
    const asked = assetsToPrice(home({
      spendingXlm: 1,
      spendingAssets: [{ code: 'USDC', issuer, balance: '1.0000000' }],
      lending: [lent(KNOWN_SAC_CONTRACT_IDS.testnet.USDC, '10000000'), lent(getNativeAssetContractId(), '10000000')],
    }))
    expect(asked).toEqual([{ code: 'XLM', issuer: null }, { code: 'USDC', issuer }])
  })
})

describe('portfolioOf', () => {
  const known = home({
    spendingXlm: 100,
    spendingAssets: [{ code: 'USDC', issuer, balance: '10.0000000' }],
    quotes: { XLM: { price: 0.1, at: 2000 }, [usdc]: { price: 1, at: 1000 } },
  })

  it('adds up what is held, dated at its oldest quote', () => {
    expect(portfolioOf(known)).toMatchObject({ totalUsd: 20, pricedAt: 1000 })
  })

  it('values lent XLM, which Blend names only by its contract', () => {
    const { totalUsd } = portfolioOf({ ...known, lending: [lent(getNativeAssetContractId(), '500000000')] })
    expect(totalUsd).toBeCloseTo(25)
  })

  it("values Blend's test USDC lent from the yield screen, at its test dollar", () => {
    const blendUsdc = `USDC:${BLEND_TEST_USDC.issuer}`
    const { totalUsd } = portfolioOf({
      ...known,
      lending: [lent(BLEND_TEST_USDC.contract, '200000000')],
      quotes: { ...known.quotes, [blendUsdc]: { price: 1, at: 1000 } },
    })
    expect(totalUsd).toBeCloseTo(40)
  })

  it('leaves out what has no price, and does not date the rest by it', () => {
    const portfolio = portfolioOf({ ...known, quotes: { XLM: { price: null, at: 1 }, [usdc]: { price: 1, at: 3000 } } })
    expect(portfolio).toMatchObject({ totalUsd: 10, pricedAt: 3000 })
  })
})
