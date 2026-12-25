// Copied from frontend/wallet/lib/depositKind.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * Which kind of deposit address a person gets. They never choose it, and are not
 * told that there are two. This is the one place that decides, for new addresses.
 * An address that is on somebody's list stays what it is.
 *
 * On mainnet: always on the spending account (M…), whoever set the wallet up and
 * whether its contract is on Stellar at all. The money can be used at once, a
 * payment costs less, more wallets can pay it, and Horizon keeps its number for
 * far longer than 7 days.
 *
 * On testnet: on the wallet's own contract (W…, CAP-84) when this website can move
 * money out of that contract, or will set it up itself. Otherwise on the spending
 * account: this website cannot move money out of a contract that the Android app
 * set up, so money that came in there could not be used here.
 */
import { CONTRACT_ADDRESSES_ON_MAINNET } from './depositsOpen'
import type { VeilNetworkName } from './network'
import type { WalletSetup } from './walletSetup'

/** What an address stands on: the wallet's own contract (W…), or its spending account (M…). */
export type AddressKind = 'contract' | 'account'

/** Whether addresses on a contract (W…) are made and paid on `network`. */
export const contractAddressesWork = (network: VeilNetworkName): boolean => network !== 'mainnet' || CONTRACT_ADDRESSES_ON_MAINNET

/** The kind of a new address. Null while that is not known: nothing is made on a guess. */
export function kindOfNew(network: VeilNetworkName, setup: WalletSetup | 'reading'): AddressKind | null {
  if (!contractAddressesWork(network)) return 'account'
  switch (setup) {
    case 'this-website':
      return 'contract'
    case 'not-set-up':
      // On testnet this website sets it up when it is needed. Real money goes to no contract that is not there.
      return network === 'testnet' ? 'contract' : 'account'
    case 'android-app':
    case 'another-passkey':
    case 'other-settings':
      return 'account'
    default:
      return null
  }
}

/** Who can use what is in the wallet's own address, when this website cannot. Null when it can, or when it is not known. */
export function onlyUsedElsewhere(setup: WalletSetup | 'reading' | null): string | null {
  switch (setup) {
    case 'android-app':
      return 'Only the Veil app on your phone can move what is in your wallet’s own address.'
    case 'another-passkey':
      return 'What is in your wallet’s own address can only be moved on the device that has its passkey.'
    case 'other-settings':
      return 'What is in your wallet’s own address cannot be moved on this website.'
    default:
      return null
  }
}

/** The same of one sum, as one sentence: where it is, and what opens it. */
export function usedElsewhere(amount: string, setup: WalletSetup | 'reading' | null): string | null {
  const is = `${amount} is in your wallet’s own address, and`
  switch (setup) {
    case 'android-app':
      return `${is} only the Veil app on your phone can move it.`
    case 'another-passkey':
      return `${is} only the device that has its passkey can move it.`
    case 'other-settings':
      return `${is} it cannot be moved on this website.`
    default:
      return null
  }
}

/** What is said of an address on the wallet's contract (W…) when this website cannot move money out of that. Null when it can, or when it is not known. */
export function onlyMovedElsewhere(setup: WalletSetup | 'reading'): string | null {
  switch (setup) {
    case 'android-app':
      return 'What comes in here can only be moved with the Veil app on your phone.'
    case 'another-passkey':
      return 'What comes in here can only be moved on the device that has this wallet’s passkey.'
    case 'other-settings':
      return 'What comes in here cannot be moved on this website. Do not give this address to anybody new.'
    default:
      return null
  }
}
