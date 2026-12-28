/** Where a page opened by a link is scrolled to on a phone: its first element, below the bar. */
import { readFileSync } from 'fs'
import { join } from 'path'

const read = (path: string) => readFileSync(join(__dirname, '../..', path), 'utf8')

// Breaks: a page opened from far down Home has its title under the bar.
it('leaves the room above a page that AppShell gives it', () => {
  const room = /<main[\s\S]*?max-lg:pt-\[(\d+)px\]/.exec(read('components/AppShell.tsx'))?.[1]
  expect(room).toBeDefined()
  expect(read('app/styles/shell.css')).toContain(`@media (max-width: 1023px) { main > * { scroll-margin-top: ${room}px; } }`)
})
