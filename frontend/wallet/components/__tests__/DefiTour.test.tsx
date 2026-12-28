/** When the DeFi tour starts, how it is moved through, and how it leaves the page (components/tour). */
import * as React from 'react'
import { readFileSync } from 'fs'
import { join } from 'path'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

jest.mock('next/navigation', () => ({
  usePathname: () => '/dashboard',
  useRouter: () => ({ push: jest.fn(), prefetch: jest.fn() }),
}))
jest.mock('../../lib/yield/openToAll', () => ({ MAINNET_OPEN_TO_ALL: false }))
let mockNetwork = 'testnet'
const mockSwitch = jest.fn((_to: string, _page?: string) => true)
jest.mock('@/lib/network', () => ({
  ...jest.requireActual('@/lib/network'),
  getNetworkName: () => mockNetwork,
  setActiveNetwork: (to: string, page?: string) => mockSwitch(to, page),
}))

import { DefiTiles } from '../DefiTiles'
import { ModeSplash } from '../ModeSplash'
import { ModeSwitch } from '../ModeSwitch'
import { EmptyTestWallet } from '../defi/EmptyTestWallet'
import { READ_MS } from '../tour/Tour'
import { ShowAround } from '../tour/ShowAround'
import { MAIN_TOUR_KEY, PAGE_TOURS_KEY } from '../../lib/defiTourState'
import { beginTx, endTx } from '../../lib/txState'
import { modeSettled, setWalletMode } from '../../lib/walletMode'
import { walletSession } from '../../lib/walletStorage'

/** Longer than a tour that starts by itself waits for a page to settle, and for the tour to be loaded. */
const LONG_ENOUGH = 900
const wait = (ms: number) => act(() => new Promise<void>((done) => setTimeout(done, ms)))

/** The page's clock, which a test can move on: a press counts only once a card has been there for a moment. */
let ahead = 0
const clock = performance.now.bind(performance)
const later = () => {
  ahead += READ_MS
}

let still = true
beforeAll(() => {
  Object.defineProperty(performance, 'now', { configurable: true, value: () => clock() + ahead })
  const nextFrame = window.requestAnimationFrame.bind(window)
  window.requestAnimationFrame = (draw) => nextFrame(() => draw(performance.now()))
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function () {
    if (!this.open) return
    this.removeAttribute('open')
    setTimeout(() => this.dispatchEvent(new Event('close')))
  }
  // jsdom lays nothing out: everything not hidden has a size.
  const box = { x: 0, y: 0, left: 0, top: 0, right: 200, bottom: 50, width: 200, height: 50 }
  Element.prototype.getClientRects = function () {
    return (this.closest('[hidden]') ? [] : [box]) as unknown as DOMRectList
  }
  Element.prototype.getBoundingClientRect = () => box as DOMRect
  window.scrollTo = ((to: ScrollToOptions) => {
    Object.defineProperty(window, 'scrollY', { configurable: true, value: to.top })
  }) as typeof window.scrollTo
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({ matches: still && query.includes('reduce'), media: query }) })
})

beforeEach(() => {
  still = true
  mockNetwork = 'testnet'
  mockSwitch.mockReset().mockReturnValue(true)
  window.scrollTo({ top: 0 })
  localStorage.clear()
  sessionStorage.clear()
  window.history.replaceState(null, '', '/dashboard')
  walletSession.setItem('invisible_wallet_address', 'C')
  setWalletMode('basic')
  modeSettled('basic')
})
afterEach(() => {
  cleanup()
  endTx()
  document.body.innerHTML = ''
  jest.restoreAllMocks()
})

const Home = () => (
  <>
    <ModeSwitch />
    <DefiTiles />
    <ModeSplash />
  </>
)
/** The page of a tour, as far as the tour can see it. */
const Pools = ({ names = ['pools-list', 'pools-account', 'pools-know', 'pools-none'] }: { names?: string[] }) => (
  <>
    <ShowAround place="pools" />
    {names.map((name) => (
      <p key={name} data-tour={name} />
    ))}
  </>
)

/** At once, however new the card is. */
const tap = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const press = (name: string) => {
  later()
  tap(name)
}
const tour = () => document.querySelector<HTMLDialogElement>('dialog[data-tour-dialog][open]')
const opened = () => waitFor(() => expect(tour()).not.toBeNull(), { timeout: 3000 })
const quickKey = (name: string, more = {}) => fireEvent.keyDown(document.activeElement!, { key: name, ...more })
const key = (name: string, more = {}) => {
  later()
  quickKey(name, more)
}
const title = () => tour()?.querySelector('[data-now] h2')?.textContent
const count = () => tour()?.querySelector('.veil-guide__count')?.textContent

