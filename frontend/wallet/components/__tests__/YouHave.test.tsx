/** The coins beside a swap. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { render, screen } from '@testing-library/react'

import { YouHave } from '../swap/YouHave'

// Breaks: 64.2568 is typed as it is shown, and there is less than that.
it('says no more of a coin than there is, and every digit of less than one', () => {
  render(
    <YouHave
      title="What you have"
      reading={false}
      picked={null}
      coins={[
        { key: 'native', code: 'XLM', issuer: null, balance: '1041.5678999' },
        { key: 'tiny', code: 'AQUA', issuer: 'G' + 'A'.repeat(55), balance: '0.0000019' },
      ]}
    />,
  )
  const [xlm, aqua] = screen.getAllByRole('listitem')
  expect(xlm.textContent).toMatch(/1,041\.5678$/)
  expect(aqua.textContent).toMatch(/0\.0000019$/)
})
