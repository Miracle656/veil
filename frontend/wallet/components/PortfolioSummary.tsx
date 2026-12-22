'use client'

/**
 * Portfolio summary (issue #740).
 *
 * Displays the wallet's holdings across cash, lending, and invest assets.
 * Each line shows the asset, how much of it is held and its value in the
 * user's chosen currency, and opens the asset's page when the caller says
 * where to. No allocation bar or percentage: the plate above already splits
 * the total by bucket, and the bars only repeated it. Unverified assets (including
 * counterfeit code collisions) are labelled, unpriced lines show a warning
 * with an em dash rather than a zero, and the footer notes when the total
 * excludes unpriced assets. Stale quotes are not yet distinguished from
 * failed ones — both render as "price unavailable".
 */

import type { PortfolioSummary as Summary, PortfolioLine } from '@/lib/portfolio'
import {
  formatLpAmount,
  formatPoolSharePct,
  formatUnderlyingValue,
  type LpPosition,
} from '@/lib/lpPositions'
import { Amount, Pending, PendingRows, Row, TokenIcon } from '@/components/ui/primitives'
import { formatFiat, type CurrencyCode } from '@/lib/currency'
import { createContext, useContext, useState, type FormEvent } from 'react'
import { walletLocal } from '@/lib/walletStorage'
import { compareCostBasis, readRecordedCostBasis, writeRecordedCostBasis, type RecordedCostBasis } from '@/lib/costBasis'
import { ETHERFUSE_MAINNET_ISSUER, USDY_MAINNET_ISSUER, getRegisteredAsset } from '@/lib/assets'
import { formatTokenAmount } from '@/lib/formatTxAmount'
import { timeLabel } from '@/lib/timeLabel'
import { AlertTriangle } from 'lucide-react'

// Holdings that accrue through price rather than balance, where a manually
// recorded USDC cost can express the yield. Matched by code AND issuer, so a
// counterfeit token of the same code never inherits someone's basis.
//
// Returns the ISSUER, which is what the storage key is built from. That is
// deliberate and not interchangeable with the code: keys written before USDY
// existed are `…:${issuer}`, so keying by code instead would read an empty slot
// and silently show "unknown" to everyone who had already recorded a USTRY
// cost. The pairing above is what keeps a counterfeit out, so the issuer alone
// is a safe key — a collision would need one issuer to mint two assets on this
// list, which adding to this allowlist would make obvious.
function recordedBasisIssuer(code: string, issuer: string | null): string | null {
  if (issuer === ETHERFUSE_MAINNET_ISSUER && code === 'USTRY') return issuer
  if (issuer === USDY_MAINNET_ISSUER && code === 'USDY') return issuer
  return null
}

/** Whether to say what things are worth. Test money is worth nothing, whatever the price of the real asset. */
const Worth = createContext(true)

// ── Section header ────────────────────────────────────────────────────────────

function SectionHeader({ label, valueUsd, currencyCode, fxRate, hideAmounts, pricing }: {
  label: string
  valueUsd: number | null
  currencyCode: CurrencyCode
  fxRate: number
  hideAmounts: boolean
  pricing: boolean
}) {
  return (
    <div className="vw-assetgroup">
      <h3>{label}</h3>
      {useContext(Worth) && (
        <Amount>
          {hideAmounts ? '••••' : valueUsd !== null ? formatFiat(valueUsd, currencyCode, fxRate) : pricing ? <Pending /> : '—'}
        </Amount>
      )}
    </div>
  )
}

// ── Asset line ────────────────────────────────────────────────────────────────