describe('starting by itself', () => {
  it('follows the first change to DeFi, once', async () => {
    render(<Home />)
    await wait(LONG_ENOUGH)
    expect(tour()).toBeNull()
    press('DeFi')
    await opened()
    expect(title()).toBe('One wallet, two views')
    key('Escape')
    await waitFor(() => expect(document.querySelector('dialog')).toBeNull())

    press('Basic')
    press('DeFi')
    await wait(LONG_ENOUGH)
    expect(tour()).toBeNull()
  })

  it('waits until the splash has gone', async () => {
    still = false
    render(<Home />)
    press('DeFi')
    await wait(1700)
    expect(document.querySelector('[data-testid="mode-splash"]')).not.toBeNull()
    expect(tour()).toBeNull()
    await opened()
    expect(document.querySelector('[data-testid="mode-splash"]')).toBeNull()
  })

  it('waits for Home when the change was made on another page', async () => {
    const elsewhere = render(<ModeSwitch />)
    press('DeFi')
    await wait(LONG_ENOUGH)
    expect(tour()).toBeNull()
    elsewhere.unmount()
    render(<Home />)
    await opened()
  })

  // Breaks: somebody who came by a link, or came back in DeFi mode, is met by a tour they did not ask for.
  it('does not follow a stored mode', async () => {
    setWalletMode('defi')
    render(<Home />)
    await wait(LONG_ENOUGH)
    expect(tour()).toBeNull()
  })

  it.each<[string, () => void]>([
    ['a dialog', () => document.body.insertAdjacentHTML('beforeend', '<dialog open></dialog>')],
    ['a payment under way', beginTx],
    ['something the page is doing', () => document.body.insertAdjacentHTML('beforeend', '<div data-tour-hold=""></div>')],
    ['a page opened by a link that asks for something', () => window.history.replaceState(null, '', '/dashboard?tx=1')],
    ['a locked wallet', () => sessionStorage.clear()],
  ])('never over %s', async (_what, begin) => {
    begin()
    render(<Home />)
    press('DeFi')
    await wait(LONG_ENOUGH)
    expect(tour()).toBeNull()
    // It was not shown, so it is not counted as seen.
    expect(localStorage.getItem(MAIN_TOUR_KEY)).toBeNull()
  })

  // Breaks: a new test wallet's owner is shown around over "Your test wallet is empty" and its button.
  it('never over the offer of test money, nor before it is known whether there is one', async () => {
    localStorage.setItem(MAIN_TOUR_KEY, 'finished')
    const page = (money: { checking?: boolean; empty?: boolean }) => (
      <>
        <EmptyTestWallet money={{ checking: false, empty: false, filling: false, fill: () => {}, ...money }} />
        <Pools />
      </>
    )
    const { rerender } = render(page({ checking: true }))
    await wait(LONG_ENOUGH)
    expect(tour()).toBeNull()
    rerender(page({ empty: true }))
    await wait(LONG_ENOUGH)
    expect(tour()).toBeNull()
    expect(localStorage.getItem(PAGE_TOURS_KEY)).toBeNull()
    // It has come, and nothing was pressed.
    rerender(page({}))
    await opened()
  })

  it('never once the person has begun something', async () => {
    render(<Home />)
    press('DeFi')
    fireEvent.pointerDown(document.body)
    await wait(LONG_ENOUGH)
    expect(tour()).toBeNull()
  })

  it('on a page: for somebody who saw the main one to its end, the first time only', async () => {
    localStorage.setItem(MAIN_TOUR_KEY, 'finished')
    const visit = render(<Pools />)
    await opened()
    expect(tour()!.getAttribute('aria-label')).toBe('Tour of Liquidity pools')
    key('Escape')
    visit.unmount()
    render(<Pools />)
    await wait(LONG_ENOUGH)
    expect(tour()).toBeNull()
  })

  it.each([null, 'started', 'skipped'])('on a page: not when the main one was left at %s', async (left) => {
    if (left) localStorage.setItem(MAIN_TOUR_KEY, left)
    render(<Pools />)
    await wait(LONG_ENOUGH)
    expect(tour()).toBeNull()
  })
})

