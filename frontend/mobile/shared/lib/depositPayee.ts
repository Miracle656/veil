// Copied from frontend/wallet/lib/depositPayee.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * Whether what a deposit address stands on can be paid.
 *
 * A wallet's contract (W…) is looked up on mainnet first, by the pay page, by Send
 * and once more just before signing: real money only goes to a wallet that is on
 * Stellar. On testnet nothing is asked. A spending account (M…) is looked up on
 * both, as the network refuses a payment to one that is not open, or that does
 * not hold the asset.
 */
import { StrKey, xdr } from '@stellar/stellar-sdk'

import type { AskedFor } from './depositAddresses'
import { DEPOSIT_NETWORKS } from './depositNetworks'
import { NETWORKS, type VeilNetworkName } from './network'
import { ask } from './rpcAsk'
import { readCanTake, takes } from './spendingReady'
import { readWalletSetup, type LedgerReader } from './walletSetup'

/** 'unknown': the network did not say. */
export type Payee = 'ready' | 'not-there' | 'not-veil' | 'not-open' | 'cannot-hold' | 'unknown'

export const CANNOT_PAY: Readonly<Record<Exclude<Payee, 'ready'>, string>> = {
  'not-there':
    'Do not pay this address. Real money only goes to a wallet that is on Stellar, and the one behind this address is not there yet. Tell the person who gave it to you.',
  'not-veil':
    'Do not pay this address. What is behind it on Stellar is not a wallet that Veil knows. Tell the person who gave it to you.',
  'not-open':
    'Do not pay this address yet. The account behind it is not open on Stellar, so the network would refuse the payment. Tell the person who gave it to you.',
  'cannot-hold':
    'Do not pay this address yet. The account behind it cannot take what is asked for, so the network would refuse the payment. Tell the person who gave it to you.',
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

/** Whether it is looked up at all. */
export const looksUpPayee = (network: VeilNetworkName, contract: string): boolean => DEPOSIT_NETWORKS[network].realMoney || StrKey.isValidEd25519PublicKey(contract)

/** Reads the wallet at `contract` (C…), or the spending account (G…), which must be able to take what is `asked`. Never throws. */
export async function payeeOn(network: VeilNetworkName, contract: string, signal?: AbortSignal, asked?: AskedFor): Promise<Payee> {
  if (StrKey.isValidEd25519PublicKey(contract)) {
    try {
      const can = await readCanTake(network, contract, signal)
      return !can.open ? 'not-open' : takes(can, asked?.asset ?? null, asked?.amount) ? 'ready' : 'cannot-hold'
    } catch {
      return 'unknown'
    }
  }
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
