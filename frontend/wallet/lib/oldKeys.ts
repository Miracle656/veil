/**
 * The keys of spending accounts that this browser used before. An address may have
 * been given to somebody by then, and what they pay to it can be reached with its key
 * alone. So a key that nothing makes again is written down here before another takes
 * its place, and stays. When money turns up there, Home says so and brings it over
 * (lib/oldMoney.ts).
 */
import { Keypair } from '@stellar/stellar-sdk'

import { getNetworkName, type VeilNetworkName } from './network'
import { walletLocal, walletSession } from './walletStorage'

interface OldKey {
  /** The wallet it belonged to, C…, so that no other wallet in this browser is offered it. */
  wallet: string | null
  secret: string
}

const slot = (network: VeilNetworkName) => `veil_old_spending_keys_${network}`
const walletHere = () => walletSession.getItem('invisible_wallet_address') || walletLocal.getItem('invisible_wallet_address')

/** Throws when the list cannot be read: then nothing may be written over it. */
function read(network: VeilNetworkName): OldKey[] {
  const list: unknown = JSON.parse(localStorage.getItem(slot(network)) ?? '[]')
  if (!Array.isArray(list)) throw new Error('The list of old keys cannot be read.')
  return list as OldKey[]
}

/** Keeps `key`. True only once it was read back. */
export function keepOldKey(key: Keypair, network: VeilNetworkName = getNetworkName()): boolean {
  try {
    const secret = key.secret()
    const list = read(network)
    if (!list.some((one) => one.secret === secret)) localStorage.setItem(slot(network), JSON.stringify([...list, { wallet: walletHere(), secret }]))
    return read(network).some((one) => one.secret === secret)
  } catch {
    return false
  }
}

/** The old keys of the wallet that is open here. */
export function oldKeys(network: VeilNetworkName): Keypair[] {
  const wallet = walletHere()
  try {
    return read(network).filter((one) => one.wallet === wallet || one.wallet === null).map(({ secret }) => Keypair.fromSecret(secret))
  } catch {
    return []
  }
}
