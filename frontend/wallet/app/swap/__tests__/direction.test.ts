import { linkedWish, onceHeld, parseSwapPrefill, resolveFlip, type StellarAsset, type Wish } from '../direction'

const USDC_ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'
const USDT0_ISSUER = 'GATISXX6BZ6NC7IKQBY37CJD4SOZL3CYZJWXEDG6JVIY4WBS6KXJHN6Q'
const USDT0_IMPOSTOR = 'GADUBOKGYG4E2BZUVXAZBBILGPIYIPOXAXWIIG6DJ4JDXWOQR67HUSDT'
const XLM = { code: 'XLM', balance: '100.0' }
const USDC = { code: 'USDC', issuer: USDC_ISSUER, balance: '25.0' }
/** What the receive picker offers — the page passes swapDestinations(network). */
const DESTINATIONS = [
  { code: 'XLM', issuer: null },
  { code: 'USDC', issuer: USDC_ISSUER },
  { code: 'USDT0', issuer: USDT0_ISSUER },
]
const dest = (code: string, issuer?: string) => (issuer ? { code, issuer, balance: '0' } : { code, balance: '0' })

describe('resolveFlip', () => {
  it('flips XLM → USDC into USDC → XLM when both are held', () => {
    const flip = resolveFlip(XLM, dest('USDC', USDC_ISSUER), [XLM, USDC], DESTINATIONS)
    expect(flip?.nextSource).toBe(USDC)
    expect(flip?.nextDest.code).toBe('XLM')
  })

  it('carries the registered issuer onto the receive side', () => {
    const flip = resolveFlip(USDC, dest('XLM'), [XLM, USDC], DESTINATIONS)
    expect(flip?.nextSource).toBe(XLM)
    expect(flip?.nextDest).toEqual({ code: 'USDC', issuer: USDC_ISSUER, balance: '0' })
  })

  // Regression: the flip used to null out the pay asset whenever the account
  // held no balance in the asset it was about to receive — the ordinary case of
  // buying USDC for the first time — which left the form unable to quote at all.
  it('refuses to flip when the receive asset is not held', () => {
    expect(resolveFlip(XLM, dest('USDC', USDC_ISSUER), [XLM], DESTINATIONS)).toBeNull()
  })

  // Regression: the receive picker lists registered assets only, so moving any
  // other held asset onto it left the <select> displaying a value it had no
  // option for, while state said otherwise.
  it('refuses to flip an asset the receive picker does not offer', () => {
    const yXLM = { code: 'yXLM', issuer: USDC_ISSUER, balance: '5.0' }
    expect(resolveFlip(yXLM, dest('XLM'), [yXLM, XLM], DESTINATIONS)).toBeNull()
  })

  // #793: matching by code would flip a held impostor USDT0 onto the receive
  // side as the real one, or pay out of it when the real one was asked for.
  it('never matches a held impostor by code alone', () => {
    const fake = { code: 'USDT0', issuer: USDT0_IMPOSTOR, balance: '1000.0' }
    expect(resolveFlip(fake, dest('XLM'), [fake, XLM], DESTINATIONS)).toBeNull()
    expect(resolveFlip(XLM, dest('USDT0', USDT0_ISSUER), [XLM, fake], DESTINATIONS)).toBeNull()
  })

  it('refuses to flip before balances have loaded', () => {
    expect(resolveFlip(null, dest('USDC', USDC_ISSUER), [], DESTINATIONS)).toBeNull()
  })
})

describe('parseSwapPrefill', () => {
  it('reads a hand-off from the agent', () => {
    expect(parseSwapPrefill('?from=xlm&to=USDC&amount=10')).toEqual({ from: 'XLM', to: 'USDC', amount: '10' })
  })

  it('drops anything malformed instead of guessing', () => {
    expect(parseSwapPrefill('?from=<script>&to=USDC&amount=1e9')).toEqual({ from: undefined, to: 'USDC', amount: undefined })
    expect(parseSwapPrefill('?amount=-5').amount).toBeUndefined()
    expect(parseSwapPrefill('?amount=0').amount).toBeUndefined()
    expect(parseSwapPrefill('?amount=1.12345678').amount).toBeUndefined() // beyond Stellar's 7 decimals
  })

  it('opens an empty form when there is no hand-off', () => {
    expect(parseSwapPrefill('')).toEqual({ from: undefined, to: undefined, amount: undefined })
  })
})

