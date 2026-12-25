/** What Send makes of a deposit address, a pay link, and what another page hands over. */
import { webcrypto } from 'crypto'
import { TextDecoder, TextEncoder } from 'util'

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { TextEncoder, TextDecoder })

import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { encodeMuxedContract } from '@veil/muxed-contract'

import { depositAssets, payLink, type DepositAddress } from '../depositAddresses'
import { depositsAreOpen } from '../depositAddresses'
import { readDepositsTry, stopDepositsTry } from '../depositsOpen'
import { CONTRACT_KIND_CLOSED, DEPOSITS_CLOSED, asDepositAsset, behindAddress, issuerOf, payPath, readDeposit, readHandOver, sendPath, type DepositRequest } from '../depositToPay'
import { encodeSpendingAddress } from '../spendingAddress'
import { isReturnable } from '../unlockReturn'

const WALLET = StrKey.encodeContract(Buffer.alloc(32, 9))
const W = encodeMuxedContract(WALLET, 104n)
const SITE = 'https://app.useveilapp.xyz'
const link = (query: string) => `${SITE}/pay/${W}?${query}`
const read = (text: string) => readDeposit(text) as DepositRequest
const refusal = (text: string) => {
  const said = readDeposit(text)
  expect(said).toMatchObject({ ok: false })
  // Breaks: a part of a request that was refused is filled in.
  expect(Object.keys(said!).sort()).toEqual(['ok', 'reason'])
  return (said as { reason: string }).reason
}

describe('what is typed, pasted or scanned', () => {
  it('is a bare address, and asks for nothing', () => {
    expect(read(` ${W}\n`)).toMatchObject({ ok: true, address: W, contract: WALLET, id: '104', network: 'testnet', asset: null, amount: null, note: '' })
  })

  it('is a whole pay link, as the owner’s screen writes it', () => {
    const entry: DepositAddress = { kind: 'contract', on: WALLET, id: '104', address: W, name: 'Kemi', note: 'Shoes & a bag #2', asset: 'USDC', amount: 125_000_001n, madeAt: 1, fromLedger: 6397499 }
    expect(read(payLink(entry, SITE))).toMatchObject({ ok: true, address: W, asset: 'USDC', amount: 125_000_001n, note: 'Shoes & a bag #2', network: 'testnet', fromLedger: 6397499 })
  })

  it('is found among the words of a chat, and without https://', () => {
    expect(read(`Hello! ${link('n=testnet&asset=XLM&amount=5')} thank you`)).toMatchObject({ address: W, amount: 50_000_000n })
    expect(read(`app.useveilapp.xyz/pay/${W}?n=testnet`)).toMatchObject({ address: W, amount: null })
    expect(refusal(`${link('n=testnet')} ${link('n=testnet&amount=5&asset=XLM')}`)).toMatch(/more than one link/)
  })

  it.each([
    ['a letter that changed', W.replace(/.$/, (last) => (last === 'A' ? 'B' : 'A')), /not right/],
    ['a letter too many', `${W}A`, /not right/],
    ['the number 0', encodeMuxedContract(WALLET, 0n), /not right/],
    ['a link to a changed address', link('n=testnet').replace(/.\?/, (end) => (end === 'A?' ? 'B?' : 'A?')), /address in this link is not right/],
    ['a link to a plain address', `${SITE}/pay/${WALLET}?n=testnet`, /address in this link is not right/],
    ['a link with no network', link('asset=XLM'), /which network/],
    ['a link for real money', link('n=mainnet&asset=XLM&amount=5'), /Do not pay it/],
    ['a link for an asset nobody knows', link('n=testnet&asset=AQUA&amount=5'), /does not know/],
    ['a link with a strange amount', link('n=testnet&asset=XLM&amount=5e3'), /amount in this link/],
    ['a link that says two amounts', link('n=testnet&asset=XLM&amount=5&amount=50'), /twice/],
  ])('is refused in words for %s', (_, text, why) => {
    expect(refusal(text)).toMatch(why)
  })

  it('is nothing of the kind for other addresses, an unfinished one, and other links', () => {
    for (const text of ['', 'W', W.slice(0, 68), WALLET, Keypair.random().publicKey(), 'ada*veil.xyz', 'https://evil.com', `web+stellar:pay?destination=${WALLET}`]) {
      expect(readDeposit(text)).toBeNull()
    }
  })

  // Breaks: a deposit address is paid with real money.
  it('says on mainnet that it cannot be paid, and still reads a link for the test network, to offer the switch', () => {
    expect(readDeposit(W, 'mainnet')).toEqual({ ok: false, reason: DEPOSITS_CLOSED })
    expect(readDeposit(link('n=testnet&asset=XLM&amount=5'), 'mainnet')).toMatchObject({ ok: true, network: 'testnet' })
  })
})

