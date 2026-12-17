/**
 * The Veil mark's three bars, large and faded, behind a DeFi page's hero.
 * Decoration only. One to a page: its gradient has an id.
 */
export function MarkBackdrop() {
  return (
    <svg viewBox="21.5 25.5 53 49" className="veil-feature-hero__mark" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="veil-mark-fade" gradientUnits="userSpaceOnUse" x1="22" y1="26" x2="70" y2="74">
          <stop offset="0%" stopColor="#FDDA24" stopOpacity="0.13" />
          <stop offset="100%" stopColor="#FDDA24" stopOpacity="0.02" />
        </linearGradient>
      </defs>
      <rect x="22" y="26" width="52" height="12" rx="6" />
      <rect x="28" y="44" width="40" height="12" rx="6" />
      <rect x="34" y="62" width="28" height="12" rx="6" />
    </svg>
  )
}
