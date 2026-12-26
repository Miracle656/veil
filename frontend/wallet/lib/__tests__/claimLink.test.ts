/** A money link as it is opened (lib/claimLink.ts): what is read out of it, and where its key is kept meanwhile. */
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { TextDecoder, TextEncoder })

import { Keypair } from '@stellar/stellar-sdk'

import { closeLink, forgetLink, goOnAfterUnlock, linkVisit, openLink, readClaimLink } from '../claimLink'
import { linkCode, linkKey, linkUrl } from '../moneyLink'

const sender = Keypair.random()
/** What stands in a link, and the account that it leads to. */
const made = (network: 'mainnet' | 'testnet', number: string) => ({ code: linkCode(sender, network, number), account: linkKey(sender, network, number).publicKey() })
const { code: CODE, account: ACCOUNT } = made('mainnet', '1')
const { code: S, account: TEST_ACCOUNT } = made('testnet', '1')
/** A link of the older kind has the secret key itself in it. */
const old = Keypair.random()
const OLD = old.secret()
const SITE = 'https://app.useveilapp.xyz'
const OLD_ID = `${'0'.repeat(8)}${'ab'.repeat(32)}`

/** The address of the link that is open, or nothing when there is none with a key. */
const hrefOf = (kept: ReturnType<typeof openLink>) => ('href' in kept ? kept.href : '')
/** All that this browser keeps, and the address of the page. */
const everywhere = () => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, window.location.href])

beforeEach(() => {
  forgetLink()
  sessionStorage.clear()
  window.history.replaceState(null, '', '/m')
})

describe('what a link says', () => {
  it('is its network, its key and its note', () => {
    const read = readClaimLink(linkUrl(CODE, 'mainnet', 'For the taxi & tea'))
    expect(read).toMatchObject({ ok: true, network: 'mainnet', account: ACCOUNT, oldId: null, note: 'For the taxi & tea' })
    expect(read.ok && read.key.publicKey()).toBe(ACCOUNT)
    expect(readClaimLink(linkUrl(S, 'testnet'))).toMatchObject({ ok: true, network: 'testnet', account: TEST_ACCOUNT, note: '' })
  })

  it('is read out of an older link too', () => {
    expect(readClaimLink(`${SITE}/claim/${OLD_ID}?network=testnet&note=Lunch#s=${OLD}`)).toMatchObject({ ok: true, network: 'testnet', account: old.publicKey(), oldId: OLD_ID, note: 'Lunch' })
  })

  it('is nothing without its key', () => {
    for (const none of [`${SITE}/m`, `${SITE}/mt#`, `${SITE}/m?a=1#`, `${SITE}/claim/${OLD_ID}?network=mainnet`, `${SITE}/claim/${OLD_ID}?network=mainnet#s=`]) {
      expect(readClaimLink(none)).toEqual({ ok: false, why: 'missing' })
    }
    expect(readClaimLink(`${SITE}/m#${CODE.slice(0, 20)}`)).toEqual({ ok: false, why: 'cut' })
  })

  // Breaks: real money is taken for test money, or the other way round, because the network was guessed.
  it('is refused with the code of the other network', () => {
    expect(readClaimLink(linkUrl(S, 'mainnet'))).toEqual({ ok: false, why: 'other-network' })
    expect(readClaimLink(linkUrl(CODE, 'testnet'))).toEqual({ ok: false, why: 'other-network' })
  })

  it.each([
    ['a letter changed', `/m#${CODE.slice(0, 10)}${CODE[10] === 'A' ? 'B' : 'A'}${CODE.slice(11)}`], ['a secret key for a code', `/m#${OLD}`],
    ['an older link of no network', `/claim/${OLD_ID}#s=${OLD}`], ['an older link of another network', `/claim/${OLD_ID}?network=futurenet#s=${OLD}`], ['two networks', `/claim/${OLD_ID}?network=mainnet&network=testnet#s=${OLD}`],
    ['a letter of an older key changed', `/claim/${OLD_ID}?network=mainnet#s=${OLD.slice(0, 10)}${OLD[10] === 'A' ? 'B' : 'A'}${OLD.slice(11)}`], ['an older key cut short', `/claim/${OLD_ID}?network=mainnet#s=${OLD.slice(0, 40)}`],
    ['an address for a key', `/claim/${OLD_ID}?network=mainnet#s=${old.publicKey()}`], ['two keys', `/claim/${OLD_ID}?network=mainnet#s=${OLD}&s=${OLD}`], ['no balance', `/claim/abc?network=mainnet#s=${OLD}`],
  ])('is refused with %s', (_, path) => {
    expect(readClaimLink(SITE + path)).toEqual({ ok: false, why: 'changed' })
  })

  // Breaks: whoever makes a link puts a web address or an instruction with markup on Veil's own page.
  it.each(['Go to example.com', 'see https://a.b', 'www.veil', '<b>hi</b>', 'x'.repeat(81), 'veil:send', '10.0.0.1', '[a](b)'])('shows no note such as %j', (note) => {
    expect(readClaimLink(linkUrl(CODE, 'mainnet', note))).toMatchObject({ ok: true, note: '' })
  })

  it('has a note on one line, without characters that hide', () => {
    expect(readClaimLink(linkUrl(CODE, 'mainnet', ' For\n the\u202E taxi '))).toMatchObject({ note: 'For the taxi' })
  })
})