describe('what another page hands over', () => {
  const request = read(link(`n=testnet&asset=EURC&amount=0.0000001&from=77&for=${encodeURIComponent('Ngozi’s # 50% \\ café 👩🏾‍🎨')}`))
  const query = (path: string) => new URL(path, SITE).searchParams

  it('comes back exactly as it was, from Send’s address and from the pay page’s', () => {
    expect(readHandOver(query(sendPath(request)))).toEqual(request)
    expect(readDeposit(SITE + payPath(request))).toEqual(request)
  })

  it('says what is still to come when some of it was paid', () => {
    const partly = { ...request, amount: 200n, rest: 120n }
    expect(readHandOver(query(sendPath(partly)))).toEqual(partly)
    // The pay page adds up what came in by itself.
    expect(payPath(partly)).not.toContain('rest')
    for (const rest of [0n, 200n, 201n]) expect(readHandOver(query(sendPath({ ...partly, rest })))).toMatchObject({ ok: false })
    expect(readHandOver(query(sendPath({ ...partly, amount: null })))).toMatchObject({ ok: false })
  })

  it('is a page that unlocking, and making a wallet, come back to', () => {
    expect(isReturnable(sendPath(request))).toBe(true)
    expect(isReturnable(sendPath({ ...request, note: '👩🏾‍🎨'.repeat(15) }))).toBe(true)
  })

  it('is read as strictly as a link', () => {
    expect(readHandOver(new URLSearchParams({ to: W, n: 'testnet', asset: 'XLM', amount: '-5' }))).toMatchObject({ ok: false })
    expect(readHandOver(new URLSearchParams([['to', W], ['to', W], ['n', 'testnet']]))).toMatchObject({ ok: false })
    expect(readHandOver(new URLSearchParams({ to: `${W}A` }))).toMatchObject({ ok: false })
  })

  it('takes the wallet’s own network when it names none, and never mainnet', () => {
    expect(readHandOver(new URLSearchParams({ to: W, asset: 'XLM', amount: '5' }))).toMatchObject({ ok: true, network: 'testnet' })
    expect(readHandOver(new URLSearchParams({ to: W, asset: 'XLM', amount: '5' }), 'mainnet')).toEqual({ ok: false, reason: DEPOSITS_CLOSED })
    expect(readHandOver(new URLSearchParams({ to: W, n: 'mainnet' }), 'mainnet')).toMatchObject({ ok: false })
  })

  it('names the issuer that is paid, or is refused', () => {
    const asked = { to: W, asset: 'USDC', amount: '5' }
    expect(readHandOver(new URLSearchParams({ ...asked, issuer: issuerOf('USDC')! }))).toMatchObject({ ok: true, asset: 'USDC' })
    expect(readHandOver(new URLSearchParams({ ...asked, issuer: Keypair.random().publicKey() }))).toMatchObject({ ok: false })
  })

  it('is not this when Send was opened for another address', () => {
    expect(readHandOver(new URLSearchParams({ to: WALLET, amount: '5' }))).toBeNull()
    expect(readHandOver(new URLSearchParams())).toBeNull()
  })
})