describe('a page that shows a notice in its own place', () => {
  const Page = ({ place, name, notice }: { place: 'cross-chain' | 'perps' | 'yield'; name: string; notice: boolean }) => (
    <>
      <ShowAround place={place} />
      <p data-tour={name} data-tour-instead={notice ? '' : undefined} />
    </>
  )
  beforeEach(() => localStorage.setItem(MAIN_TOUR_KEY, 'finished'))

  // Breaks: somebody who once saw "Closed for now" is never told by itself what the real page costs and that it cannot be undone.
  it.each([
    ['Cross-chain closed, then open', 'mainnet', 'mainnet', 'cross-chain', 'bridge-closed', 'bridge-amount'],
    ['Perps on mainnet, then on testnet', 'mainnet', 'testnet', 'perps', 'try-testnet', 'perps-side'],
    ['Yield closed, then a page that lends', 'mainnet', 'testnet', 'yield', 'yield-closed', 'yield-amount'],
  ] as const)('%s: each has its own first time', async (_what, before, after, place, closed, open) => {
    mockNetwork = before
    let visit = render(<Page place={place} name={closed} notice />)
    await opened()
    key('Escape')
    visit.unmount()

    visit = render(<Page place={place} name={closed} notice />)
    await wait(LONG_ENOUGH)
    expect(tour()).toBeNull()
    visit.unmount()

    mockNetwork = after
    visit = render(<Page place={place} name={open} notice={false} />)
    await opened()
    key('Escape')
    visit.unmount()

    // Nor does the notice come by itself after the page's own.
    mockNetwork = before
    render(<Page place={place} name={closed} notice />)
    await wait(LONG_ENOUGH)
    expect(tour()).toBeNull()
  })
})

describe('Show me around', () => {
  it('starts it for somebody who skipped, and says how many stops', async () => {
    localStorage.setItem(MAIN_TOUR_KEY, 'skipped')
    render(<Pools />)
    press('Show me around Liquidity pools')
    await opened()
    await waitFor(() => expect(tour()!.querySelector('[aria-live]')!.textContent).toMatch(/^Tour started, 4 stops\. .* 1 of 4\. Pick a pool\. Tap a pool/))
  })

  it('says why not, while something is under way', async () => {
    document.body.insertAdjacentHTML('beforeend', '<div data-tour-hold=""></div>')
    render(<Pools />)
    press('Show me around Liquidity pools')
    await screen.findByText('Finish what you are doing here first, then tap this again.')
    expect(tour()).toBeNull()
  })

  // Breaks: a transfer that never arrives takes the button away for good.
  it('still starts over something left from before', async () => {
    document.body.insertAdjacentHTML('beforeend', '<div data-tour-hold="self"></div>')
    render(<Pools />)
    press('Show me around Liquidity pools')
    await opened()
  })

  it('says so when there is nothing to point at', async () => {
    render(<Pools names={[]} />)
    press('Show me around Liquidity pools')
    await screen.findByText('There is nothing to show here just now.')
    expect(tour()).toBeNull()
  })
})