function AssetLine({
  line,
  hideAmounts,
  currencyCode,
  fxRate,
  walletAddress,
  pricing,
  onOpen,
}: {
  line: PortfolioLine
  hideAmounts: boolean
  currencyCode: CurrencyCode
  fxRate: number
  walletAddress?: string | null
  /** Its price has been asked for and is not in yet. */
  pricing: boolean
  onOpen?: () => void
}) {
  const worth = useContext(Worth)
  const basisIssuer = walletAddress ? recordedBasisIssuer(line.code, line.issuer) : null
  const basisKey = basisIssuer && walletAddress
    ? `veil:recorded-cost-basis:v1:${walletAddress}:${basisIssuer}`
    : null
  const [editingBasis, setEditingBasis] = useState(false)
  const [basisInput, setBasisInput] = useState('')
  const [basisError, setBasisError] = useState<string | null>(null)
  // Read during init, not an effect: a static render (and the first client
  // paint) would otherwise show "unknown" for a basis that is already stored.
  const [basis, setBasis] = useState<RecordedCostBasis | null>(() =>
    basisKey ? readRecordedCostBasis(walletLocal, basisKey) : null,
  )

  const basisResult = basisIssuer ? compareCostBasis(line.amount, line.valueUsd, basis) : null

  function saveBasis(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!basisKey || !writeRecordedCostBasis(walletLocal, basisKey, line.amount, basisInput)) {
      setBasisError('Enter a non-negative USDC cost and make sure local storage is available.')
      return
    }
    setBasis({ amount: line.amount, costUsdc: basisInput, recordedAt: Date.now() })
    setBasisError(null)
    setEditingBasis(false)
  }
  const fiatLabel = line.valueUsd !== null
    ? formatFiat(line.valueUsd, currencyCode, fxRate)
    : pricing && line.status === 'unavailable' ? <Pending /> : '—'

  // The registry name only for a line that matched the registry, so a
  // counterfeit "USDC" is never introduced as "USD Coin".
  const name = line.verification === 'unverified'
    ? null
    : getRegisteredAsset(line.code, line.issuer)?.name ?? null

  const warningLabel =
    line.status === 'unavailable'
      ? pricing || !worth ? null : 'Price unavailable'
      : line.status === 'unresolved'
        ? 'Unrecognized'
        : null

  return (
    <div className="vw-assetline">
      <Row last onClick={onOpen} className="vw-assetrow">
        <span className="vw-assetrow__who">
          <TokenIcon code={line.code} size={40} verified={line.verification !== 'unverified'} />
          <span className="min-w-0">
            <span className="vw-assetrow__name">
              {name ?? line.code}
              {line.verification === 'unverified' && (
                <span
                  className="vw-assetrow__flag"
                  title="Not in the verified asset registry: its issuer could not be confirmed"
                >
                  Unverified
                </span>
              )}
            </span>
            <span className="vw-assetrow__sub">
              {hideAmounts
                ? '••••'
                : line.status === 'unresolved'
                  ? 'Unknown contract'
                  : `${formatTokenAmount(line.amount)} ${line.code}`}
            </span>
          </span>
        </span>
        <span className="vw-assetrow__worth">
          {worth && <Amount>{hideAmounts ? '••••' : fiatLabel}</Amount>}
          {!hideAmounts && warningLabel && (
            <span
              role="status"
              aria-label={warningLabel}
              title={
                line.status === 'unresolved'
                  ? 'This lending position\'s token could not be matched to a verified asset, so it has no value here'
                  : 'The price quote failed or is stale, so the line is left out of the total'
              }
              className="vw-assetrow__warn"
            >
              <AlertTriangle size={14} strokeWidth={1.75} aria-hidden="true" />
              {warningLabel}
            </span>
          )}
        </span>
      </Row>
      {!hideAmounts && basisKey && (
        <div className="vw-assetline__basis">
          <div>Current value: {line.valueUsd === null ? '—' : `${formatFiat(line.valueUsd, 'USD', 1)} USDC`}</div>
          {basisResult?.status === 'known' ? (
            <>
              <div>Cost: {formatFiat(basisResult.costUsdc, 'USD', 1)} USDC</div>
              <div aria-label="Change in value" className={basisResult.changeUsdc < 0 ? 'text-down' : 'text-up'}>
                Change in value: {basisResult.changeUsdc < 0 ? '−' : '+'}{formatFiat(Math.abs(basisResult.changeUsdc), 'USD', 1)} USDC
              </div>
            </>
          ) : (
            <div title={basisResult?.reason === 'holding-changed' ? 'The balance changed since this basis was recorded.' : undefined}>
              Change in value unknown — record your USDC cost.
            </div>
          )}
          <div>Basis is stored on this device and applies only while the holding amount stays the same.</div>
          {editingBasis ? (
            <form onSubmit={saveBasis} className="vw-basis">
              <label>
                Total USDC cost
                <input autoFocus type="number" min="0" step="any" inputMode="decimal" aria-label="Total USDC cost" value={basisInput}
                  onChange={(event) => setBasisInput(event.target.value)} />
              </label>
              <button type="submit" className="vw-link">Save</button>
              <button type="button" className="vw-link" onClick={() => setEditingBasis(false)}>Cancel</button>
            </form>
          ) : (
            <button type="button" className="vw-link mt-1" onClick={() => { setBasisInput(basis?.costUsdc ?? ''); setEditingBasis(true) }}>
              {basisResult?.status === 'known' ? 'Edit recorded cost' : 'Record cost'}
            </button>
          )}
          {basisError && <div role="alert" className="text-down">{basisError}</div>}
        </div>
      )}
    </div>
  )
}

