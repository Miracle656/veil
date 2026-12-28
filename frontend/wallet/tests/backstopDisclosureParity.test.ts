/**
 * Backstop disclosure parity & safety gate tests (#1301).
 *
 * Acceptance criteria:
 *   - One component, used by both clients, with no copy-pasted variants
 *   - The first-loss mechanism and the 17-day queue are both stated before the first deposit
 *   - A backstop rate never appears in the same comparison as a lending or savings rate
 *   - The acknowledgement is recorded with a timestamp and the position it covered
 *   - A test asserts the disclosure renders before the deposit action is reachable
 */

import * as React from 'react'
import { TextEncoder, TextDecoder } from 'util'
Object.assign(globalThis, { React, TextEncoder, TextDecoder })

import fs from 'fs'
import path from 'path'
import ReactDOMServer from 'react-dom/server'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import {
  BackstopDisclosure,
  BACKSTOP_DISCLOSURE_COPY,
  backstopAcknowledgementKey,
  clearBackstopAcknowledgement,
  getBackstopAcknowledgement,
  hasAcknowledgedBackstop,
  recordBackstopAcknowledgement,
} from '@veil/backstop-disclosure'

/** `frontend/wallet/tests` → repo root. */
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..')
const CANONICAL_COMPONENT = path.join(
  REPO_ROOT,
  'frontend',
  'mobile',
  'components',
  'BackstopDisclosure.tsx',
)
const WEB_EARN_PAGE = path.join(
  REPO_ROOT,
  'frontend',
  'wallet',
  'app',
  'earn',
  'page.tsx',
)
const MOBILE_EARN_PAGE = path.join(
  REPO_ROOT,
  'frontend',
  'mobile',
  'app',
  '(tabs)',
  'earn.tsx',
)
const WEB_YIELD_PAGE = path.join(
  REPO_ROOT,
  'frontend',
  'wallet',
  'app',
  'yield',
  'page.tsx',
)
const WEB_TSCONFIG = path.join(REPO_ROOT, 'frontend', 'wallet', 'tsconfig.json')
const WEB_JEST = path.join(REPO_ROOT, 'frontend', 'wallet', 'jest.config.js')
const WEB_NEXT = path.join(REPO_ROOT, 'frontend', 'wallet', 'next.config.js')
const MOBILE_TSCONFIG = path.join(REPO_ROOT, 'frontend', 'mobile', 'tsconfig.json')
const MOBILE_TYPECHECK_TSCONFIG = path.join(
  REPO_ROOT,
  'frontend',
  'mobile',
  'tsconfig.typecheck.json',
)

const read = (file: string) => fs.readFileSync(file, 'utf8')

/** All `.ts`/`.tsx` files under `frontend/`, skipping install/build output. */
function walk(dir: string): string[] {
  const files: string[] = []
  const skip = new Set(['node_modules', '.next', '.expo', 'coverage', 'dist', '.git'])
  for (const name of fs.readdirSync(dir)) {
    if (skip.has(name)) continue
    const full = path.join(dir, name)
    const stat = fs.statSync(full)
    if (stat.isDirectory()) files.push(...walk(full))
    else if (/\.(ts|tsx)$/.test(name)) files.push(full)
  }
  return files
}

