// react-dom/server & @stellar/stellar-sdk need TextEncoder at module load; jsdom omits it.
import { TextEncoder, TextDecoder } from 'util'
Object.assign(globalThis, { TextEncoder, TextDecoder })

import fs from 'fs'
import path from 'path'
import * as React from 'react'
import { createElement } from 'react'
Object.assign(globalThis, { React })
import { renderToStaticMarkup } from 'react-dom/server'

import {
  collectLpPriceTargets,
  fetchHorizonLiquidityPool,
  filterPlainAssetBalances,
  formatPoolSharePct,
  formatUnderlyingValue,
  isLpShareBalance,
  loadLpPositions,
  parseLpShares,
  parsePoolReserveAsset,
  resolveLpPosition,
  resolveLpPositions,
  shortPoolId,
  type HorizonBalanceEntry,
  type HorizonLiquidityPoolRecord,
} from '../lpPositions'
import { buildPortfolio } from '../portfolio'
import { PortfolioSummary } from '@/components/PortfolioSummary'
import type { WalletAsset } from '@/lib/walletTypes'

const USDC_ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN'
const USDC_TESTNET_ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'
const AQUA_ISSUER = 'GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA'
const FAKE_USDC_ISSUER = 'GCOUNTERFEITISSUERADDRESS0000000000000000000000000000000'

const POOL_XLM_USDC      = '1'.repeat(64)
const POOL_XLM_FAKE_USDC = '2'.repeat(64)
const POOL_XLM_AQUA      = '3'.repeat(64)
const POOL_UNKNOWN       = '4'.repeat(64)
const POOL_LOAD_FAILED   = '5'.repeat(64)

const XLM_USDC_RECORD: HorizonLiquidityPoolRecord = {
  id: POOL_XLM_USDC,
  fee_bp: 30,
  total_shares: '1000.0000000',
  total_trustlines: '42',
  reserves: [
    { asset: 'native', amount: '10000.0000000' },
    { asset: `USDC:${USDC_ISSUER}`, amount: '1000.0000000' },
  ],
}

const XLM_FAKE_USDC_RECORD: HorizonLiquidityPoolRecord = {
  id: POOL_XLM_FAKE_USDC,
  fee_bp: 30,
  total_shares: '1000.0000000',
  total_trustlines: '3',
  reserves: [
    { asset: 'native', amount: '10000.0000000' },
    { asset: `USDC:${FAKE_USDC_ISSUER}`, amount: '1000.0000000' },
  ],
}

const XLM_AQUA_RECORD: HorizonLiquidityPoolRecord = {
  id: POOL_XLM_AQUA,
  fee_bp: 30,
  total_shares: '2000.0000000',
  total_trustlines: '15',
  reserves: [
    { asset: 'native', amount: '4000.0000000' },
    { asset: `AQUA:${AQUA_ISSUER}`, amount: '400000.0000000' },
  ],
}

const NOW = 1_800_000_000_000

