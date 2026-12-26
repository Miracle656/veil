/**
 * @jest-environment node
 */

/**
 * The code in a money link (lib/linkCode.ts). The website has the same file and
 * the same test, so both make and read the same links. The vectors were made with
 * Node's own crypto, without any code of Veil's.
 */
import { sha256 } from '@noble/hashes/sha2.js'
import { Keypair, Networks } from '@stellar/stellar-sdk'

import { PASSPHRASE, linkText, makeCode, readCode, readLink, seedOf, type LinkNetwork } from '../lib/linkCode'

/** The network, the 16 bytes, the code, and the account that the money is on. */
const VECTORS: [LinkNetwork, string, string, string][] = [
  ['mainnet', '000102030405060708090a0b0c0d0e0f', '111YruNJgvoA2CUCpKWeF9C8u', 'GDWCC7Q54IDM6VLR45CI4HDAAJIUNVV6ZRVHJZ37QT2LTFDN67IM5B3G'],
  ['testnet', '000102030405060708090a0b0c0d0e0f', '111YruNJgvoA2CUCpKWeF9Ejz', 'GAZT2UMGIA2NZ25F5AUXANXOSSIR2ZNFBJKV3WAE5BLMUHHTLCTF45GB'],
  ['mainnet', '00000000000000000000000000000000', '1111111111111111111111Jv3', 'GAJDTTAODS6IBM73XWY34T4LCJ6TP24U6KBRZZ3DTJE4OWJAU4VLD6GG'],
  ['testnet', 'ffffffffffffffffffffffffffffffff', 'BcrMA6SqZZvEpAezV9QmfHaME', 'GATSD6NF7VWZU5TCZX2RBUD33VYICDW4MPQQUAGF3BGTOQ5CCLX2GQED'],
  // Of the spending key 07 × 32 and the number 27707000000000001 (lib/__tests__/moneyLink.test.ts).
  ['mainnet', '7688317e72cffc2e7b00d100b8c23efd', '5v9cmkFT11VW1CFFTQmSmBDoR', 'GBBC7TML6X7BVPAFSAXAVNAYKSKAS5PAFJ5NPR6F7N4JCU6C5FKQEX2P'],
  ['testnet', 'd1bfd560d98485eb65509fab4e92320b', '9hb49quAnHYENiZW69YDuPR65', 'GDDAUTH33CVZJGWHRDHVQ76GBL5Y5HLFDP4PETDONFRCHRLTF65SABG2'],
]
const bytes = (hex: string) => new Uint8Array(Buffer.from(hex, 'hex'))
const [, SECRET, CODE] = VECTORS[4]
const SITE = 'https://app.useveilapp.xyz'
const read = (text: string) => readLink(text, sha256)
const noteOf = (text: string) => { const link = read(text); return link?.ok ? link.note : link }

describe('the code', () => {
  // Breaks: the app makes a link that the website does not open, or one that leads to another account.
  it.each(VECTORS)('%s %s is %s', (network, secret, code, account) => {
    expect(makeCode(bytes(secret), network, sha256)).toBe(code)
    expect(readCode(code, network, sha256)).toEqual({ ok: true, secret: bytes(secret) })
    expect(Keypair.fromRawEd25519Seed(Buffer.from(seedOf(bytes(secret), network, sha256))).publicKey()).toBe(account)
  })

  it('knows the two networks as Stellar does', () => {
    expect(PASSPHRASE).toEqual({ mainnet: Networks.PUBLIC, testnet: Networks.TESTNET })
  })

  it('is 25 letters and digits, so that a double tap takes all of it', () => {
    for (let i = 0; i < 200; i++) {
      const secret = new Uint8Array(Buffer.from(Keypair.random().rawSecretKey().subarray(0, 16)))
      const code = makeCode(secret, 'mainnet', sha256)
      expect(code).toMatch(/^[1-9A-HJ-NP-Za-km-z]{25}$/)
      expect(readCode(code, 'mainnet', sha256)).toEqual({ ok: true, secret })
    }
  })

  it('takes 16 bytes and nothing else', () => {
    for (const length of [0, 15, 17, 32]) expect(() => makeCode(new Uint8Array(length), 'mainnet', sha256)).toThrow('16 bytes')
  })

  // Breaks: somebody looks for their money on an account that never was, because the end of the link was lost.
  it('says that it was cut, at every length', () => {
    expect(readCode('', 'mainnet', sha256)).toEqual({ ok: false, why: 'missing' })
    for (let length = 1; length < 25; length++) expect(readCode(CODE.slice(0, length), 'mainnet', sha256)).toEqual({ ok: false, why: 'cut' })
  })

  it('says that it was changed, wherever that was', () => {
    for (let at = 0; at < 25; at++) {
      const other = CODE[at] === '2' ? '3' : '2'
      expect(readCode(CODE.slice(0, at) + other + CODE.slice(at + 1), 'mainnet', sha256)).toEqual({ ok: false, why: 'changed' })
    }
    // Two letters the other way round, small letters for all, a letter that no code has, one too many, more than 18 bytes.
    for (const wrong of ['v5' + CODE.slice(2), CODE.toLowerCase(), '0' + CODE.slice(1), 'l' + CODE.slice(1), CODE + 'a', 'z'.repeat(25)]) {
      expect(readCode(wrong, 'mainnet', sha256)).toEqual({ ok: false, why: 'changed' })
    }
  })

  // Breaks: test money is shown as real money when /mt is changed to /m.
  it('belongs to one network', () => {
    for (const [network, , code] of VECTORS) {
      expect(readCode(code, network === 'mainnet' ? 'testnet' : 'mainnet', sha256)).toEqual({ ok: false, why: 'other-network' })
    }
  })
})

