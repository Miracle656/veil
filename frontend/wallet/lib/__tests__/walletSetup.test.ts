/**
 * @jest-environment node
 *
 * Which wallet is at a mainnet address (lib/walletSetup.ts).
 */
import { readFileSync } from 'fs'
import { join } from 'path'

import { Keypair, StrKey, xdr } from '@stellar/stellar-sdk'

import { V1_WALLET_WASM_HASH, VEIL_ANDROID_ORIGIN, VEIL_RP_ID, VEIL_WEB_ORIGIN, readWalletSetup } from '../walletSetup'
import {
  ANDROID_APP,
  SITE,
  WALLET_WASM,
  WEBSITE,
  androidSettings,
  bytes,
  contractAt,
  instanceKey,
  ledgerWith,
  newPasskey,
  signersOf,
  websiteSettings,
  type Kept,
} from './fixtures/mainnetWallet'

const WALLET = StrKey.encodeContract(Buffer.alloc(32, 7))
const OTHER = StrKey.encodeContract(Buffer.alloc(32, 8))

const reader = (getLedgerEntries: unknown) => ({ getLedgerEntries }) as Parameters<typeof readWalletSetup>[1]
const read = (kept: Kept | null, passkey?: string | null, wasm?: string) =>
  readWalletSetup(WALLET, reader(ledgerWith(contractAt(WALLET, kept, wasm))), passkey)

describe('readWalletSetup', () => {
  it('knows the settings and the code the mainnet wallets have', () => {
    expect([VEIL_RP_ID, VEIL_WEB_ORIGIN, VEIL_ANDROID_ORIGIN]).toEqual([SITE, WEBSITE, ANDROID_APP])
    expect(V1_WALLET_WASM_HASH).toBe(WALLET_WASM)
  })

  it("knows the Android app by the certificate in the site's asset links", () => {
    const links = JSON.parse(readFileSync(join(__dirname, '../../public/.well-known/assetlinks.json'), 'utf8')) as {
      target: { sha256_cert_fingerprints?: string[] }
    }[]
    const origins = links
      .flatMap((link) => link.target.sha256_cert_fingerprints ?? [])
      .map((print) => `android:apk-key-hash:${Buffer.from(print.replace(/:/g, ''), 'hex').toString('base64url')}`)
    expect(origins).toContain(VEIL_ANDROID_ORIGIN)
  })

  it('says a wallet is not set up when nothing is at its address', async () => {
    await expect(readWalletSetup(WALLET, reader(ledgerWith()), newPasskey())).resolves.toBe('not-set-up')
    // Another wallet being there says nothing about this one.
    const another = reader(ledgerWith(contractAt(OTHER, websiteSettings())))
    await expect(readWalletSetup(WALLET, another)).resolves.toBe('not-set-up')
  })

  it('says which of the two Veil made it for', async () => {
    const mine = newPasskey()
    for (const passkey of [mine, mine.toUpperCase(), `0x${mine}`, null, undefined]) {
      await expect(read(websiteSettings(newPasskey(), mine), passkey)).resolves.toBe('this-website')
      await expect(read(androidSettings(newPasskey(), mine), passkey)).resolves.toBe('android-app')
    }
  })

  // Breaks: the wallet shows an address, or moves money to one, that it cannot sign for.
  const without = (name: string): Kept => {
    const kept = websiteSettings()
    delete kept[name]
    return kept
  }
  it.each<[string, () => Kept | null]>([
    ['another site', () => ({ ...websiteSettings(), RpId: bytes('elsewhere.example') })],
    ['the whole web address as its site', () => ({ ...websiteSettings(), RpId: bytes(WEBSITE) })],
    ['another origin', () => ({ ...websiteSettings(), Origin: bytes('https://elsewhere.example') })],
    ['an origin that only starts as Veil’s does', () => ({ ...websiteSettings(), Origin: bytes(`${WEBSITE}.elsewhere.example`) })],
    ['an origin that ends in a slash', () => ({ ...websiteSettings(), Origin: bytes(`${WEBSITE}/`) })],
    ['another Android app', () => ({ ...websiteSettings(), Origin: bytes('android:apk-key-hash:' + 'A'.repeat(43)) })],
    ['no site', () => without('RpId')],
    ['no origin', () => without('Origin')],
    ['no signers', () => without('Signers')],
    ['an empty list of signers', () => ({ ...websiteSettings(), Signers: signersOf() })],
    ['a site that is not bytes', () => ({ ...websiteSettings(), RpId: xdr.ScVal.scvString(SITE) })],
    ['nothing at all', () => null],
  ])('says the settings are others when the wallet has %s', async (_case, kept) => {
    await expect(read(kept())).resolves.toBe('other-settings')
  })

  // Breaks: a wallet with the right settings is said to have wrong ones, on a browser whose passkey was removed.
  it("says so when the settings are right and this browser's passkey is not a signer", async () => {
    await expect(read(websiteSettings(), newPasskey())).resolves.toBe('another-passkey')
    await expect(read(websiteSettings(newPasskey(), newPasskey()), newPasskey())).resolves.toBe('another-passkey')
    // An Android wallet signs only there, whichever passkey is here.
    await expect(read(androidSettings(), newPasskey())).resolves.toBe('android-app')
  })

  it("says the settings are others, whether or not this browser's passkey is a signer", async () => {
    const mine = newPasskey()
    for (const signer of [mine, newPasskey()]) {
      await expect(read({ ...websiteSettings(signer), RpId: bytes('elsewhere.example') }, mine)).resolves.toBe('other-settings')
      await expect(read({ ...websiteSettings(signer), Origin: bytes('https://elsewhere.example') }, mine)).resolves.toBe('other-settings')
    }
  })

  it('says the settings are others when the contract runs other code', async () => {
    const mine = newPasskey()
    await expect(read(websiteSettings(mine), mine, '11'.repeat(32))).resolves.toBe('other-settings')
  })

  // Breaks: a bad connection is told as "not set up yet", or worse, as "set up".
  it('says it does not know when Stellar cannot be read, or answers about something else', async () => {
    const theirs = contractAt(OTHER, websiteSettings())
    const answers: [string, unknown][] = [
      ['a failed request', async () => { throw new Error('fetch failed') }],
      ['a 404 from the way there', async () => { throw new Error('Request failed with status code 404') }],
      ['no list', async () => ({ latestLedger: 1 })],
      ['another key', async () => ({ latestLedger: 1, entries: [theirs] })],
      ['another wallet under this key', async () => ({ latestLedger: 1, entries: [{ ...theirs, key: instanceKey(WALLET) }] })],
    ]
    for (const [, answer] of answers) {
      await expect(readWalletSetup(WALLET, reader(answer))).resolves.toBe('unknown')
    }
  })

  it('does not ask about anything but a contract address', async () => {
    const asked = jest.fn(ledgerWith())
    for (const address of ['', 'C123', Keypair.random().publicKey()]) {
      await expect(readWalletSetup(address, reader(asked))).resolves.toBe('unknown')
    }
    expect(asked).not.toHaveBeenCalled()
  })
})
