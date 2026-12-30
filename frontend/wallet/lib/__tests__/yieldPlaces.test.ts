/**
 * @jest-environment node
 *
 * Which places the yield screen uses on each network: no id of one network is
 * ever on the other's list, and a place is used only as it is listed.
 */
import { Asset, Networks, StrKey } from '@stellar/stellar-sdk'

import { USDC_MAINNET_ISSUER } from '../assets'
import { BLEND_FIXED_V2, BLEND_FIXED_V21, MAINNET_USDC, MAINNET_XLM_CONTRACT } from '../yield/mainnet'
import { depositRefusal, listedPlace, placesOn } from '../yield/places'
import { BLEND_LENDING_POOLS_TESTNET, BLEND_TEST_USDC, DEFINDEX_USDC_VAULT_TESTNET, SPECTRA_ROUTER_MAINNET } from '../yield/testnet'

const YIELDBLOX_V2 = 'CCCCIQSDILITHMM7PBSLVDT5MISSY7R26MNZXCX4H7J5JQ5FPIYOGYFS'

describe('the places on each network', () => {
  it('on mainnet are Blend Fixed v2.1, to put money into, and Fixed V2, only to take it out of', () => {
    const { asset, places } = placesOn('mainnet')
    expect(places.map(({ kind, id, takeOutOnly }) => [kind, id, takeOutOnly])).toEqual([
      ['pool', 'CBAKAZUEJBAFA2DCGBRS2WKJT3FNIMJBHTFL76AY7XMAVEINQNNIQWAO', false],
      ['pool', 'CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD', true],
    ])
    expect(asset).toEqual(MAINNET_USDC)
  })

  it('on mainnet hold Circle’s USDC, by the contract its code and issuer give', () => {
    expect(MAINNET_USDC.issuer).toBe(USDC_MAINNET_ISSUER)
    expect(MAINNET_USDC.contract).toBe(new Asset('USDC', USDC_MAINNET_ISSUER).contractId(Networks.PUBLIC))
    expect(MAINNET_XLM_CONTRACT).toBe(Asset.native().contractId(Networks.PUBLIC))
  })

  // Breaks: new test money goes into the pool on Blend's older backstop, or what is in it can no longer be reached.
  it('on testnet are Blend’s Testnet v2.1 and the vault, to put money into, and TestnetV2, only to take it out of', () => {
    const { asset, places } = placesOn('testnet')
    expect(asset).toEqual(BLEND_TEST_USDC)
    expect(places.map(({ kind, id, name, takeOutOnly }) => [kind, id, name, takeOutOnly])).toEqual([
      ['pool', 'CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF', 'TestnetV2', true],
      ['pool', 'CB3447A446DY3USGWPIDXTNQHF5EX24XDQA2EN6TAZP62JTPBTNOA52Q', 'Testnet v2.1', false],
      ['vault', DEFINDEX_USDC_VAULT_TESTNET.id, DEFINDEX_USDC_VAULT_TESTNET.name, false],
    ])
    expect(places.slice(0, 2).map(({ id }) => id)).toEqual(BLEND_LENDING_POOLS_TESTNET.map(({ id }) => id))
  })

  it('share no id between the two networks, and every id is a contract', () => {
    const idsOf = (name: 'mainnet' | 'testnet') => {
      const { asset, xlm, places } = placesOn(name)
      return [asset.contract, xlm, ...places.flatMap((place) => [place.id, ...(place.factory ? [place.factory] : [])])]
    }
    const [mainnet, testnet] = [idsOf('mainnet'), idsOf('testnet')]
    expect(mainnet.filter((id) => testnet.includes(id))).toEqual([])
    expect([...mainnet, ...testnet].filter((id) => !StrKey.isValidContract(id))).toEqual([])
  })
})

describe('looking a place up', () => {
  const on = (name: 'mainnet' | 'testnet') =>
    placesOn(name).places.map(({ kind, id }) => ({ kind, id, asset: placesOn(name).asset.contract }))

  it('finds each network’s places on that network, and never on the other', () => {
    for (const place of on('mainnet')) {
      expect(listedPlace(place, 'mainnet')?.id).toBe(place.id)
      expect(listedPlace(place, 'testnet')).toBeNull()
    }
    for (const place of on('testnet')) {
      expect(listedPlace(place, 'testnet')?.id).toBe(place.id)
      expect(listedPlace(place, 'mainnet')).toBeNull()
    }
  })

  it('refuses a listed pool with the other network’s asset, or with the wrong kind', () => {
    const pool = { kind: 'pool' as const, id: BLEND_FIXED_V21.id, asset: MAINNET_USDC.contract }
    expect(listedPlace(pool, 'mainnet')?.name).toBe('Fixed v2.1')
    expect(listedPlace({ ...pool, asset: BLEND_TEST_USDC.contract }, 'mainnet')).toBeNull()
    expect(listedPlace({ ...pool, asset: MAINNET_XLM_CONTRACT }, 'mainnet')).toBeNull()
    expect(listedPlace({ ...pool, kind: 'vault' }, 'mainnet')).toBeNull()
  })

  it('has no YieldBlox, Spectra or DeFindex on mainnet', () => {
    for (const id of [YIELDBLOX_V2, SPECTRA_ROUTER_MAINNET, DEFINDEX_USDC_VAULT_TESTNET.id]) {
      for (const kind of ['pool', 'vault'] as const) {
        expect(listedPlace({ kind, id, asset: MAINNET_USDC.contract }, 'mainnet')).toBeNull()
      }
    }
  })
})

describe('whether a pool’s status takes a deposit', () => {
  it('on mainnet only while the pool is active: not on ice, frozen, being set up, or unread', () => {
    expect([0, 1].map((status) => depositRefusal(status, 'mainnet'))).toEqual([null, null])
    for (const status of [2, 3, 4, 5, 6, 7, null]) expect(depositRefusal(status, 'mainnet')).toEqual(expect.any(String))
  })

  it('on testnet as before: whatever the pool’s own contract would take', () => {
    expect([0, 1, 2, 3, null].map((status) => depositRefusal(status, 'testnet'))).toEqual([null, null, null, null, null])
    for (const status of [4, 5, 6]) expect(depositRefusal(status, 'testnet')).toEqual(expect.any(String))
  })
})

it('names Fixed V2 as Blend’s own list does', () => {
  expect([BLEND_FIXED_V21.name, BLEND_FIXED_V2.name]).toEqual(['Fixed v2.1', 'Fixed V2'])
})
