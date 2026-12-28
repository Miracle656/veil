/** Which page unlocking may go back to (lib/unlockReturn.ts). */
import { readFileSync, readdirSync } from 'fs'
import { join, relative } from 'path'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { TextDecoder, TextEncoder })

import { beginTx, endTx } from '../txState'
import { UNLOCK_RETURN_KEY, isReturnable, keepForUnlock, takeUnlockReturn, visitPage } from '../unlockReturn'
import { walletSession } from '../walletStorage'

const APP = join(__dirname, '../../app')
const PAYEE = 'G' + 'A'.repeat(55)

/** Every page there is, as [route, source]. */
const pages: [string, string][] = readdirSync(APP, { recursive: true, encoding: 'utf8' })
  .filter((file) => /(^|\/)page\.tsx$/.test(file))
  .map((file) => [`/${relative('.', join(file, '..'))}`.replace(/^\/\.?$/, '/'), readFileSync(join(APP, file), 'utf8')])

beforeEach(() => {
  sessionStorage.clear()
  visitPage('/', '')
})

describe('the pages it goes back to', () => {
  // Breaks: a page is added that locks, and unlocking there leads Home again.
  it('are all those that lock, and only pages that exist', () => {
    expect(pages.length).toBeGreaterThan(40)
    // The page of a money link sends to /lock only when its button is pressed.
    const locks = pages.filter(([route, source]) => /'\/lock'|useInactivityLock\(/.test(source) || /^\/(claim|mt?)(\/|$)/.test(route)).map(([route]) => route)
    const back = pages.map(([route]) => route).filter((route) => isReturnable(route.replace('[code]', 'USDC').replace('[feature]', 'perps').replace('claim/[id]', `claim/${'ab'.repeat(36)}`)))
    // Creating a wallet is no page to come back to, and components/ConnectResume.tsx brings another app's request back.
    expect(back.sort()).toEqual(locks.filter((route) => route !== '/' && route !== '/connect').sort())
  })

  it.each(['/yield?try=mainnet', '/receive/other-chain', `/send?to=${PAYEE}&amount=5&memo=a+b`, '/token/USDC?issuer=GABC', '/settings/passkeys', '/m', '/mt', '/m?a=1', `/claim/${'ab'.repeat(36)}?network=testnet`])('%s', (page) => {
    expect(isReturnable(page)).toBe(true)
  })

  it.each([
    'https://example.com/send', '//example.com', '//example.com/send', '/\\example.com', '\\\\example.com', 'javascript:alert(1)',
    'send', '', '/', '/?a=1', '/lock', '/lock?a=1', '/offline', '/recover', '/connect?app=santa', '/api/rpc/mainnet', '/api',
    '/no-such-page', '/send/more', '/send/', '/SEND', '/%73end', '/token', '/token/', '/token/a/b', '/token/..', '/token/%2e%2e', '/send/../api', '/./send',
    ' /send', '/send\n', '/send?a=1\n', '/send#there', '/send?a=1#there', '/constructor', '/__proto__',
    // Never with the key of a money link in it.
    '/m#code', '/mt#code.note', `/claim/${'ab'.repeat(36)}#s=key`, '/claim', '/claim/abc', '/claim/', '/m/a',
  ])('never %j', (page) => {
    expect(isReturnable(page)).toBe(false)
  })

  it('never one with a query too long to be one of ours', () => {
    expect(isReturnable(`/send?${'a'.repeat(5_000)}`)).toBe(false)
  })
})

describe('what is kept', () => {
  it('is used once', () => {
    visitPage('/yield', 'try=mainnet')
    expect(takeUnlockReturn()).toBe('/yield?try=mainnet')
    expect(takeUnlockReturn()).toBeNull()
  })

  it('is checked again when it is read', () => {
    for (const written of ['//example.com', 'https://example.com', '/lock', '/no-such-page']) {
      sessionStorage.setItem(UNLOCK_RETURN_KEY, written)
      expect(takeUnlockReturn()).toBeNull()
      expect(sessionStorage.getItem(UNLOCK_RETURN_KEY)).toBeNull()
    }
  })

  // Breaks: a page left long ago comes up after some later unlock.
  it('is only the last page: another one, or an open wallet, forgets it', () => {
    visitPage('/yield', '')
    visitPage('/contacts', '')
    expect(takeUnlockReturn()).toBeNull()

    visitPage('/yield', '')
    walletSession.setItem('invisible_wallet_address', 'CWALLET')
    visitPage('/activity', '')
    expect(sessionStorage.getItem(UNLOCK_RETURN_KEY)).toBeNull()
  })

  // Breaks: somebody new who opened /perps makes a wallet and lands on Home.
  it('waits while a wallet is made or recovered', () => {
    visitPage('/perps', 'market=btc')
    for (const between of ['/lock', '/', '/recover', '/lock']) visitPage(between, '')
    expect(takeUnlockReturn()).toBe('/perps?market=btc')
  })

  it('is nothing at all when storage is blocked', () => {
    const blocked = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    expect(() => visitPage('/yield', '')).not.toThrow()
    blocked.mockRestore()
    expect(takeUnlockReturn()).toBeNull()
  })
})

describe('a request in a link', () => {
  const request = `to=${PAYEE}&amount=5`
  const open = () => walletSession.setItem('invisible_wallet_address', 'CWALLET')
  const locked = () => { sessionStorage.clear(); keepForUnlock() }

  it('comes back while nothing was sent from it', () => {
    open()
    visitPage('/send', request)
    locked()
    expect(takeUnlockReturn()).toBe(`/send?${request}`)
  })

  // Breaks: a payment already made is filled in again after the idle lock.
  it('does not come back once something was sent there: the page alone does', () => {
    open()
    visitPage('/send', request)
    beginTx()
    endTx()
    locked()
    expect(takeUnlockReturn()).toBe('/send')
  })

  it('never comes back to a private payment, which does not say when it is sent', () => {
    open()
    visitPage('/privacy/send', request)
    locked()
    expect(takeUnlockReturn()).toBe('/privacy/send')
  })
})
