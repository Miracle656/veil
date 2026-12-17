import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { render, screen } from '@testing-library/react'

import { Shout } from '../defi/Shout'

describe('Shout', () => {
  it('reads as one sentence, with the object among the words unspoken', () => {
    render(<Shout lines={['Bring in', 'USDC * to', 'Stellar']} thing="USDC" />)
    const heading = screen.getByRole('heading', { level: 1 })
    expect(heading.textContent!.replace(/\s+/g, ' ').trim()).toBe('Bring in USDC to Stellar')
    expect(heading.querySelector('img')!.getAttribute('alt')).toBe('')
    expect(screen.getByRole('heading', { name: 'Bring in USDC to Stellar' })).toBe(heading)
  })
})
