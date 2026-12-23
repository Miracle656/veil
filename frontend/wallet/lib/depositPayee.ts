/**
 * Whether the wallet behind a deposit address can be paid. On mainnet it is
 * looked up first, by the pay page, by Send and once more just before signing:
 * real money only goes to a wallet that is on Stellar. On testnet nothing is asked.
 */
import { xdr } from '@stellar/stellar-sdk'

import { DEPOSIT_NETWORKS } from './depositNetworks'
import { NETWORKS, type VeilNetworkName } from './network'
import { ask } from './rpcAsk'
import { readWalletSetup, type LedgerReader } from './walletSetup'

/** 'unknown': the network did not say. */
export type Payee = 'ready' | 'not-there' | 'not-veil' | 'unknown'

export const CANNOT_PAY: Readonly<Record<Exclude<Payee, 'ready'>, string>> = {
  'not-there':
    'Do not pay this address. Real money only goes to a wallet that is on Stellar, and the one behind this address is not there yet. Tell the person who gave it to you.',
  'not-veil':
    'Do not pay this address. What is behind it on Stellar is not a wallet that Veil knows. Tell the person who gave it to you.',
  unknown: 'Veil could not look up the wallet behind this address on Stellar just now, so it cannot be paid yet. Try again in a moment.',
}

/** What readWalletSetup reads from, over the RPC of `network` and no other. */
const ledgerOf = (network: VeilNetworkName, signal?: AbortSignal) => ({
  async getLedgerEntries(...keys: xdr.LedgerKey[]) {
    const { entries } = (await ask(NETWORKS[network].rpcUrl, 'getLedgerEntries', { keys: keys.map((key) => key.toXDR('base64')) }, signal)) as {
      entries: { key: string; xdr: string }[]
    }
    return { entries: entries.map((entry) => ({ key: xdr.LedgerKey.fromXDR(entry.key, 'base64'), val: xdr.LedgerEntryData.fromXDR(entry.xdr, 'base64') })) }
  },
}) as unknown as LedgerReader

/** Reads the wallet at `contract` (C…). Never throws. */
export async function payeeOn(network: VeilNetworkName, contract: string, signal?: AbortSignal): Promise<Payee> {
  if (!DEPOSIT_NETWORKS[network].realMoney) return 'ready'
  switch (await readWalletSetup(contract, ledgerOf(network, signal))) {
    case 'this-website':
    case 'android-app':
      return 'ready'
    case 'not-set-up':
      return 'not-there'
    case 'unknown':
      return 'unknown'
    default:
      return 'not-veil'
  }
}
