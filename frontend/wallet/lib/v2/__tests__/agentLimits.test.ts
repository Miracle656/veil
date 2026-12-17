/**
 * @jest-environment node
 */

import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { MAX_ALLOWANCE_RECIPIENTS } from '@veil/v2'

import { MAX_LIMIT_XLM, SHOP_NAMES, checkNewRecipient, parseLimit, whyRefused } from '../agentLimits'

/**
 * What prepareCall throws when the wallet's signature check fails inside a
 * policy: the network's reason, then the contract errors from its events.
 */
const refusedWith = (code: number) =>
  `The wallet's signatures were refused: HostError: Error(Auth, InvalidAction) (Error(Contract, #${code}))`

describe('whyRefused', () => {
  it('names the refusal behind each contract error the agent can meet', () => {
    expect(whyRefused(refusedWith(4203))).toBe('not-listed')
    expect(whyRefused(refusedWith(3221))).toBe('over-limit')
    expect(whyRefused(refusedWith(3002))).toBe('wrong-key')
    expect(whyRefused(refusedWith(3000))).toBe('no-key')
  })

  it('finds the error among others, and when it is the whole reason', () => {
    expect(whyRefused('The wallet\'s signatures were refused: HostError: Error(Auth, InvalidAction) (Error(Contract, #9), Error(Contract, #4203))')).toBe('not-listed')
    expect(whyRefused('The network refused this call: HostError: Error(Contract, #3221)')).toBe('over-limit')
  })

  // Breaks: a network that cannot be reached would be shown as the wallet saying no.
  it('is null for anything that is not the wallet refusing', () => {
    expect(whyRefused('The network could not be reached. Try again.')).toBeNull()
    expect(whyRefused("Veil's fee payer did not submit this call (HTTP 502).")).toBeNull()
    expect(whyRefused(refusedWith(1))).toBeNull()
    expect(whyRefused('Error(Contract, #42030)')).toBeNull()
  })
})

describe('parseLimit', () => {
  it('takes an amount of XLM above zero, up to the most the test wallet allows', () => {
    expect(parseLimit(' 5 ')).toEqual({ ok: true, value: 5 })
    expect(parseLimit('0.5')).toEqual({ ok: true, value: 0.5 })
    expect(parseLimit(String(MAX_LIMIT_XLM))).toEqual({ ok: true, value: MAX_LIMIT_XLM })
  })

  it('refuses nothing, zero, too much, too many decimals and words', () => {
    for (const text of ['', '0', '0.0', String(MAX_LIMIT_XLM + 1), '1.12345678', 'five', '-1', '1e3']) {
      expect(parseLimit(text).ok).toBe(false)
    }
  })
})

describe('checkNewRecipient', () => {
  const g = Keypair.random().publicKey()
  const c = StrKey.encodeContract(Buffer.alloc(32, 9))

  it('takes an account or a contract address, trimmed', () => {
    expect(checkNewRecipient(` ${g} `, [])).toEqual({ ok: true, value: g })
    expect(checkNewRecipient(c, [g])).toEqual({ ok: true, value: c })
  })

  // Breaks: the policy compares base addresses, so a muxed one would never match a payment.
  it('refuses a muxed address and says to use its base', () => {
    const muxed = StrKey.encodeMed25519PublicKey(Buffer.concat([StrKey.decodeEd25519PublicKey(g), Buffer.alloc(8, 1)]))
    const checked = checkNewRecipient(muxed, [])
    expect(checked.ok).toBe(false)
    if (!checked.ok) expect(checked.reason).toMatch(/base address/)
  })

  it('refuses what is not an address, one already listed, and a full list', () => {
    expect(checkNewRecipient('', []).ok).toBe(false)
    expect(checkNewRecipient('GABC', []).ok).toBe(false)
    expect(checkNewRecipient(g, [g])).toEqual({ ok: false, reason: 'That address is already on the list.' })
    const full = Array.from({ length: MAX_ALLOWANCE_RECIPIENTS }, () => Keypair.random().publicKey())
    expect(checkNewRecipient(g, full).ok).toBe(false)
  })
})

it('makes a few shops with names of their own', () => {
  expect(new Set(SHOP_NAMES).size).toBe(SHOP_NAMES.length)
  expect(SHOP_NAMES.length).toBeGreaterThanOrEqual(2)
})
