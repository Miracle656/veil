/** The page of an address that does not exist, and a money link whose # was written as %23 on the way. */
import { linkAt } from '../NotFoundScreen'

jest.mock('@/lib/walletStorage', () => ({ walletSession: { getItem: () => null } }))

it('knows a money link by its page, whatever became of the #', () => {
  expect(linkAt('/m%235v9cmkFT11VW1CFFTQmSmBDoR.For_the_taxi')).toBe('/m#5v9cmkFT11VW1CFFTQmSmBDoR.For_the_taxi')
  expect(linkAt('/mt%239hb49quAnHYENiZW69YDuPR65')).toBe('/mt#9hb49quAnHYENiZW69YDuPR65')
  for (const other of ['/m', '/mt/x', '/masquerade', '/mx%23abc', '/there/m%23abc']) expect(linkAt(other)).toBeNull()
})