describe('Backstop disclosure component parity (#1301)', () => {
  it('exists in exactly one canonical file with no copy-pasted variants', () => {
    expect(fs.existsSync(CANONICAL_COMPONENT)).toBe(true)

    const walletCopy = path.join(
      REPO_ROOT,
      'frontend',
      'wallet',
      'components',
      'BackstopDisclosure.tsx',
    )
    expect(fs.existsSync(walletCopy)).toBe(false)

    const re = /export\s+function\s+BackstopDisclosure\b/
    const defining = walk(path.join(REPO_ROOT, 'frontend'))
      .filter((file) => re.test(read(file)))
      .map((file) => path.normalize(file))
    expect(defining).toEqual([path.normalize(CANONICAL_COMPONENT)])
  })

  it('pins @veil/backstop-disclosure to that exact file across web and mobile configs', () => {
    const parseJson = (file: string) =>
      JSON.parse(read(file).replace(/^\s*\/\/.*$/gm, '')) as {
        compilerOptions?: { paths?: Record<string, string[]> }
      }

    expect(
      parseJson(WEB_TSCONFIG).compilerOptions?.paths?.['@veil/backstop-disclosure'] ?? [],
    ).toContain('../mobile/components/BackstopDisclosure')
    expect(
      parseJson(MOBILE_TSCONFIG).compilerOptions?.paths?.['@veil/backstop-disclosure'] ?? [],
    ).toContain('./components/BackstopDisclosure')
    expect(
      parseJson(MOBILE_TYPECHECK_TSCONFIG).compilerOptions?.paths?.[
        '@veil/backstop-disclosure'
      ] ?? [],
    ).toContain('./components/BackstopDisclosure')

    expect(read(WEB_JEST)).toMatch(
      /'\^@veil\/backstop-disclosure\$':\s*'<rootDir>\/\.\.\/mobile\/components\/BackstopDisclosure'/,
    )
    expect(read(WEB_NEXT)).toContain('../mobile/components/BackstopDisclosure')
  })

  it('is imported by both web and mobile Earn entry points', () => {
    expect(read(WEB_EARN_PAGE)).toContain("from '@veil/backstop-disclosure'")
    expect(read(MOBILE_EARN_PAGE)).toContain("from '../../components/BackstopDisclosure'")
  })

  it('uses theme CSS variables on web rather than hardcoded colours', () => {
    const source = read(CANONICAL_COMPONENT)
    const webSection = source.slice(source.indexOf('// Web DOM rendering'))
    expect(webSection).toContain('var(--fg)')
    expect(webSection).toContain('var(--muted)')
    expect(webSection).toContain('var(--down)')
    expect(webSection).toContain('var(--card)')
    expect(webSection).toContain('var(--line)')
    expect(webSection).toContain('var(--accent)')
    expect(webSection).not.toMatch(/#(?:ffffff|ffb300|000000)/i)
  })
})

describe('Backstop disclosure copy requirements (#1301)', () => {
  it('states what the position is in one sentence: insuring the pool and paid for it', () => {
    expect(BACKSTOP_DISCLOSURE_COPY.INSURING_POOL).toBe(
      'You are insuring this pool, and you are paid for it.',
    )
  })

  it('states what happens on loss: share value falls and cannot leave for 17 days', () => {
    expect(BACKSTOP_DISCLOSURE_COPY.LOSS_AND_QUEUE).toBe(
      'When the pool takes a loss, your share value falls, and you cannot leave for 17 days.',
    )
  })

  it('states clearly that it is not a savings account and not a deposit', () => {
    expect(BACKSTOP_DISCLOSURE_COPY.NOT_SAVINGS_OR_DEPOSIT).toBe(
      'This is not a savings account and not a deposit.',
    )
  })

  it('explains the first-loss mechanism and the 17-day queue before first deposit', () => {
    expect(BACKSTOP_DISCLOSURE_COPY.FIRST_LOSS_MECHANISM).toContain('first-loss capital')
    expect(BACKSTOP_DISCLOSURE_COPY.FIRST_LOSS_MECHANISM).toContain('17-day queue')
  })
})

describe('Rate separation: never render a backstop rate beside lending or savings (#1301)', () => {
  it('mobile earn renders the Backstop card outside the lending pool list with no rate', () => {
    const mobileEarn = read(MOBILE_EARN_PAGE)
    const match = mobileEarn.match(/testID="earn-backstop-section"[\s\S]*?<\/View>/)
    expect(match).not.toBeNull()
    expect(match![0]).not.toMatch(/\d+%\s*APY|\b\d+(\.\d+)?%\b|\bAPY\b|\brate\b/i)
  })

  it('web earn renders the Backstop card outside the lending pool list with no rate', () => {
    const webEarn = read(WEB_EARN_PAGE)
    const match = webEarn.match(/data-testid="earn-backstop-card"[\s\S]*?<\/section>/)
    expect(match).not.toBeNull()
    expect(match![0]).not.toMatch(/\d+%\s*APY|\b\d+(\.\d+)?%\b|\bAPY\b|\brate\b/i)
  })

  it('web Yield page never mixes a backstop deposit rate into its venue comparison list', () => {
    const yieldPage = read(WEB_YIELD_PAGE)
    expect(yieldPage).not.toMatch(/backstop.*apy|backstop.*rate/i)
  })
})

describe('Acknowledgement local recording and clearing (#1301, #743)', () => {
  const TEST_POOL_ID = 'CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD'

  beforeEach(() => {
    window.localStorage.clear()
  })

  it('records acknowledgement locally with an ISO timestamp and covered poolId', async () => {
    const beforeMs = Date.now()
    const ack = await recordBackstopAcknowledgement(TEST_POOL_ID)
    const afterMs = Date.now()

    expect(ack.poolId).toBe(TEST_POOL_ID)
    expect(Date.parse(ack.timestamp)).toBeGreaterThanOrEqual(beforeMs)
    expect(Date.parse(ack.timestamp)).toBeLessThanOrEqual(afterMs)

    expect(await getBackstopAcknowledgement(TEST_POOL_ID)).toEqual(ack)
    expect(await hasAcknowledgedBackstop(TEST_POOL_ID)).toBe(true)
    expect(window.localStorage.getItem(backstopAcknowledgementKey(TEST_POOL_ID))).not.toBeNull()
  })

  it('clears the locally stored acknowledgement when requested', async () => {
    await recordBackstopAcknowledgement(TEST_POOL_ID)
    expect(await hasAcknowledgedBackstop(TEST_POOL_ID)).toBe(true)

    await clearBackstopAcknowledgement(TEST_POOL_ID)
    expect(await hasAcknowledgedBackstop(TEST_POOL_ID)).toBe(false)
    expect(await getBackstopAcknowledgement(TEST_POOL_ID)).toBeNull()
    expect(window.localStorage.getItem(backstopAcknowledgementKey(TEST_POOL_ID))).toBeNull()
  })

  it('returns false for an unacknowledged position', async () => {
    expect(await hasAcknowledgedBackstop('unacknowledged-pool-id')).toBe(false)
  })
})

describe('Deposit action gating on web (#1301)', () => {
  const POOL_ID = 'CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD'

  beforeEach(() => {
    window.localStorage.clear()
  })

  afterEach(() => {
    cleanup()
  })

  it('renders the disclosure before the deposit action is reachable in SSR markup', () => {
    const html = ReactDOMServer.renderToStaticMarkup(
      React.createElement(BackstopDisclosure, {
        poolId: POOL_ID,
        poolName: 'Fixed',
        children: ({ acknowledged }) =>
          React.createElement(
            'button',
            { id: 'deposit-btn', disabled: !acknowledged },
            'Deposit',
          ),
      }),
    )

    expect(html).toContain(BACKSTOP_DISCLOSURE_COPY.INSURING_POOL)
    expect(html).toContain(BACKSTOP_DISCLOSURE_COPY.LOSS_AND_QUEUE)
    expect(html).toContain(BACKSTOP_DISCLOSURE_COPY.NOT_SAVINGS_OR_DEPOSIT)
    expect(html).toContain(BACKSTOP_DISCLOSURE_COPY.FIRST_LOSS_MECHANISM.replace(/'/g, '&#x27;'))
    expect(html.indexOf(BACKSTOP_DISCLOSURE_COPY.LOSS_AND_QUEUE)).toBeLessThan(
      html.indexOf('id="deposit-btn"'),
    )
    expect(html).toContain('disabled=""')
  })

  it('gates Deposit until ticked, clears stored ack when unticked, and syncs returning users', async () => {
    function Harness({ poolId = POOL_ID }: { poolId?: string }) {
      const [parentAck, setParentAck] = React.useState(false)
      return React.createElement(BackstopDisclosure, {
        poolId,
        poolName: 'Fixed',
        onAcknowledgeChange: (ack) => setParentAck(ack),
        children: ({ acknowledged }: { acknowledged: boolean }) =>
          React.createElement(
            'button',
            { type: 'button', disabled: !acknowledged || !parentAck },
            'Deposit',
          ),
      })
    }

    const view = render(React.createElement(Harness))
    const depositBtn = () => screen.getByRole('button', { name: 'Deposit' }) as HTMLButtonElement
    const checkbox = () =>
      screen.getByTestId('backstop-acknowledge-checkbox') as HTMLInputElement
    const gatedContainer = () => screen.getByTestId('backstop-gated-content')

    // Disclosure text appears in the document before the deposit button
    const text = view.container.textContent ?? ''
    expect(text.indexOf(BACKSTOP_DISCLOSURE_COPY.INSURING_POOL)).toBeLessThan(
      text.indexOf('Deposit'),
    )
    expect(text.indexOf(BACKSTOP_DISCLOSURE_COPY.LOSS_AND_QUEUE)).toBeLessThan(
      text.indexOf('Deposit'),
    )
    expect(text.indexOf(BACKSTOP_DISCLOSURE_COPY.NOT_SAVINGS_OR_DEPOSIT)).toBeLessThan(
      text.indexOf('Deposit'),
    )

    // Initially unchecked and unreachable
    expect(checkbox().checked).toBe(false)
    expect(depositBtn().disabled).toBe(true)
    expect(gatedContainer().hasAttribute('inert')).toBe(true)

    // Ticking stores acknowledgement with timestamp + poolId and enables Deposit
    await act(async () => {
      fireEvent.click(checkbox())
    })
    await waitFor(async () => {
      expect(checkbox().checked).toBe(true)
      expect(depositBtn().disabled).toBe(false)
      expect(gatedContainer().hasAttribute('inert')).toBe(false)
      expect(await hasAcknowledgedBackstop(POOL_ID)).toBe(true)
    })

    // Unticking clears the stored acknowledgement and re-locks Deposit
    await act(async () => {
      fireEvent.click(checkbox())
    })
    await waitFor(async () => {
      expect(checkbox().checked).toBe(false)
      expect(depositBtn().disabled).toBe(true)
      expect(gatedContainer().hasAttribute('inert')).toBe(true)
      expect(await hasAcknowledgedBackstop(POOL_ID)).toBe(false)
    })

    // Returning user with stored acknowledgement gets ticked checkbox AND enabled Deposit button
    view.unmount()
    await recordBackstopAcknowledgement(POOL_ID)
    render(React.createElement(Harness))
    await waitFor(() => {
      expect(checkbox().checked).toBe(true)
      expect(depositBtn().disabled).toBe(false)
      expect(gatedContainer().hasAttribute('inert')).toBe(false)
    })
  })
})