describe('while it is open', () => {
  const url = linkUrl(S, 'testnet', 'Tea')
  const visit = (href: string) => window.history.replaceState(null, '', href.replace(SITE, ''))

  // Breaks: the key stays in the address bar, and with it in the browser's history and in every picture of the screen.
  it('leaves the address bar as it is read, and is there again when the page is loaded again', () => {
    visit(url)
    expect(openLink()).toMatchObject({ href: expect.stringContaining(S), go: false })
    expect(window.location.href).toBe('http://localhost/mt')
    // Loaded again: nothing in the address, and the tab still has it.
    jest.isolateModules(() => {
      const again = require('../claimLink') as typeof import('../claimLink')
      expect(hrefOf(again.openLink())).toContain(S)
    })
    expect(Object.keys(localStorage).some((key) => localStorage.getItem(key)!.includes(S))).toBe(false)
  })

  it('stays in the address inside another app, whose menu opens it in the browser', () => {
    visit(url)
    expect(hrefOf(openLink({ inside: true }))).toContain(S)
    expect(window.location.hash).toContain(S)
  })

  it('stays in the address when this browser keeps nothing', () => {
    const blocked = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    visit(url)
    expect(hrefOf(openLink())).toContain(S)
    expect(window.location.hash).toContain(S)
    blocked.mockRestore()
  })

  // Breaks: the last link's money is shown for a link that was cut.
  it('is not taken for another link that has no key', () => {
    visit(url)
    openLink()
    for (const other of ['/m', '/mt#5v9cmk', '/m#']) {
      visit(SITE + other)
      expect(hrefOf(openLink())).not.toContain(S)
    }
  })

  it('of the older kind leaves the address too, for the page of its network', () => {
    for (const [network, page] of [['testnet', '/mt'], ['mainnet', '/m']]) {
      visit(`${SITE}/claim/${OLD_ID}?network=${network}&note=Tea#s=${OLD}`)
      expect(hrefOf(openLink())).toContain(OLD)
      expect(window.location.href).toBe(`http://localhost${page}`)
      expect(readClaimLink(hrefOf(openLink()))).toMatchObject({ ok: true, network, oldId: OLD_ID })
    }
  })

  it('is replaced by the next link', () => {
    visit(url)
    openLink()
    const next = made('testnet', '2').code
    visit(linkUrl(next, 'testnet'))
    expect(hrefOf(openLink())).toContain(next)
    expect(everywhere()).not.toContain(S)
  })

  it('goes on by itself once after unlocking, when it was asked to', () => {
    visit(url)
    openLink()
    goOnAfterUnlock(true)
    linkVisit('/lock')
    expect(openLink()).toMatchObject({ go: true })
    // The page can be put on screen twice before it knows what is in the link.
    expect(openLink()).toMatchObject({ go: true })
    // Next puts the first address back when the page is shown again.
    visit(url)
    expect(openLink()).toMatchObject({ go: true })
    expect(window.location.hash).toBe('')
    goOnAfterUnlock(false)
    expect(openLink()).toMatchObject({ go: false })
    goOnAfterUnlock(true)
    visit(linkUrl(made('testnet', '3').code, 'testnet'))
    expect(openLink()).toMatchObject({ go: false })
  })

  // Breaks: the key of a link lies in the tab long after its page was left.
  it('waits through unlocking and recovering, and is forgotten on any other page', () => {
    visit(url)
    openLink()
    for (const between of ['/lock', '/recover', '/', '/mt']) linkVisit(between)
    expect(hrefOf(openLink())).toContain(S)
    linkVisit('/dashboard')
    expect(everywhere()).not.toContain(S)
    expect(hrefOf(openLink())).not.toContain(S)
  })
})

describe('when it is over', () => {
  // Breaks: a used link's key is still in this browser, or a page loaded again says that the link is cut.
  it('keeps the link’s account alone, so that the page still knows which link it was', () => {
    window.history.replaceState(null, '', linkUrl(S, 'testnet').replace(SITE, ''))
    openLink({ inside: true })
    closeLink('testnet', TEST_ACCOUNT)
    expect(everywhere()).not.toContain(S)
    expect(window.location.href).toBe('http://localhost/mt')
    expect(openLink()).toEqual({ over: { network: 'testnet', account: TEST_ACCOUNT } })
    // Back from the wallet, to which the button led.
    linkVisit('/dashboard')
    expect(openLink()).toEqual({ over: { network: 'testnet', account: TEST_ACCOUNT } })
    // The page of the other network knows nothing of it.
    window.history.replaceState(null, '', '/m')
    expect(openLink()).toEqual({ href: 'http://localhost/m', go: false })
  })

  it('gives nothing back that is no account on a network', () => {
    window.history.replaceState(null, '', '/mt')
    for (const kept of ['{"over":{"network":"testnet","account":"x"}}', '{"over":{"network":"x","account":"' + ACCOUNT + '"}}', 'x', 'null']) {
      sessionStorage.setItem('veil_money_link', kept)
      jest.isolateModules(() => {
        const fresh = require('../claimLink') as typeof import('../claimLink')
        expect(fresh.openLink()).toEqual({ href: 'http://localhost/mt', go: false })
      })
    }
  })
})