describe('moving through it', () => {
  const start = async (page: React.ReactElement, name = 'Show me around Liquidity pools') => {
    const shown = render(page)
    const button = screen.getByRole('button', { name })
    button.focus()
    fireEvent.click(button)
    await opened()
    return { ...shown, button }
  }

  it('takes the focus, moves with the arrows, and gives the focus back on Escape', async () => {
    const { button } = await start(<Pools />)
    expect(tour()!.querySelector('.veil-guide__card')).toBe(document.activeElement)
    key('ArrowRight')
    expect([title(), count()]).toEqual(['What you need', '2 of 4'])
    key('ArrowLeft')
    key('ArrowLeft')
    expect([title(), count()]).toEqual(['Pick a pool', '1 of 4'])
    key('Escape')
    expect(tour()).toBeNull()
    expect(document.activeElement).toBe(button)
    screen.getByText('Tour skipped. Show me around starts it again.')
  })

  // Breaks: somebody who says no is left far down a page they were at the top of.
  it('puts the page back where it was scrolled', async () => {
    window.scrollTo({ top: 40 })
    await start(<Pools />)
    window.scrollTo({ top: 900 })
    key('Escape')
    expect(window.scrollY).toBe(40)
  })

  it('leaves the page alone when something else came up on it', async () => {
    window.scrollTo({ top: 40 })
    await start(<Pools />)
    // Its things are at the top here, so the tour goes there.
    await waitFor(() => expect(window.scrollY).toBe(0))
    document.body.insertAdjacentHTML('beforeend', '<dialog open></dialog>')
    await waitFor(() => expect(tour()).toBeNull(), { timeout: 2000 })
    expect(window.scrollY).toBe(0)
  })

  // Breaks: the card goes empty, or turns a color that is on neither side of the move.
  it('draws the new card over the old one, so there are always words to read', async () => {
    await start(<Pools />)
    still = false
    const face = (i: number) => tour()!.querySelector<HTMLElement>(`[data-face="${i}"]`)!
    press('Next')
    await waitFor(() => expect(face(1).style.clipPath).toMatch(/^inset\(0 0 0 /))
    expect(face(0).hasAttribute('data-under')).toBe(true)
    expect(face(1).hasAttribute('data-now')).toBe(true)
    await waitFor(() => expect(face(0).hasAttribute('data-under')).toBe(false), { timeout: 2000 })
    expect(face(1).style.clipPath).toBe('')
    press('Back')
    await waitFor(() => expect(face(0).style.clipPath).toMatch(/% 0(px)? 0(px)?\)$/))
  })

  it('stays on the page while it fades, once closed', async () => {
    await start(<Pools />)
    key('Escape')
    const css = readFileSync(join(__dirname, '../../app/styles/tour.css'), 'utf8')
    // It fades from being closed, not from a mark set after it was hidden.
    expect(document.querySelector('dialog[data-tour-dialog]:not([open])')).not.toBeNull()
    expect(css).toMatch(/dialog\.veil-guide:not\(\[open\]\) \{[^}]*opacity: 0; transition: opacity 200ms/)
    expect(css).toMatch(/dialog\.veil-guide \{[^}]*display: block/)
    await waitFor(() => expect(document.querySelector('dialog')).toBeNull())
  })

  // Breaks: a second tap on Next goes past a card nobody has read, or lands on "Stay on Home" and closes the choices.
  it('does nothing for a press on a card that has only just come, by hand or by key', async () => {
    await start(<Pools />)
    tap('Next')
    expect(count()).toBe('2 of 4')
    tap('Next')
    tap('Skip')
    quickKey('ArrowRight')
    quickKey('ArrowLeft')
    expect(count()).toBe('2 of 4')
    later()
    tap('Next')
    expect(count()).toBe('3 of 4')
    press('Next')
    tap('Done')
    expect(count()).toBe('4 of 4')
    press('Done')
    expect(tour()).toBeNull()
  })

  it('always leaves on Escape', async () => {
    await start(<Pools />)
    tap('Next')
    quickKey('Escape')
    expect(tour()).toBeNull()
  })

  it('keeps Tab inside', async () => {
    await start(<Pools />)
    const [next] = screen.getAllByRole('button', { name: 'Next' })
    const skip = screen.getByRole('button', { name: 'Skip' })
    key('Tab', { shiftKey: true })
    expect(document.activeElement).toBe(skip)
    key('Tab')
    expect(document.activeElement).toBe(next)
  })

  it('reads out each stop as it comes', async () => {
    await start(<Pools />)
    press('Next')
    await waitFor(() => expect(tour()!.querySelector('[aria-live]')!.textContent).toMatch(/2 of 4\. What you need\. Both tokens/))
  })

  it('leaves out a stop whose thing is not there, and counts right', async () => {
    await start(<Pools names={['pools-list', 'pools-none']} />)
    expect(count()).toBe('1 of 2')
    press('Next')
    expect([title(), count()]).toEqual(['Getting it back', '2 of 2'])
    press('Done')
    screen.getByText('Tour finished. You are back on the page.')
  })

  it('goes on when its thing goes, and takes in one that comes late', async () => {
    const { rerender } = await start(<Pools names={['pools-list', 'pools-none']} />)
    rerender(<Pools names={['pools-know', 'pools-none']} />)
    await waitFor(() => expect([title(), count()]).toEqual(['Earn or lose', '1 of 2']), { timeout: 2000 })
    rerender(<Pools names={['pools-list', 'pools-know', 'pools-none']} />)
    await waitFor(() => expect(count()).toBe('2 of 3'), { timeout: 2000 })
  })

  // Breaks: a request to approve something waits unseen behind the tour.
  it('stops when a dialog opens', async () => {
    await start(<Pools />)
    document.body.insertAdjacentHTML('beforeend', '<dialog open></dialog>')
    await waitFor(() => expect(tour()).toBeNull(), { timeout: 2000 })
  })

  it('presses nothing for the person', async () => {
    const pressed = jest.fn()
    document.addEventListener('click', pressed)
    await start(<Pools />)
    pressed.mockClear()
    for (let i = 0; i < 5; i++) key('ArrowRight')
    document.removeEventListener('click', pressed)
    expect(pressed).not.toHaveBeenCalled()
  })
})