// ── Bucket section ────────────────────────────────────────────────────────────

function Bucket({
  label,
  lines,
  bucketUsd,
  hideAmounts,
  currencyCode,
  fxRate,
  walletAddress,
  pricing,
  showHeader,
  onOpenLine,
}: {
  label: string
  lines: PortfolioLine[]
  bucketUsd: number | null
  hideAmounts: boolean
  currencyCode: CurrencyCode
  fxRate: number
  walletAddress?: string | null
  pricing: boolean
  showHeader: boolean
  onOpenLine?: (line: PortfolioLine) => void
}) {
  if (lines.length === 0) return null
  return (
    <section aria-label={label}>
      {showHeader && (
        <SectionHeader
          label={label}
          valueUsd={bucketUsd}
          currencyCode={currencyCode}
          fxRate={fxRate}
          hideAmounts={hideAmounts}
          pricing={pricing}
        />
      )}
      {lines.map((line) => (
        <AssetLine
          key={line.code + '-' + (line.issuer ?? 'native')}
          line={line}
          hideAmounts={hideAmounts}
          currencyCode={currencyCode}
          fxRate={fxRate}
          walletAddress={walletAddress}
          pricing={pricing}
          onOpen={onOpenLine ? () => onOpenLine(line) : undefined}
        />
      ))}
    </section>
  )
}

// ── LP Positions section ──────────────────────────────────────────────────────

function LpPositionRow({
  position,
  hideAmounts,
  currencyCode,
  fxRate,
  pricing,
  last,
}: {
  position: LpPosition
  hideAmounts: boolean
  currencyCode: CurrencyCode
  fxRate: number
  pricing: boolean
  last: boolean
}) {
  const worth = useContext(Worth)
  const fiatLabel = !position.hasUnverifiedLeg && position.valueUsd !== null
    ? formatFiat(position.valueUsd, currencyCode, fxRate)
    : pricing && !position.hasUnverifiedLeg ? <Pending /> : '—'

  const warningLabel =
    pricing && !position.hasUnverifiedLeg
      ? null
      : position.status === 'load_failed'
      ? 'Could not load pool'
      : position.status === 'unknown_pair'
        ? 'Unknown pair'
        : position.hasUnverifiedLeg
          ? 'Unverified asset, left out of the total'
          : position.valueUsd === null
            ? 'Price unavailable'
            : null

  const unverifiedLegs = position.underlying
    ? position.underlying.filter((leg) => leg.verification === 'unverified')
    : []

  return (
    <Row last={last}>
      <span className="vw-assetrow__who">
        <TokenIcon code={position.underlying ? position.underlying[0].code : 'LP'} size={40} />
        <span className="min-w-0">
          <span className="vw-assetrow__name">
            {position.pair}
            {position.hasUnverifiedLeg && (
              <span
                className="vw-assetrow__flag"
                title="At least one leg of this pool is not in the verified asset registry, so it is left out of the total"
              >
                Unverified
              </span>
            )}
          </span>
          <span className="vw-assetrow__sub">
            {hideAmounts ? '••••' : formatUnderlyingValue(position)}
          </span>
          {unverifiedLegs.map((leg) => (
            <span key={leg.priceKey} className="vw-assetrow__id">
              {leg.code} issuer: {leg.issuer ?? 'unknown'}
            </span>
          ))}
          <span className="vw-assetrow__sub">
            {hideAmounts
              ? '••••'
              : position.shareOfPool !== null
                ? `${formatPoolSharePct(position.shareOfPool)} of pool · ${formatLpAmount(position.shares)} shares`
                : `${formatLpAmount(position.shares)} shares`}
          </span>
          {!hideAmounts && position.shareOfPool === null && (
            <span className="vw-assetrow__id">Pool {position.poolId}</span>
          )}
        </span>
      </span>
      <span className="vw-assetrow__worth">
        {worth && <Amount>{hideAmounts ? '••••' : fiatLabel}</Amount>}
        {worth && !hideAmounts && warningLabel && (
          <span role="status" aria-label={warningLabel} className="vw-assetrow__warn">
            <AlertTriangle size={14} strokeWidth={1.75} aria-hidden="true" />
            {warningLabel}
          </span>
        )}
      </span>
    </Row>
  )
}