/** "USDC for XLM, 10": what is paid, what is bought and how much, with why it is not what was asked for. */
const said = ({ from, to, typed, why }: Wish) => [`${from?.code ?? '?'} for ${to.code}`, typed, why]

describe('what a link asks for', () => {
  const issuers: Record<string, string> = { USDC: USDC_ISSUER, USDT0: USDT0_ISSUER, EURC: 'GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4ITNPP2', AQUA: 'GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA' }
  const asks = (search: string) => said(linkedWish(search, DESTINATIONS, (code) => issuers[code] ?? null))

  it.each([
    ['', ['? for USDC', '', undefined]],
    ['?from=XLM&to=USDC&amount=10', ['XLM for USDC', '10', undefined]],
    // The button on a coin's own page names only that one.
    ['?from=USDC', ['USDC for XLM', '', undefined]],
    ['?to=XLM&amount=10', ['? for XLM', '10', undefined]],
    ['?from=XLM&to=XLM&amount=3', ['XLM for USDC', '3', undefined]],
    ['?from=USDC&to=USDC', ['USDC for XLM', '', undefined]],
  ])('is never one coin twice: "%s"', (search, wish) => {
    expect(asks(search)).toEqual(wish)
  })

  it.each([
    ['?from=XLM&to=EURC&amount=10', ['XLM for USDC', '', 'EURC cannot be bought here.']],
    ['?from=NOPE&to=USDC&amount=10', ['? for USDC', '', 'Veil does not know NOPE.']],
  ])('does not put its amount to another coin, and says why: %s', (search, wish) => {
    expect(asks(search)).toEqual(wish)
  })

  it('has nothing to explain when it brought no amount', () => {
    expect(asks('?from=XLM&to=EURC')).toEqual(['XLM for USDC', '', undefined])
  })
})

describe('what stands in the form once it is known what is held', () => {
  const EURC: StellarAsset = { code: 'EURC', issuer: 'GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4ITNPP2', balance: '18.4' }
  const picks = (from: StellarAsset | null, to: StellarAsset, typed = '', held = [EURC, USDC, XLM]) => onceHeld({ from, to, typed }, held, DESTINATIONS)

  it('keeps the coin that was picked, with what there is of it now', () => {
    const now = picks({ ...USDC, balance: '64.25' }, dest('XLM'), '7')
    expect(said(now)).toEqual(['USDC for XLM', '7', undefined])
    expect(now.from).toBe(USDC)
  })

  it('pays with XLM when nothing was picked', () => {
    expect(said(picks(null, dest('USDC', USDC_ISSUER), '7'))).toEqual(['XLM for USDC', '7', undefined])
  })

  it('pays with another coin when XLM is what is wanted', () => {
    expect(said(picks(null, dest('XLM'), '7'))).toEqual(['EURC for XLM', '7', undefined])
    // One of which there is nothing is no other coin.
    expect(said(picks(null, dest('XLM'), '', [{ ...EURC, balance: '0.0000000' }, USDC, XLM]))).toEqual(['USDC for XLM', '', undefined])
  })

  it('buys another coin when there is only XLM to pay with, and says so when an amount was meant for the other way', () => {
    expect(said(picks(null, dest('XLM'), '', [XLM]))).toEqual(['XLM for USDC', '', undefined])
    expect(said(picks(null, dest('XLM'), '7', [XLM]))).toEqual(['XLM for USDC', '', 'You have no other coin to swap for XLM.'])
  })

  it('says so when the coin that was asked for is not held, and drops the amount that was meant for it', () => {
    expect(said(picks(USDC, dest('XLM'), '10', [XLM]))).toEqual(['XLM for USDC', '', 'You have no USDC to swap.'])
    expect(said(picks(USDC, dest('XLM'), '10', [EURC, XLM]))).toEqual(['EURC for XLM', '', 'You have no USDC to swap.'])
    // Somebody without USDC presses Swap on its page to buy it.
    expect(said(picks(USDC, dest('XLM'), '', [XLM]))).toEqual(['XLM for USDC', '', undefined])
  })
})
