/** @jest-environment node */
import { readFileSync } from 'fs'
import { join } from 'path'

const read = (file: string) => readFileSync(join(__dirname, '../..', file), 'utf8')

// Breaks: a page opened from far down another one stops about 90 px down, with its title behind the Basic | DeFi switch.
// Next goes to the top and then looks where the page is. While that scroll is still gliding the page looks too
// high, so Next scrolls to its first element instead. This attribute tells it to jump.
it('while scrolling glides, <html> tells Next so', () => {
  expect(read('app/globals.css')).toMatch(/html \{[^}]*scroll-behavior: smooth/)
  expect(read('app/layout.tsx')).toMatch(/<html [^>]*data-scroll-behavior="smooth"/)
})