function LpPositionsSection({
  positions,
  lpUsd,
  hideAmounts,
  currencyCode,
  fxRate,
  pricing,
}: {
  positions: LpPosition[]
  lpUsd: number | null
  hideAmounts: boolean
  currencyCode: CurrencyCode
  fxRate: number
  pricing: boolean
}) {
  if (positions.length === 0) return null
  return (
    <section aria-label="LP positions">
      <SectionHeader
        label="LP positions"
        valueUsd={lpUsd}
        currencyCode={currencyCode}
        fxRate={fxRate}
        hideAmounts={hideAmounts}
        pricing={pricing}
      />
      {positions.map((pos, i) => (
        <LpPositionRow
          key={pos.poolId}
          position={pos}
          hideAmounts={hideAmounts}
          currencyCode={currencyCode}
          fxRate={fxRate}
          pricing={pricing}
          last={i === positions.length - 1}
        />
      ))}
    </section>
  )
}

// ── Main component ────────────────────────────────────────────────────────────

export interface PortfolioSummaryProps {
  /** The computed portfolio (from buildPortfolio). */
  portfolio: Summary
  /** User's chosen display currency. */
  currencyCode: CurrencyCode
  /** USD→local FX rate for the chosen currency. */
  fxRate: number
  /** Mask all amounts behind ••••. */
  hideAmounts?: boolean
  walletAddress?: string | null
  /** Holdings are being read for the first time: show skeleton rows rather than "No assets yet". */
  loading?: boolean
  /** Holdings have never been read and could not be now, so nothing is known about them. */
  unread?: boolean
  /** The wallet is on testnet: how much there is, and never what it is worth. */
  testMoney?: boolean
  /** Some prices are not in yet, so what they leave out is still to come. */
  pricing?: boolean
  /** Opens an asset's own page. Rows are plain when this is left out. */
  onOpenLine?: (line: PortfolioLine) => void
  /** Where "Manage" goes. The link is left out without it. */
  onManage?: () => void
}

/**
 * Assets: the home screen's one list of holdings.
 *
 * Renders a bucketed view of what the user holds: cash (verified dollar pegs
 * + XLM), lending (Blend supply positions), and invest (yield-bearing tokens
 * and everything unverified — those lines are labelled). A wallet holding only
 * cash gets no group titles: the one title would just repeat the total.
 *
 * Unpriced lines show a warning and an em dash rather than zero, so a Lens
 * outage reads as "price unavailable", and the footer says the total excludes
 * them. There is no staleness detection yet: a stale quote looks the same as
 * a failed one.
 */