it('knows an asset by its issuer too', () => {
  for (const { code } of depositAssets('testnet')) expect(asDepositAsset({ code, issuer: issuerOf(code) })).toBe(code)
  expect(asDepositAsset({ code: 'USDC', issuer: Keypair.random().publicKey() })).toBeNull()
  expect(asDepositAsset({ code: 'USDC', issuer: null })).toBeNull()
  expect(asDepositAsset({ code: 'XLM', issuer: issuerOf('USDC') })).toBeNull()
  expect(asDepositAsset({ code: 'AQUA', issuer: null })).toBeNull()
})

describe('a page that is priced in one asset', () => {
  const query = `to=${W}&n=testnet&asset=USDC&amount=5&lock=asset`
  // Breaks: 5 XLM are paid for an order of 5 USDC.
  it('hands the lock over with the payment, and it is kept on the way to the other network', () => {
    const request = readHandOver(new URLSearchParams(query)) as DepositRequest
    expect(request).toMatchObject({ ok: true, asset: 'USDC', locked: true })
    expect(readHandOver(new URL(sendPath(request), SITE).searchParams)).toEqual(request)
    expect(readHandOver(new URLSearchParams(query.replace('&lock=asset', '')))).not.toHaveProperty('locked')
  })

  it('is refused when it names two issuers', () => {
    const issuer = issuerOf('USDC', 'testnet')
    expect(readHandOver(new URLSearchParams(`${query}&issuer=${issuer}&issuer=${WALLET}`))).toMatchObject({ ok: false, reason: expect.stringMatching(/twice/) })
  })
})

describe('an address on an ordinary account (M…)', () => {
  const ACCOUNT = Keypair.random().publicKey()
  const M = encodeSpendingAddress(ACCOUNT, '12345678901234567891')
  const mLink = (query: string) => `${SITE}/pay/${M}?${query}`
  afterEach(stopDepositsTry)

  it('is taken bare on both networks by everybody, and asks for nothing', () => {
    for (const network of ['testnet', 'mainnet'] as const) {
      expect(readDeposit(M, network)).toMatchObject({ ok: true, network, address: M, kind: 'account', contract: ACCOUNT, id: '12345678901234567891', asset: null, amount: null })
    }
    expect(behindAddress(M)).toEqual({ kind: 'account', is: ACCOUNT, id: '12345678901234567891' })
    expect(behindAddress(W)).toEqual({ kind: 'contract', is: WALLET, id: '104' })
    expect(readDeposit(M.slice(0, 40))).toBeNull()
    expect(refusal(`${M.slice(0, -1)}${M.endsWith('A') ? 'B' : 'A'}`)).toBe('This address is not right. Copy the whole of it again.')
  })

  it('in a pay link says what is asked for, and is handed over whole', () => {
    const request = read(mLink('n=testnet&asset=USDC&amount=12.5&for=Invoice+104'))
    expect(request).toMatchObject({ ok: true, address: M, contract: ACCOUNT, kind: 'account', asset: 'USDC', amount: 125_000_000n, note: 'Invoice 104' })
    expect(readHandOver(new URL(sendPath(request), SITE).searchParams)).toEqual(request)
    expect(isReturnable(sendPath(request))).toBe(true)
  })

  // Breaks: a deposit link is paid with real money by somebody who is not in the trial.
  it('in a pay link for mainnet is for the trial alone, where the other kind is closed', () => {
    expect(readDeposit(mLink('n=mainnet&asset=XLM&amount=5'), 'mainnet')).toMatchObject({ ok: false })
    readDepositsTry('?try=mainnet')
    expect(depositsAreOpen('mainnet')).toBe(true)
    expect(readDeposit(mLink('n=mainnet&asset=XLM&amount=5'), 'mainnet')).toMatchObject({ ok: true, network: 'mainnet', address: M })
    expect(readDeposit(W, 'mainnet')).toEqual({ ok: false, reason: CONTRACT_KIND_CLOSED })
  })

  it('without a network is not from a pay link, and is filled in as any address is', () => {
    expect(readHandOver(new URLSearchParams({ to: M, asset: 'XLM', amount: '5' }))).toBeNull()
  })
})
