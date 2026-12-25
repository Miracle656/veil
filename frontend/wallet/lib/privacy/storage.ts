/**
 * The encrypted database the SPP SDK keeps in the browser (OPFS).
 *
 * The SDK requires a 32-byte key it can be given again on every later open.
 * Upstream's own app makes a random one and stores it wrapped by a wallet
 * signature, because it never holds the wallet's key. Veil does hold it, so the
 * database key is derived from the spending key instead: the same wallet opens
 * the same database after a reload, and nothing about the key is stored.
 *
 * It comes from the secret itself, never from a signature: a signature over a
 * fixed message could be asked for by any site the user connects to.
 *
 * The database is a cache of the chain. Losing it costs a new sync, not funds:
 * the notes are found again with the privacy keys, which derive from the same
 * spending key.
 */

import { hkdf } from '@noble/hashes/hkdf'
import { sha256 } from '@noble/hashes/sha2'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils'
import type { Keypair } from '@stellar/stellar-sdk'
import type { Storage } from 'stellar-private-payments'

const DATABASE_KEY_INFO = 'veil/spp-database-key/v1'

/** The SDK's error when asked to open a database that has not been created. */
const NO_DATABASE_YET = 'create/open purpose does not match existing file'

export function deriveDatabaseKey(keypair: Keypair): Uint8Array {
  return hkdf(sha256, keypair.rawSecretKey(), undefined, utf8ToBytes(DATABASE_KEY_INFO), 32)
}

/**
 * The OPFS directory for one account on one SPP deployment.
 *
 * Per account, because each account's key opens only its own database. Per
 * deployment (named by its registry, which changes on every redeploy), because
 * a database synced from the old contracts is of no use to the new ones.
 *
 * The SDK accepts only this prefix followed by 36 hex digits or dashes.
 */
export function databaseDirectory(address: string, publicKeyRegistry: string): string {
  const digest = bytesToHex(sha256(utf8ToBytes(`${address}:${publicKeyRegistry}`)))
  return `.opfs-sahpool-encrypted-${digest.slice(0, 36)}`
}

/** Open the account's database, creating it the first time. */
export async function openPrivacyStorage(
  sdk: { Storage: { open(options: Parameters<typeof Storage.open>[0]): Promise<Storage> } },
  keypair: Keypair,
  publicKeyRegistry: string,
  workerUrl: string,
): Promise<Storage> {
  const options = {
    keyProvider: () => deriveDatabaseKey(keypair),
    directory: databaseDirectory(keypair.publicKey(), publicKeyRegistry),
    workerUrl,
  }
  try {
    return await sdk.Storage.open({ ...options, createNew: false })
  } catch (error) {
    // Only a missing database is answered by creating one. Anything else (a
    // second tab holding it, a damaged file) must reach the user.
    if (!String(error instanceof Error ? error.message : error).includes(NO_DATABASE_YET)) throw error
    return sdk.Storage.open({ ...options, createNew: true })
  }
}