export function PortfolioSummary({
  portfolio,
  currencyCode,
  fxRate,
  hideAmounts = false,
  walletAddress,
  loading = false,
  unread = false,
  testMoney = false,
  pricing = false,
  onOpenLine,
  onManage,
}: PortfolioSummaryProps) {
  const { lines, lpPositions = [], totalUsd, cashUsd, lendingUsd, investUsd, lpUsd = null, pricedAt } = portfolio
  const unpricedCount =
    lines.filter((l) => l.valueUsd === null).length +
    lpPositions.filter((p) => p.hasUnverifiedLeg || p.valueUsd === null).length

  if (lines.length === 0 && lpPositions.length === 0) {
    return (
      <section aria-label="Assets">
        <div className="vw-dash-head">
          <h2 className="veil-h2">Assets</h2>
          {onManage && <button type="button" className="vw-link" onClick={onManage}>Manage</button>}
        </div>
        {loading ? <PendingRows count={2} className="vw-assetline" icon={40} /> : (
          <p className="veil-text py-4">
            {unread ? 'Your assets could not be read.' : testMoney ? 'No assets yet.' : 'No assets yet. Add money to get started.'}
          </p>
        )}
      </section>
    )
  }

  const cash    = lines.filter((l) => l.kind === 'cash')
  const lending = lines.filter((l) => l.kind === 'lending')
  const invest  = lines.filter((l) => l.kind === 'invest')

  // Group titles say where the money sits. Cash alone is one group whose
  // title would only repeat the total above it.
  const showGroups = lending.length > 0 || invest.length > 0 || lpPositions.length > 0

  const totalLabel = totalUsd !== null
    ? formatFiat(totalUsd, currencyCode, fxRate)
    : '—'

  return (
    <Worth.Provider value={!testMoney}>
    <section aria-label="Assets">
      <div className="vw-dash-head">
        <h2 className="veil-h2">Assets</h2>
        {!testMoney && (
          <Amount className="text-[1.0625rem] font-semibold">
            {hideAmounts ? '••••' : pricing ? <Pending /> : totalLabel}
          </Amount>
        )}
      </div>

      {/* Buckets */}
      <Bucket
        label="Cash"
        lines={cash}
        bucketUsd={cashUsd}
        hideAmounts={hideAmounts}
        currencyCode={currencyCode}
        fxRate={fxRate}
        walletAddress={walletAddress}
        pricing={pricing}
        showHeader={showGroups}
        onOpenLine={onOpenLine}
      />
      <Bucket
        label="Lending"
        lines={lending}
        bucketUsd={lendingUsd}
        hideAmounts={hideAmounts}
        currencyCode={currencyCode}
        fxRate={fxRate}
        walletAddress={walletAddress}
        pricing={pricing}
        showHeader={showGroups}
        onOpenLine={onOpenLine}
      />
      <Bucket
        label="Invest"
        lines={invest}
        bucketUsd={investUsd}
        hideAmounts={hideAmounts}
        currencyCode={currencyCode}
        fxRate={fxRate}
        walletAddress={walletAddress}
        pricing={pricing}
        showHeader={showGroups}
        onOpenLine={onOpenLine}
      />
      <LpPositionsSection
        positions={lpPositions}
        lpUsd={lpUsd}
        hideAmounts={hideAmounts}
        currencyCode={currencyCode}
        fxRate={fxRate}
        pricing={pricing}
      />

      {/* "Manage" on the left, and on the right when the prices are from and
          what they leave out. A list of em dashes has no quote time to show. */}
      <div className="vw-assetfoot">
        {onManage ? (
          <button type="button" className="vw-link" onClick={onManage}>Manage assets</button>
        ) : <span />}
        {!testMoney && <div>
          {totalUsd !== null && <span>Priced at {timeLabel(pricedAt)}</span>}
          {unpricedCount > 0 && !pricing && (
            <span role="status" className="vw-assetrow__warn">
              <AlertTriangle size={14} strokeWidth={1.75} aria-hidden="true" />
              {unpricedCount} {unpricedCount === 1 ? 'asset' : 'assets'} could not be priced, so the total leaves {unpricedCount === 1 ? 'it' : 'them'} out.
            </span>
          )}
        </div>}
      </div>
    </section>
    </Worth.Provider>
  )
}
