'use client'

/**
 * Portfolio summary card (issue #740).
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
import { useState, type FormEvent } from 'react'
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
    <div style={{
      display: 'flex',
      justifyContent: 'space-between',
      alignItems: 'center',
      padding: '14px 0 4px',
    }}>
      <span style={{
        fontSize: '13px',
        fontWeight: 600,
        color: 'rgba(246,247,248,0.6)',
      }}>
        {label}
      </span>
      <Amount className="text-[13px] font-semibold text-[rgba(246,247,248,0.55)]">
        {hideAmounts ? '••••' : valueUsd !== null ? formatFiat(valueUsd, currencyCode, fxRate) : pricing ? <Pending /> : '—'}
      </Amount>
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
      ? pricing ? null : 'Price unavailable'
      : line.status === 'unresolved'
        ? 'Unrecognized'
        : null

  return (
    <div className="vw-assetline">
      <Row last onClick={onOpen} className="vw-assetrow">
        <span style={{ display: 'flex', alignItems: 'center', gap: '14px', minWidth: 0 }}>
          <TokenIcon code={line.code} size={38} verified={line.verification !== 'unverified'} />
          <span style={{ display: 'flex', flexDirection: 'column', gap: '3px', minWidth: 0 }}>
            <span className="vw-assetrow__name">
              {name ?? line.code}
              {line.verification === 'unverified' && (
                <span
                  title="Not in the verified asset registry — its issuer could not be confirmed"
                  style={{
                    fontSize: '10px',
                    fontWeight: 700,
                    letterSpacing: '0.08em',
                    textTransform: 'uppercase',
                    color: 'rgba(212,175,55,0.75)',
                    border: '1px solid rgba(212,175,55,0.3)',
                    borderRadius: '4px',
                    padding: '1px 5px',
                    marginLeft: '8px',
                    verticalAlign: '2px',
                  }}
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
        <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '3px', flexShrink: 0 }}>
          <Amount className="text-[15px] font-semibold">
            {hideAmounts ? '••••' : fiatLabel}
          </Amount>
          {!hideAmounts && warningLabel && (
            <span
              role="status"
              aria-label={warningLabel}
              title={
                line.status === 'unresolved'
                  ? 'This lending position\'s token could not be matched to a verified asset, so it has no value here'
                  : 'The price quote failed or is stale — the line is excluded from the total'
              }
              style={{ fontSize: '11px', color: 'rgba(212,175,55,0.8)', display: 'inline-flex', alignItems: 'center', gap: '3px' }}
            >
              <AlertTriangle size={11} strokeWidth={1.5} style={{ flexShrink: 0 }} />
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
              <div aria-label="Change in value" style={{ color: basisResult.changeUsdc < 0 ? '#F08A8A' : '#79C99E' }}>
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
            <form onSubmit={saveBasis} style={{ display: 'flex', gap: 4, justifyContent: 'flex-end', marginTop: 5 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                Total USDC cost
                <input autoFocus type="number" min="0" step="any" inputMode="decimal" aria-label="Total USDC cost" value={basisInput}
                  onChange={(event) => setBasisInput(event.target.value)}
                  style={{ width: 84, background: 'transparent', color: 'inherit', border: '1px solid rgba(246,247,248,0.3)', borderRadius: 4, padding: '2px 4px' }} />
              </label>
              <button type="submit" style={{ color: 'var(--gold)', background: 'none', border: 0, cursor: 'pointer' }}>Save</button>
              <button type="button" onClick={() => setEditingBasis(false)} style={{ color: 'inherit', background: 'none', border: 0, cursor: 'pointer' }}>Cancel</button>
            </form>
          ) : (
            <button type="button" onClick={() => { setBasisInput(basis?.costUsdc ?? ''); setEditingBasis(true) }}
              style={{ color: 'var(--gold)', background: 'none', border: 0, padding: 0, marginTop: 3, cursor: 'pointer', fontSize: '11px' }}>
              {basisResult?.status === 'known' ? 'Edit recorded cost' : 'Record cost'}
            </button>
          )}
          {basisError && <div role="alert" style={{ color: '#F08A8A' }}>{basisError}</div>}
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
          ? 'Unverified asset — excluded from total'
          : position.valueUsd === null
            ? 'Price unavailable'
            : null

  const unverifiedLegs = position.underlying
    ? position.underlying.filter((leg) => leg.verification === 'unverified')
    : []

  return (
    <div style={{ paddingBottom: last ? 0 : undefined }}>
      <Row last={last} className="vw-listrow">
        <span style={{ display: 'flex', alignItems: 'center', gap: '14px', minWidth: 0 }}>
          <TokenIcon code={position.underlying ? position.underlying[0].code : 'LP'} size={36} />
          <span style={{ display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 }}>
            <span style={{ fontSize: '15px', fontWeight: 600 }}>
              {position.pair}
              <span
                style={{
                  fontSize: '10px',
                  fontWeight: 700,
                  letterSpacing: '0.08em',
                  textTransform: 'uppercase',
                  color: 'var(--teal, #00A7B5)',
                  border: '1px solid rgba(0,167,181,0.35)',
                  borderRadius: '4px',
                  padding: '1px 5px',
                  marginLeft: '8px',
                  verticalAlign: '2px',
                }}
              >
                LP Position
              </span>
              {position.hasUnverifiedLeg && (
                <span
                  title="At least one leg of this pool is not in the verified asset registry — excluded from the headline total"
                  style={{
                    fontSize: '10px',
                    fontWeight: 700,
                    letterSpacing: '0.08em',
                    textTransform: 'uppercase',
                    color: 'rgba(212,175,55,0.75)',
                    border: '1px solid rgba(212,175,55,0.3)',
                    borderRadius: '4px',
                    padding: '1px 5px',
                    marginLeft: '6px',
                    verticalAlign: '2px',
                  }}
                >
                  Unverified
                </span>
              )}
            </span>
            <span className="vw-meta">
              {hideAmounts ? '••••' : formatUnderlyingValue(position)}
            </span>
            {unverifiedLegs.map((leg) => (
              <span
                key={leg.priceKey}
                style={{ fontSize: '10px', fontFamily: 'Inconsolata, monospace', color: 'rgba(212,175,55,0.75)', wordBreak: 'break-all' }}
              >
                {leg.code} issuer: {leg.issuer ?? 'unknown'}
              </span>
            ))}
            <span style={{ fontSize: '11px', color: 'rgba(246,247,248,0.4)' }}>
              {hideAmounts
                ? '••••'
                : position.shareOfPool !== null
                  ? `${formatPoolSharePct(position.shareOfPool)} of pool · ${formatLpAmount(position.shares)} shares`
                  : `${formatLpAmount(position.shares)} shares`}
            </span>
            {!hideAmounts && position.shareOfPool === null && (
              <span style={{ fontSize: '10px', fontFamily: 'Inconsolata, monospace', color: 'rgba(246,247,248,0.35)', wordBreak: 'break-all' }}>
                Pool {position.poolId}
              </span>
            )}
          </span>
        </span>
        <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '2px', flexShrink: 0 }}>
          <Amount className="text-[15px] font-semibold">
            {hideAmounts ? '••••' : fiatLabel}
          </Amount>
          {!hideAmounts && warningLabel && (
            <span
              role="status"
              aria-label={warningLabel}
              style={{ fontSize: '11px', color: 'rgba(212,175,55,0.8)', display: 'inline-flex', alignItems: 'center', gap: '3px' }}
            >
              <AlertTriangle size={11} strokeWidth={1.5} style={{ flexShrink: 0 }} />
              {warningLabel}
            </span>
          )}
        </span>
      </Row>
    </div>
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
  /** Some prices are not in yet, so what they leave out is still to come. */
  pricing?: boolean
  /** Opens an asset's own page. Rows are plain when this is left out. */
  onOpenLine?: (line: PortfolioLine) => void
  /** Where "Manage" goes. The link is left out without it. */
  onManage?: () => void
}