describe('the link', () => {
  it('is short, and says after the # what only the person who opens it may know', () => {
    expect(linkText(CODE, 'mainnet')).toBe(`${SITE}/m#${CODE}`)
    expect(linkText(CODE, 'mainnet')).toHaveLength(54)
    expect(linkText(CODE, 'testnet', 'For the taxi')).toBe(`${SITE}/mt#${CODE}.For_the_taxi`)
  })

  it('is read on either network', () => {
    expect(read(`${SITE}/m#${CODE}`)).toEqual({ ok: true, network: 'mainnet', secret: bytes(SECRET), note: '' })
    expect(read(`${SITE}/mt#${VECTORS[5][2]}.Tea`)).toEqual({ ok: true, network: 'testnet', secret: bytes(VECTORS[5][1]), note: 'Tea' })
    expect(read(`${SITE}/m#${VECTORS[5][2]}`)).toEqual({ ok: false, network: 'mainnet', why: 'other-network' })
  })

  it('is read with what an app puts into an address or behind it', () => {
    for (const text of [`/m#${CODE}`, `/m/#${CODE}`, `/m?fbclid=abc#${CODE}`, `http://localhost:3000/m#${CODE}`, ...['.', ',', ')', '!', '">', '/', '…'].map((end) => `${SITE}/m#${CODE}${end}`)]) {
      expect(read(text)).toEqual({ ok: true, network: 'mainnet', secret: bytes(SECRET), note: '' })
    }
  })

  it('is missing its code when nothing stands after the #', () => {
    for (const text of ['/m', '/m#', '/m/', '/m?a=1', '/m#.For_the_taxi']) expect(read(text)).toEqual({ ok: false, network: 'mainnet', why: 'missing' })
  })

  it('is no other page', () => {
    for (const text of ['/', '/mtx#a', '/manifest.json', '/me', '/M', '/send/m', `/claim#${CODE}`, `/x#/m#${CODE}`, '/m/a#b', 'm']) expect(read(text)).toBeNull()
  })
})

describe('the note', () => {
  it.each([
    'For the taxi', 'Lunch. And tea!', 'a_b-c', 'Ọjọ́ ìbí ayọ̀', 'Zoë & Adé: 50% (half)', "it's #1", '🎉🎂', '~*x*~', 'a.b', 'x'.repeat(80), 'مبروك',
  ])('%s comes back as it was written', (note) => {
    const link = linkText(CODE, 'mainnet', note)
    expect(noteOf(link)).toBe(note)
    // Nothing that a chat ends a link at, or makes bold or slanted with.
    expect(link.split('#')[1]).toMatch(/^[A-Za-z0-9]{25}\.[A-Za-z0-9_%-]+$/)
  })

  it('is on one line, and is left out when it says nothing', () => {
    expect(linkText(CODE, 'mainnet', '  For\n the   taxi ')).toBe(`${SITE}/m#${CODE}.For_the_taxi`)
    expect(linkText(CODE, 'mainnet', ' \n ')).toBe(`${SITE}/m#${CODE}`)
    expect(noteOf(linkText(CODE, 'mainnet', 'half \uD83C'))).toBe('half')
  })

  // Breaks: money cannot be taken because the note beside it was cut in the middle of a letter.
  it('never costs the money, wherever it was cut', () => {
    const whole = linkText(CODE, 'mainnet', 'Happy birthday 🎉 Adé!')
    for (let length = `${SITE}/m#${CODE}`.length; length <= whole.length; length++) {
      const link = read(whole.slice(0, length))
      expect(link).toMatchObject({ ok: true, secret: bytes(SECRET) })
      expect('Happy birthday 🎉 Adé!'.startsWith((link as { note: string }).note)).toBe(true)
    }
    for (const broken of ['%', '%E0%A4%A', '%FF%FF%FF%FF%FF%FF', 'a%zzb', '&m=1', 'a b'.repeat(400)]) expect(read(`/m#${CODE}.${broken}`)).toMatchObject({ ok: true })
  })

  it('is read when an app has put the letters back, and without what it wrote behind the link', () => {
    expect(noteOf(`/m#${CODE}.Zoë_and_Adé`)).toBe('Zoë and Adé')
    expect(noteOf(`/m#${CODE}.For_the_taxi).`)).toBe('For the taxi')
  })
})
