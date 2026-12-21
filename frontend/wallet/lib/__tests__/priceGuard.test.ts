/**
 * @jest-environment node
 */
import { Address, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk'

import { formatGuardPrice, guardAssetKey, parseGuardPrice } from '../priceGuard'

const EURC = 'CCUUDM434BMZMYWYDITHFXHDMIVTGGD6T2I5UKNX5BSLXLW7HVR4MCGZ'

/** What the guard returns for Some(PriceData { price, timestamp }). */
const priceData = (price: bigint, timestamp: bigint) =>
  xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('price'), val: nativeToScVal(price, { type: 'i128' }) }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('timestamp'), val: nativeToScVal(timestamp, { type: 'u64' }) }),
  ])

describe('the price guard, read from the wallet', () => {
  it('asks for a Stellar asset by its contract, as SEP-40 spells it', () => {
    const key = guardAssetKey({ stellar: EURC })
    expect(scValToNative(key)).toEqual(['Stellar', EURC])
    expect(Address.fromScVal(key.vec()![1]).toString()).toBe(EURC)
  })

  it('asks for an asset that is not on Stellar by its symbol', () => {
    const key = guardAssetKey({ symbol: 'BTC' })
    expect(key.vec()!.map((part) => part.switch().name)).toEqual(['scvSymbol', 'scvSymbol'])
    expect(scValToNative(key)).toEqual(['Other', 'BTC'])
  })

  it('reads an agreed price', () => {
    expect(parseGuardPrice(priceData(107_004_096_129_339n, 1_797_429_900n))).toEqual({
      price: 107_004_096_129_339n,
      timestamp: 1_797_429_900,
    })
  })

  it('reads no price when the guard has none', () => {
    expect(parseGuardPrice(xdr.ScVal.scvVoid())).toBeNull()
  })

  it('reads no price from anything that is not a positive price', () => {
    expect(parseGuardPrice(priceData(0n, 1n))).toBeNull()
    expect(parseGuardPrice(priceData(-5n, 1n))).toBeNull()
    expect(parseGuardPrice(xdr.ScVal.scvU32(7))).toBeNull()
    expect(parseGuardPrice(xdr.ScVal.scvMap([]))).toBeNull()
  })

  it('writes a price for people', () => {
    expect(formatGuardPrice(107_004_096_129_339n)).toBe('1.0700')
    expect(formatGuardPrice(99_987_391_000_000n)).toBe('0.9999')
    expect(formatGuardPrice(11_481_253_000_000n, 6)).toBe('0.114813')
    expect(formatGuardPrice(150_000_000_000_000n, 0)).toBe('2')
  })
})
