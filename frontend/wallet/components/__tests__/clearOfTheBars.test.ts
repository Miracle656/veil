/** The bars that lie over the page's ends, and what is brought into view. */
import { readFileSync } from 'fs'
import { join } from 'path'

const read = (path: string) => readFileSync(join(__dirname, '../..', path), 'utf8')
const top = /<main[\s\S]*?max-lg:pt-\[(\d+)px\]/.exec(read('components/AppShell.tsx'))?.[1]

// Breaks: on a phone, or with the page zoomed in, the Tab key goes to a button that the bar at the bottom covers.
it('whatever is brought into view stops clear of both bars', () => {
  expect(top).toBeDefined()
  expect(read('app/globals.css')).toMatch(new RegExp(`\\nhtml \\{[^}]*scroll-padding: ${top}px 0 var\\(--tabbar-space\\);`))
})

it('the collection of Veil-ians, whose heading has room of its own above it, comes up to the bar on a phone and to the top on a computer', () => {
  expect(read('app/veil-ians/page.tsx')).toContain(`max-lg:scroll-mt-0 lg:-scroll-mt-[${top}px]`)
})
