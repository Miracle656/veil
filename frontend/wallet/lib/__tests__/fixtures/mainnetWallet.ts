/**
 * Mainnet as Stellar RPC answers about it, with v1 wallets to put on it. The
 * settings are the ones the wallets on mainnet hold, read there on 22 December
 * 2026: 7 set up on the website and 13 in the Android app.
 */
import { createECDH } from 'crypto'
import { readFileSync } from 'fs'
import { join } from 'path'

import { Address, xdr } from '@stellar/stellar-sdk'

export const SITE = 'app.useveilapp.xyz'
export const WEBSITE = 'https://app.useveilapp.xyz'
export const ANDROID_APP = 'android:apk-key-hash:D9qli1VVzfL7b5X0pddQcUG1tB6298g7VBbxvJkJV0Q'

/** The wallet's wasm as contracts/deployments.json records it, checked against the ledger in CI. */
export const WALLET_WASM: string = JSON.parse(
  readFileSync(join(__dirname, '../../../../../contracts/deployments.json'), 'utf8'),
).mainnet.factory.wallet_wasm_sha256

/** A new passkey's public key: 65 bytes, in hex. */
export const newPasskey = (): string => createECDH('prime256v1').generateKeys('hex')

export const bytes = (value: string | Buffer) => xdr.ScVal.scvBytes(Buffer.from(value as string))
export const signersOf = (...passkeys: string[]) =>
  xdr.ScVal.scvMap(
    passkeys.map((key, i) => new xdr.ScMapEntry({ key: xdr.ScVal.scvU32(i), val: bytes(Buffer.from(key, 'hex')) })),
  )

export type Kept = Record<string, xdr.ScVal>

/** What a wallet set up on the website keeps. */
export const websiteSettings = (...passkeys: string[]): Kept => ({
  Nonce: xdr.ScVal.scvU64(new xdr.Uint64(4)),
  Origin: bytes(WEBSITE),
  RpId: bytes(SITE),
  Signers: signersOf(...(passkeys.length > 0 ? passkeys : [newPasskey()])),
})
export const androidSettings = (...passkeys: string[]): Kept => ({
  ...websiteSettings(...passkeys),
  Origin: bytes(ANDROID_APP),
})

export const instanceKey = (contract: string) =>
  xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(contract).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent(),
    }),
  )

/** A contract at `address` that runs `wasm` and keeps `kept`. */
export const contractAt = (address: string, kept: Kept | null, wasm: string = WALLET_WASM) => ({
  key: instanceKey(address),
  val: xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: new xdr.ExtensionPoint(0),
      contract: new Address(address).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent(),
      val: xdr.ScVal.scvContractInstance(
        new xdr.ScContractInstance({
          executable: xdr.ContractExecutable.contractExecutableWasm(Buffer.from(wasm, 'hex')),
          storage:
            kept &&
            Object.entries(kept).map(
              ([name, val]) => new xdr.ScMapEntry({ key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(name)]), val }),
            ),
        }),
      ),
    }),
  ),
})

type Entry = ReturnType<typeof contractAt>

/** `getLedgerEntries` over `held`, answering only for the keys asked for, as Stellar RPC does. */
export const ledgerWith =
  (...held: Entry[]) =>
  async (...keys: xdr.LedgerKey[]) => ({
    latestLedger: 66_122_771,
    entries: keys.flatMap((key) => held.filter((entry) => entry.key.toXDR('base64') === key.toXDR('base64'))),
  })
