/** "14:02" for a moment today, "16 Dec, 14:02" for any other day, in the reader's own format. */
export function timeLabel(ms: number, now: number = Date.now()): string {
  const at = new Date(ms)
  const today = at.toDateString() === new Date(now).toDateString()
  return at.toLocaleString([], {
    hour: '2-digit',
    minute: '2-digit',
    ...(!today && { day: 'numeric', month: 'short' }),
  })
}
