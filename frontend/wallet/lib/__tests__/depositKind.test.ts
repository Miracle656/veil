/** Which kind of deposit address is made. Each line here is money that could land where its owner cannot use it. */
let mockContracts = false
jest.mock('../depositsOpen', () => ({
  get CONTRACT_ADDRESSES_ON_MAINNET() {
    return mockContracts
  },
}))

import { kindOfNew, onlyMovedElsewhere } from '../depositKind'

const ALL = ['this-website', 'not-set-up', 'android-app', 'another-passkey', 'other-settings', 'unknown', 'reading'] as const
afterEach(() => { mockContracts = false })

it.each(ALL)('on mainnet it is on the spending account, whatever is known of the wallet: %s', (setup) => {
  expect(kindOfNew('mainnet', setup)).toBe('account')
})

it.each([
  ['this-website', 'contract'],
  // This website sets it up itself when that is needed.
  ['not-set-up', 'contract'],
  ['android-app', 'account'],
  ['another-passkey', 'account'],
  ['other-settings', 'account'],
  // Nothing is made on a guess.
  ['unknown', null],
  ['reading', null],
] as const)('on testnet, for a wallet that is %s, it is %s', (setup, kind) => {
  expect(kindOfNew('testnet', setup)).toBe(kind)
})

it('is on no contract on mainnet that is not there, also once that kind is open', () => {
  mockContracts = true
  expect(ALL.map((setup) => kindOfNew('mainnet', setup))).toEqual(['contract', 'account', 'account', 'account', 'account', null, null])
})

it('says where the money in a contract can be moved, only when that is not here', () => {
  expect(onlyMovedElsewhere('android-app')).toBe('What comes in here can only be moved with the Veil app on your phone.')
  expect(onlyMovedElsewhere('another-passkey')).toMatch(/passkey/)
  expect(onlyMovedElsewhere('other-settings')).toMatch(/cannot be moved/)
  for (const setup of ['this-website', 'not-set-up', 'unknown', 'reading'] as const) expect(onlyMovedElsewhere(setup)).toBeNull()
})
