/**
 * A transfer amount as people read it. Horizon sends every amount with seven
 * fixed decimals ("250.0000000"); this drops the trailing zeros and groups the
 * thousands ("1,000", "12.5"). It works on the string, so no digit is rounded
 * away however large the amount.
 */
export function formatTxAmount(amount: string): string {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(amount.trim())
  if (!match) return amount
  const [, sign, whole, fraction = ''] = match
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const significant = fraction.replace(/0+$/, '')
  return sign + grouped + (significant ? `.${significant}` : '')
}

/**
 * A token quantity as people read it: grouped thousands, up to four decimals,
 * no trailing zeros. Below 1 it keeps Stellar's seven decimals, so a real
 * holding or a day's interest never rounds down to 0.
 */
export function formatTokenAmount(raw: string | number): string {
  const n = typeof raw === 'number' ? raw : parseFloat(raw)
  if (!Number.isFinite(n)) return String(raw)
  return formatTxAmount(Math.abs(n) >= 1 || n === 0 ? n.toFixed(4) : n.toFixed(7))
}

/**
 * What is held or free, as formatTokenAmount says it but never more than there
 * is, so that a sum that is shown can be typed and spent.
 */
export function formatHeld(amount: string): string {
  return formatTxAmount(amount.trim().replace(/^(\d*[1-9]\d*\.\d{4})\d+$/, '$1'))
}
