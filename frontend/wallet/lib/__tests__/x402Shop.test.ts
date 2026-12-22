/**
 * @jest-environment node
 */
import { Asset, Keypair, Networks } from '@stellar/stellar-sdk'

import { chooseOffer, encodeX402Header, parsePaymentRequired, type X402Policy } from '../x402'
import { SHOP_PRICE_UNITS, shopItem, shopName, shopPaymentRequired, shopRequirement } from '../x402Shop'

const shop = Keypair.random().publicKey()
const XLM = Asset.native().contractId(Networks.TESTNET)

it('asks 1 XLM to the shop on testnet, for a permission valid a minute, with Veil paying the fee', () => {
  expect(shopRequirement(shop)).toEqual({
    scheme: 'exact',
    network: 'stellar:testnet',
    amount: '10000000',
    asset: XLM,
    payTo: shop,
    maxTimeoutSeconds: 60,
    extra: { areFeesSponsored: true },
  })
})

it("is a price the agent pays with a limit of 1 XLM, and refuses with less", () => {
  const header = encodeX402Header(shopPaymentRequired('http://localhost:3100/api/x402/shop', 'Cafe', shopRequirement(shop)))
  const policy: X402Policy = { network: 'stellar:testnet', asset: XLM, assetName: 'XLM', maxAmountUnits: BigInt(SHOP_PRICE_UNITS) }
  expect(chooseOffer(parsePaymentRequired(header), policy).payTo).toBe(shop)
  expect(() => chooseOffer(parsePaymentRequired(header), { ...policy, maxAmountUnits: BigInt(SHOP_PRICE_UNITS) - 1n })).toThrow(
    /more than your limit/,
  )
})

it('takes a short name, and gives each shop something to sell', () => {
  expect(shopName(' Cafe ')).toBe('Cafe')
  expect(shopName("Ada's Books")).toBe("Ada's Books")
  for (const bad of [null, '', '   ', 'x'.repeat(25), '<b>Cafe</b>', 'Cafe/1', 'Cafe;']) expect(shopName(bad)).toBeNull()
  expect(shopItem('Cafe')).toMatch(/soup/)
  expect(shopItem('Corner')).toBe('A receipt from Corner.')
})