describe('LP position recognition and valuation', () => {
  // ── Held cases ────────────────────────────────────────────────────────────

  it('resolves a held LP position with verified pair, underlying amounts, pool share, and USD value', () => {
    const balances: HorizonBalanceEntry[] = [
      { asset_type: 'native', balance: '250.0000000' },
      { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: USDC_ISSUER, balance: '100.0000000' },
      { asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL_XLM_USDC, balance: '50.0000000' },
    ]
    const prices = {
      XLM: 0.1,
      [`USDC:${USDC_ISSUER}`]: 1.0,
    }

    const positions = resolveLpPositions(balances, { [POOL_XLM_USDC]: XLM_USDC_RECORD }, prices, 'mainnet')
    expect(positions).toHaveLength(1)

    const pos = positions[0]
    expect(pos.status).toBe('known')
    expect(pos.poolId).toBe(POOL_XLM_USDC)
    expect(pos.pair).toBe('XLM / USDC')
    expect(pos.hasUnverifiedLeg).toBe(false)
    expect(pos.shares).toBe('50.0000000')
    expect(pos.totalShares).toBe('1000.0000000')
    expect(pos.shareOfPool).toBeCloseTo(0.05, 10)
    expect(pos.feeBp).toBe(30)

    expect(pos.underlying).not.toBeNull()
    expect(pos.underlying![0]).toMatchObject({
      code: 'XLM',
      issuer: null,
      priceKey: 'XLM',
      verification: 'native',
      amount: '500.0000000',
    })
    expect(pos.underlying![0].valueUsd).toBeCloseTo(50, 10)
    expect(pos.underlying![1]).toMatchObject({
      code: 'USDC',
      issuer: USDC_ISSUER,
      priceKey: `USDC:${USDC_ISSUER}`,
      verification: 'verified',
      amount: '50.0000000',
    })
    expect(pos.underlying![1].valueUsd).toBeCloseTo(50, 10)
    expect(pos.valueUsd).toBeCloseTo(100, 10)
  })

  it('verifies testnet USDC issuer on testnet', () => {
    const testnetRecord: HorizonLiquidityPoolRecord = {
      id: POOL_XLM_USDC,
      fee_bp: 30,
      total_shares: '1000.0000000',
      reserves: [
        { asset: 'native', amount: '10000.0000000' },
        { asset: `USDC:${USDC_TESTNET_ISSUER}`, amount: '1000.0000000' },
      ],
    }
    const [pos] = resolveLpPositions(
      [{ asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL_XLM_USDC, balance: '50.0000000' }],
      { [POOL_XLM_USDC]: testnetRecord },
      { XLM: 0.1, [`USDC:${USDC_TESTNET_ISSUER}`]: 1.0 },
      'testnet',
    )
    expect(pos.hasUnverifiedLeg).toBe(false)
    expect(pos.pair).toBe('XLM / USDC')
    expect(pos.underlying![1].verification).toBe('verified')
    expect(pos.valueUsd).toBeCloseTo(100, 10)
  })

  // ── Impostor / unverified issuer protection ───────────────────────────────

  it('marks an impostor USDC leg unverified, exposes its issuer in the pair label, and keeps it out of USD totals', () => {
    const balances: HorizonBalanceEntry[] = [
      { asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL_XLM_FAKE_USDC, balance: '50.0000000' },
    ]
    const prices = {
      XLM: 0.1,
      [`USDC:${FAKE_USDC_ISSUER}`]: 1.0,
    }

    const [pos] = resolveLpPositions(balances, { [POOL_XLM_FAKE_USDC]: XLM_FAKE_USDC_RECORD }, prices, 'mainnet')
    expect(pos.status).toBe('known')
    expect(pos.hasUnverifiedLeg).toBe(true)
    expect(pos.pair).not.toBe('XLM / USDC')
    expect(pos.pair).toContain('unverified')
    expect(pos.pair).toContain('GCOU…0000')
    expect(pos.underlying![0].verification).toBe('native')
    expect(pos.underlying![1].verification).toBe('unverified')
    expect(pos.underlying![1].valueUsd).toBeNull()
    expect(pos.valueUsd).toBeNull()

    // Unverified LP positions are also excluded from price-fetch targets
    expect(collectLpPriceTargets([pos])).toEqual([])

    // And never enter headline totals in buildPortfolio
    const plainAssets: WalletAsset[] = [{ code: 'XLM', issuer: null, balance: '100.0000000' }]
    const summary = buildPortfolio(plainAssets, [], prices, NOW, { network: 'mainnet', lpPositions: [pos] })
    expect(summary.lpUsd).toBeNull()
    expect(summary.totalUsd).toBeCloseTo(10, 10)
  })

  it('treats a price of 0 as unpriced rather than $0.00', () => {
    const balances: HorizonBalanceEntry[] = [
      { asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL_XLM_USDC, balance: '50.0000000' },
    ]
    const [pos] = resolveLpPositions(
      balances,
      { [POOL_XLM_USDC]: XLM_USDC_RECORD },
      { XLM: 0, [`USDC:${USDC_ISSUER}`]: 1.0 },
      'mainnet',
    )
    expect(pos.underlying![0].valueUsd).toBeNull()
    expect(pos.underlying![1].valueUsd).toBeCloseTo(50, 10)
    expect(pos.valueUsd).toBeNull()
  })

  it('leaves valueUsd null when only one underlying leg is priced (never fabricates a partial USD value)', () => {
    const balances: HorizonBalanceEntry[] = [
      { asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL_XLM_USDC, balance: '50.0000000' },
    ]
    const prices = { XLM: 0.1 } // USDC missing

    const [pos] = resolveLpPositions(balances, { [POOL_XLM_USDC]: XLM_USDC_RECORD }, prices, 'mainnet')
    expect(pos.status).toBe('known')
    expect(pos.pair).toBe('XLM / USDC')
    expect(pos.underlying![0].amount).toBe('500.0000000')
    expect(pos.underlying![1].amount).toBe('50.0000000')
    expect(pos.underlying![0].valueUsd).toBeCloseTo(50, 10)
    expect(pos.underlying![1].valueUsd).toBeNull()
    expect(pos.valueUsd).toBeNull()
  })

  it('sorts priced known, unpriced known, load_failed, then unknown_pair deterministically', () => {
    const balances: HorizonBalanceEntry[] = [
      { asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL_UNKNOWN, balance: '10.0000000' },
      { asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL_LOAD_FAILED, balance: '8.0000000' },
      { asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL_XLM_AQUA, balance: '200.0000000' },
      { asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL_XLM_USDC, balance: '50.0000000' },
    ]
    const prices = { XLM: 0.1, [`USDC:${USDC_ISSUER}`]: 1.0 }
    const positions = resolveLpPositions(
      balances,
      {
        [POOL_XLM_USDC]: XLM_USDC_RECORD,
        [POOL_XLM_AQUA]: XLM_AQUA_RECORD,
        [POOL_LOAD_FAILED]: { status: 'error' },
        [POOL_UNKNOWN]: { status: 'not_found' },
      },
      prices,
      'mainnet',
    )

    expect(positions.map((p) => p.poolId)).toEqual([
      POOL_XLM_USDC,
      POOL_XLM_AQUA,
      POOL_LOAD_FAILED,
      POOL_UNKNOWN,
    ])
  })

  // ── Zero cases ────────────────────────────────────────────────────────────

  it('ignores zero-share LP trustlines and returns an empty list when no LP shares are held', () => {
    const balances: HorizonBalanceEntry[] = [
      { asset_type: 'native', balance: '100.0000000' },
      { asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL_XLM_USDC, balance: '0.0000000' },
      { asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL_XLM_AQUA, balance: '0' },
      { asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL_UNKNOWN, balance: '-5' },
    ]

    expect(parseLpShares(balances)).toEqual([])
    expect(resolveLpPositions(balances, { [POOL_XLM_USDC]: XLM_USDC_RECORD })).toEqual([])
  })

  it('returns an empty list for a wallet holding only plain assets', () => {
    const balances: HorizonBalanceEntry[] = [
      { asset_type: 'native', balance: '500.0000000' },
      { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: USDC_ISSUER, balance: '25.0000000' },
    ]
    expect(resolveLpPositions(balances, {})).toEqual([])
  })

  // ── Unknown-pair vs load-failure cases ────────────────────────────────────

  it('distinguishes load_failed (network/timeout/5xx) from unknown_pair (404/missing)', () => {
    const balances: HorizonBalanceEntry[] = [
      { asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL_LOAD_FAILED, balance: '8.0000000' },
      { asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL_UNKNOWN, balance: '12.5000000' },
    ]
    const positions = resolveLpPositions(balances, {
      [POOL_LOAD_FAILED]: { status: 'error' },
      [POOL_UNKNOWN]: { status: 'not_found' },
    })

    expect(positions).toEqual([
      {
        poolId: POOL_LOAD_FAILED,
        shares: '8.0000000',
        totalShares: null,
        shareOfPool: null,
        feeBp: null,
        pair: 'Could not load pool',
        hasUnverifiedLeg: false,
        underlying: null,
        valueUsd: null,
        status: 'load_failed',
      },
      {
        poolId: POOL_UNKNOWN,
        shares: '12.5000000',
        totalShares: null,
        shareOfPool: null,
        feeBp: null,
        pair: 'Unknown pair',
        hasUnverifiedLeg: false,
        underlying: null,
        valueUsd: null,
        status: 'unknown_pair',
      },
    ])
  })

  it('reports unknown_pair when a pool record has malformed reserves or zero total_shares', () => {
    const brokenAssetRecord: HorizonLiquidityPoolRecord = {
      id: POOL_UNKNOWN,
      fee_bp: 30,
      total_shares: '100.0000000',
      reserves: [
        { asset: 'malformed-no-colon', amount: '100.0000000' },
        { asset: 'native', amount: '100.0000000' },
      ],
    }
    const zeroTotalSharesRecord: HorizonLiquidityPoolRecord = {
      id: POOL_UNKNOWN,
      fee_bp: 30,
      total_shares: '0.0000000',
      reserves: [
        { asset: 'native', amount: '100.0000000' },
        { asset: `USDC:${USDC_ISSUER}`, amount: '100.0000000' },
      ],
    }

    expect(resolveLpPosition({ poolId: POOL_UNKNOWN, shares: '5' }, brokenAssetRecord).status).toBe('unknown_pair')
    expect(resolveLpPosition({ poolId: POOL_UNKNOWN, shares: '5' }, zeroTotalSharesRecord).status).toBe('unknown_pair')
    expect(parsePoolReserveAsset('not-a-valid-asset')).toBeNull()
  })

  // ── Separation: never summed into plain asset balances ────────────────────

  it('filterPlainAssetBalances excludes LP share entries so they never leak into plain balances', () => {
    const balances: HorizonBalanceEntry[] = [
      { asset_type: 'native', balance: '250.0000000' },
      { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: USDC_ISSUER, balance: '100.0000000' },
      { asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL_XLM_USDC, balance: '50.0000000' },
    ]

    expect(isLpShareBalance(balances[2])).toBe(true)
    expect(isLpShareBalance(balances[0])).toBe(false)

    const plain = filterPlainAssetBalances(balances)
    expect(plain).toHaveLength(2)
    expect(plain.every((b) => b.asset_type !== 'liquidity_pool_shares')).toBe(true)
  })

  it('buildPortfolio keeps LP positions separate and never sums them into plain XLM or USDC balances', () => {
    const plainAssets: WalletAsset[] = [
      { code: 'XLM', issuer: null, balance: '250.0000000' },
      { code: 'USDC', issuer: USDC_ISSUER, balance: '100.0000000' },
    ]
    const prices = { XLM: 0.1, [`USDC:${USDC_ISSUER}`]: 1.0 }
    const lpPositions = resolveLpPositions(
      [{ asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL_XLM_USDC, balance: '50.0000000' }],
      { [POOL_XLM_USDC]: XLM_USDC_RECORD },
      prices,
      'mainnet',
    )

    const summary = buildPortfolio(plainAssets, [], prices, NOW, { network: 'mainnet', lpPositions })

    // Plain XLM and USDC balances remain strictly 250 XLM ($25) and 100 USDC ($100) —
    // the LP position's 500 XLM and 50 USDC are NOT summed into them.
    const xlmLine = summary.lines.find((l) => l.code === 'XLM')
    const usdcLine = summary.lines.find((l) => l.code === 'USDC')
    expect(xlmLine?.amount).toBe('250.0000000')
    expect(xlmLine?.valueUsd).toBeCloseTo(25, 10)
    expect(usdcLine?.amount).toBe('100.0000000')
    expect(usdcLine?.valueUsd).toBeCloseTo(100, 10)
    expect(summary.cashUsd).toBeCloseTo(125, 10)

    // LP position is reported separately with its own total
    expect(summary.lpPositions).toHaveLength(1)
    expect(summary.lpUsd).toBeCloseTo(100, 10)
    expect(summary.totalUsd).toBeCloseTo(225, 10)
  })

  // ── Loader, timeout, & helpers ────────────────────────────────────────────

  it('loadLpPositions fetches missing pools, reuses knownPools, and marks thrown fetches as load_failed', async () => {
    const balances: HorizonBalanceEntry[] = [
      { asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL_XLM_USDC, balance: '50.0000000' },
      { asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL_LOAD_FAILED, balance: '10.0000000' },
      { asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL_UNKNOWN, balance: '5.0000000' },
    ]
    const fetchPool = jest.fn(async (id: string) => {
      if (id === POOL_LOAD_FAILED) throw new Error('Network error')
      return { status: 'not_found' as const }
    })

    const positions = await loadLpPositions(
      balances,
      fetchPool,
      { XLM: 0.1, [`USDC:${USDC_ISSUER}`]: 1.0 },
      { [POOL_XLM_USDC]: XLM_USDC_RECORD },
      'mainnet',
    )

    // XLM_USDC was in knownPools so fetchPool was called only for the 2 missing IDs
    expect(fetchPool).toHaveBeenCalledTimes(2)
    expect(positions.map((p) => [p.poolId, p.status])).toEqual([
      [POOL_XLM_USDC, 'known'],
      [POOL_LOAD_FAILED, 'load_failed'],
      [POOL_UNKNOWN, 'unknown_pair'],
    ])
  })

  it('fetchHorizonLiquidityPool distinguishes ok, 404 not_found, 429 too many, 5xx error, timeout, and network failure', async () => {
    const okFetch = jest.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.signal).toBeDefined()
      return { ok: true, status: 200, json: async () => XLM_USDC_RECORD }
    }) as unknown as typeof fetch
    const notFoundFetch = jest.fn(async () => ({ ok: false, status: 404 })) as unknown as typeof fetch
    const tooManyFetch = jest.fn(async () => ({ ok: false, status: 429 })) as unknown as typeof fetch
    const serverErrFetch = jest.fn(async () => ({ ok: false, status: 503 })) as unknown as typeof fetch
    const failingFetch = jest.fn(async () => { throw new Error('offline') }) as unknown as typeof fetch
    const hangingFetch = jest.fn((_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
      }),
    ) as unknown as typeof fetch

    expect(await fetchHorizonLiquidityPool('https://horizon.stellar.org', POOL_XLM_USDC, okFetch)).toEqual({
      status: 'ok',
      record: XLM_USDC_RECORD,
    })
    expect(await fetchHorizonLiquidityPool('https://horizon.stellar.org', POOL_UNKNOWN, notFoundFetch)).toEqual({
      status: 'not_found',
    })
    expect(await fetchHorizonLiquidityPool('https://horizon.stellar.org', POOL_LOAD_FAILED, tooManyFetch)).toEqual({
      status: 'error',
      busy: true,
    })
    expect(await fetchHorizonLiquidityPool('https://horizon.stellar.org', POOL_LOAD_FAILED, serverErrFetch)).toEqual({
      status: 'error',
    })
    expect(await fetchHorizonLiquidityPool('https://horizon.stellar.org', POOL_LOAD_FAILED, failingFetch)).toEqual({
      status: 'error',
    })
    expect(await fetchHorizonLiquidityPool('https://horizon.stellar.org', POOL_LOAD_FAILED, hangingFetch, 20)).toEqual({
      status: 'error',
    })
  })

  it('fetchHorizonLiquidityPool takes a record that names another pool for no answer', async () => {
    const other = jest.fn(async () => ({ ok: true, status: 200, json: async () => XLM_AQUA_RECORD })) as unknown as typeof fetch
    expect(await fetchHorizonLiquidityPool('https://horizon.stellar.org', POOL_XLM_USDC, other)).toEqual({ status: 'error' })
  })

  it('collectLpPriceTargets deduplicates verified underlying assets across positions', () => {
    const positions = resolveLpPositions(
      [
        { asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL_XLM_USDC, balance: '50' },
        { asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL_XLM_AQUA, balance: '100' },
        { asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL_XLM_FAKE_USDC, balance: '25' },
      ],
      {
        [POOL_XLM_USDC]: XLM_USDC_RECORD,
        [POOL_XLM_AQUA]: XLM_AQUA_RECORD,
        [POOL_XLM_FAKE_USDC]: XLM_FAKE_USDC_RECORD,
      },
      {},
      'mainnet',
    )
    expect(collectLpPriceTargets(positions)).toEqual([
      { code: 'XLM', issuer: null },
      { code: 'AQUA', issuer: AQUA_ISSUER },
      { code: 'USDC', issuer: USDC_ISSUER },
    ])
  })

  it('formats pool share percentages, underlying values, and short pool IDs cleanly', () => {
    expect(formatPoolSharePct(0.05)).toBe('5.00%')
    expect(formatPoolSharePct(0.00001)).toBe('<0.01%')
    expect(formatPoolSharePct(null)).toBe('—')
    expect(shortPoolId(POOL_XLM_USDC)).toBe('11111111…111111')

    const [known] = resolveLpPositions(
      [{ asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL_XLM_USDC, balance: '50.0000000' }],
      { [POOL_XLM_USDC]: XLM_USDC_RECORD },
      {},
      'mainnet',
    )
    expect(formatUnderlyingValue(known)).toBe('500 XLM + 50 USDC')

    const [failed] = resolveLpPositions(
      [{ asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL_LOAD_FAILED, balance: '8.0000000' }],
      { [POOL_LOAD_FAILED]: { status: 'error' } },
    )
    expect(formatUnderlyingValue(failed)).toBe('Could not load pool details')

    const [unknown] = resolveLpPositions(
      [{ asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL_UNKNOWN, balance: '10.0000000' }],
      { [POOL_UNKNOWN]: { status: 'not_found' } },
    )
    expect(formatUnderlyingValue(unknown)).toBe('Underlying pair unavailable')
  })

  // ── UI rendering in PortfolioSummary ──────────────────────────────────────

  it('PortfolioSummary renders full pool IDs, load-failure vs unknown-pair states, and unverified issuer disclosure', () => {
    const prices = {
      XLM: 0.1,
      [`USDC:${USDC_ISSUER}`]: 1.0,
      [`USDC:${FAKE_USDC_ISSUER}`]: 1.0,
    }
    const lpPositions = resolveLpPositions(
      [
        { asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL_XLM_USDC, balance: '50.0000000' },
        { asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL_XLM_FAKE_USDC, balance: '50.0000000' },
        { asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL_LOAD_FAILED, balance: '8.0000000' },
        { asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL_UNKNOWN, balance: '12.5000000' },
      ],
      {
        [POOL_XLM_USDC]: XLM_USDC_RECORD,
        [POOL_XLM_FAKE_USDC]: XLM_FAKE_USDC_RECORD,
        [POOL_LOAD_FAILED]: { status: 'error' },
        [POOL_UNKNOWN]: { status: 'not_found' },
      },
      prices,
      'mainnet',
    )
    const portfolio = buildPortfolio([], [], prices, NOW, { network: 'mainnet', lpPositions })
    // Only the verified XLM/USDC pool ($100) enters totalUsd — not the fake USDC pool
    expect(portfolio.totalUsd).toBeCloseTo(100, 10)
    expect(portfolio.lpUsd).toBeCloseTo(100, 10)

    const html = renderToStaticMarkup(
      createElement(PortfolioSummary, {
        portfolio,
        currencyCode: 'USD',
        fxRate: 1,
      }),
    )

    expect(html).toContain('LP positions')
    expect(html).toContain('XLM / USDC')
    expect(html).toContain('500 XLM + 50 USDC')
    expect(html).toContain('5.00% of pool')
    expect(html).toContain('$100.00')
    expect(html).toContain('Unverified')
    expect(html).toContain(FAKE_USDC_ISSUER)
    expect(html).toContain('Could not load pool')
    expect(html).toContain('Could not load pool details')
    expect(html).toContain(POOL_LOAD_FAILED)
    expect(html).toContain('Unknown pair')
    expect(html).toContain('Underlying pair unavailable')
    expect(html).toContain(POOL_UNKNOWN)
  })

  // ── Web pools page placeholder audit ──────────────────────────────────────

  it('web pools page reads live pools, shows load errors, links each pool, and has no hardcoded pool data', () => {
    const read = (file: string) => fs.readFileSync(path.resolve(__dirname, '../..', file), 'utf8')
    const list = read('lib/pools/list.ts')
    const ticket = read('components/pools/PoolTicket.tsx')
    const yours = read('components/pools/YourPools.tsx')
    const source = [read('app/pools/page.tsx'), list, ticket, yours].join('\n')

    // Each pool is read from Horizon by its own id, and each links to the whole of it: its id and its tokens' issuers.
    expect(list).toContain('fetchHorizonLiquidityPool(horizonUrl, id)')
    expect(list).toContain("from '../lpPositions'")
    expect(ticket).toContain("explorer('liquidity-pool', pool.id)")
    expect(yours).toContain("explorer('liquidity-pool', id)")
    expect(source).toContain('What you have in the pools could not be read just now.')

    // Must not contain hardcoded pool fixtures, invented APRs, or fabricated share counts
    expect(source).not.toMatch(/\bconst\s+POOLS\s*[:=]/)
    expect(source).not.toMatch(/\bapr\s*:\s*\d/)
    expect(source).not.toMatch(/\byourShares\s*:\s*\d/)
    expect(source).not.toMatch(/\breserveA\s*:\s*\d/)
    expect(source).not.toMatch(/\breserveB\s*:\s*\d/)
  })
})
