/** The text of an M address: made, read, and refused when a letter of it is not right. */
import { webcrypto } from 'crypto'
import { TextDecoder, TextEncoder } from 'util'

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { TextEncoder, TextDecoder })

import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { encodeMuxedContract } from '@veil/muxed-contract'

import { decodeSpendingAddress, encodeSpendingAddress, isSpendingAddress, isSpendingId, looksLikeSpendingAddress } from '../spendingAddress'

// SEP-23's own examples, read back with the Stellar CLI (stellar strkey decode).
const ACCOUNT = 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ'
const WITH_0 = 'MA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJUAAAAAAAAAAAACJUQ'
const WITH_2_63 = 'MA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVAAAAAAAAAAAAAJLK'
const HIGHEST = '18446744073709551615'

it('is made as SEP-23 writes it, and read back to the same two things', () => {
  expect(encodeSpendingAddress(ACCOUNT, 0n)).toBe(WITH_0)
  expect(encodeSpendingAddress(ACCOUNT, '9223372036854775808')).toBe(WITH_2_63)
  expect(decodeSpendingAddress(WITH_0)).toEqual({ address: WITH_0, account: ACCOUNT, id: '0' })
  expect(decodeSpendingAddress(WITH_2_63)).toEqual({ address: WITH_2_63, account: ACCOUNT, id: '9223372036854775808' })
})

it('loses no digit of a number that a JavaScript number cannot hold', () => {
  const account = Keypair.random().publicKey()
  for (const id of ['1', '104', '9007199254740993', '12345678901234567891', HIGHEST]) {
    expect(decodeSpendingAddress(encodeSpendingAddress(account, id))).toMatchObject({ account, id })
    expect(decodeSpendingAddress(encodeSpendingAddress(account, BigInt(id)))).toMatchObject({ account, id })
  }
})

it('is not read when one letter of it is another', () => {
  for (let at = 0; at < WITH_2_63.length; at++) {
    const other = WITH_2_63[at] === 'A' ? 'B' : 'A'
    const text = WITH_2_63.slice(0, at) + other + WITH_2_63.slice(at + 1)
    // Breaks: a wrong letter pays another account, or carries another number.
    expect([at, decodeSpendingAddress(text)]).toEqual([at, null])
  }
})

it('is only a whole M address, and never another kind', () => {
  const contract = StrKey.encodeContract(Buffer.alloc(32, 7))
  for (const text of ['', 'M', ACCOUNT, contract, encodeMuxedContract(contract, 104n), WITH_0.slice(0, -1), `${WITH_0}A`, ` ${WITH_0}`, WITH_0.toLowerCase(), WITH_0.slice(0, -1) + 'R']) {
    expect([text, isSpendingAddress(text)]).toEqual([text, false])
  }
  expect(isSpendingAddress(WITH_0)).toBe(true)
  expect(decodeSpendingAddress(undefined as unknown as string)).toBeNull()
})

it('is not made for what is not an account, or not a number of 64 bits', () => {
  for (const id of ['', '-1', '01', '1.5', '1e3', ' 1', '18446744073709551616', 'abc']) {
    expect([id, isSpendingId(id)]).toEqual([id, false])
    expect(() => encodeSpendingAddress(ACCOUNT, id)).toThrow()
  }
  expect(() => encodeSpendingAddress(StrKey.encodeContract(Buffer.alloc(32, 7)), 1n)).toThrow()
  expect(() => encodeSpendingAddress(WITH_0, 1n)).toThrow()
})

it('tells a wrong one from one that is still being typed', () => {
  expect(looksLikeSpendingAddress(WITH_0.slice(0, 40))).toBe(false)
  expect(looksLikeSpendingAddress(WITH_0.slice(0, -1) + 'R')).toBe(true)
  expect(looksLikeSpendingAddress(`${WITH_0}AA`)).toBe(true)
  expect(looksLikeSpendingAddress(ACCOUNT + 'A'.repeat(13))).toBe(false)
})