describe('the main tour', () => {
  const toTheEnd = async () => {
    render(<Home />)
    press('DeFi')
    await opened()
    const titles = [title()]
    while (count()) {
      key('ArrowRight')
      titles.push(title())
    }
    return titles
  }

  it('goes through every part of Home, then asks where to begin', async () => {
    expect(await toTheEnd()).toEqual([
      'One wallet, two views',
      'Bring dollars in',
      'Fill a pool',
      'Lend your dollars',
      'Up or down',
      'Limit an agent',
      'Where to begin',
    ])
    expect(tour()!.querySelector('h3')).toBeNull()
    const links = Array.from(tour()!.querySelectorAll('a'), (a) => a.getAttribute('href'))
    expect(links).toEqual(['/pools', '/yield', '/perps', '/agent-limits'])
  })

  it('counts as seen to its end from any choice on the last card, Escape too', async () => {
    await toTheEnd()
    key('Escape')
    expect(localStorage.getItem(MAIN_TOUR_KEY)).toBe('finished')
    // Asked for again and skipped: it was still seen to its end once.
    press('Show me around DeFi')
    await opened()
    key('Escape')
    expect(localStorage.getItem(MAIN_TOUR_KEY)).toBe('finished')
    expect(localStorage.getItem(PAGE_TOURS_KEY)).toBeNull()
  })

  it('is a no when it is skipped', async () => {
    render(<Home />)
    press('DeFi')
    await opened()
    press('Skip')
    expect(localStorage.getItem(MAIN_TOUR_KEY)).toBe('skipped')
  })

  it('says on mainnet what is true there', async () => {
    mockNetwork = 'mainnet'
    await toTheEnd()
    expect(Array.from(tour()!.querySelectorAll('a'), (a) => a.getAttribute('href'))).toEqual(['/receive/other-chain', '/pools', '/agent-limits'])
    expect(Array.from(tour()!.querySelectorAll('h3'), (h) => h.textContent)).toEqual(['With real money', 'With test money'])
    key('ArrowLeft')
    key('ArrowLeft')
    expect(tour()!.querySelector('[data-now] p')!.textContent).toMatch(/^Testnet only/)
  })

  // Breaks: "Trade with test dollars" opens Perps on mainnet, which cannot trade, or the tour begins again after it.
  it('goes from the last card on mainnet to testnet and the page, once', async () => {
    mockNetwork = 'mainnet'
    await toTheEnd()
    press('Trade with test dollars')
    expect(mockSwitch.mock.calls).toEqual([['testnet', '/perps']])
    expect(localStorage.getItem(MAIN_TOUR_KEY)).toBe('finished')
    press('Switching to testnet…')
    press('Lend test dollars')
    key('Escape')
    expect(mockSwitch).toHaveBeenCalledTimes(1)
    // The card stays until the browser has left the page.
    expect(title()).toBe('Where to begin')
  })

  it('says so when the browser did not keep the change, and the tour goes on', async () => {
    mockNetwork = 'mainnet'
    mockSwitch.mockReturnValue(false)
    await toTheEnd()
    press('Lend test dollars')
    expect(screen.getByRole('alert').textContent).toMatch('did not let Veil keep the change')
    key('ArrowLeft')
    expect(title()).toBe('Limit an agent')
  })
})

// Last: what storage would not take is kept in memory, for as long as this file runs.
describe('without storage', () => {
  it('works where nothing can be stored, and does not start twice', async () => {
    const blocked = () => {
      throw new Error('blocked')
    }
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked)
    const visit = render(<Home />)
    press('DeFi')
    await opened()
    key('Escape')
    visit.unmount()
    render(<Home />)
    await wait(LONG_ENOUGH)
    expect(tour()).toBeNull()
  })
})