/**
 * The Assets card: the home screen's one list of holdings.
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
      <div className="vw-panel" style={{ padding: '8px 28px 18px' }} aria-label="Assets">
        <div style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'baseline',
          gap: '12px',
          padding: '20px 0 6px',
        }}>
          <div className="vw-label">Assets</div>
          {onManage && <button type="button" className="vw-link" onClick={onManage}>Manage</button>}
        </div>
        {loading ? <PendingRows count={2} className="vw-assetline" icon={38} /> : (
          <p style={{ fontSize: '13px', color: 'rgba(246,247,248,0.4)', padding: '14px 0' }}>
            {unread ? 'Your assets could not be read.' : 'No assets yet. Add money to get started.'}
          </p>
        )}
      </div>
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
    <div className="vw-panel" style={{ padding: '8px 28px 18px' }} aria-label="Assets">
      {/* Card header: title + total */}
      <div style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'baseline',
        gap: '12px',
        padding: '20px 0 6px',
      }}>
        <div className="vw-label">Assets</div>
        <Amount className="text-[15px] font-semibold">
          {hideAmounts ? '••••' : pricing ? <Pending /> : totalLabel}
        </Amount>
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

      {/* Footer: "Manage" on the left; priced-at timestamp and the
          partial-pricing warning on the right. "Priced at" only shows when at
          least one line is priced — a card full of em dashes has no quote
          time to show. */}
      <div style={{
        paddingTop: '14px',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'flex-start',
        gap: '12px',
      }}>
      {onManage ? (
        <button type="button" className="vw-link" onClick={onManage}>Manage assets</button>
      ) : <span />}
      <div style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-end',
        gap: '4px',
        textAlign: 'right',
      }}>
        {totalUsd !== null && (
          <span style={{ fontSize: '11px', color: 'rgba(246,247,248,0.3)' }}>
            Priced at {timeLabel(pricedAt)}
          </span>
        )}
        {unpricedCount > 0 && !pricing && (
          <span
            role="status"
            style={{
              fontSize: '11px',
              color: 'rgba(212,175,55,0.75)',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '3px',
            }}
          >
            <AlertTriangle size={11} strokeWidth={1.5} style={{ flexShrink: 0 }} />
            {unpricedCount} {unpricedCount === 1 ? 'asset' : 'assets'} could not be priced — excluded from the total.
          </span>
        )}
      </div>
      </div>
    </div>
  )
}
