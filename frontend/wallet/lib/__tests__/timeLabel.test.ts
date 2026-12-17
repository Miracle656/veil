import { timeLabel } from '../timeLabel'

const now = new Date(2026, 11, 17, 17, 30).getTime()

it('gives only the time for a moment today', () => {
  const label = timeLabel(new Date(2026, 11, 17, 14, 2).getTime(), now)
  expect(label).toMatch(/0?2:02|14:02/)
  expect(label).not.toContain('17')
})

it('gives the date too for any other day', () => {
  expect(timeLabel(new Date(2026, 11, 16, 14, 2).getTime(), now)).toContain('16')
})
