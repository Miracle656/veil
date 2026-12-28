/**
 * Making a wallet in this browser: its passkey, the key of its spending account
 * and its address. The welcome page does it (components/CreateWallet.tsx), and so
 * does the page of a money link, for somebody who takes it (components/claim).
 */
import type { Keypair } from '@stellar/stellar-sdk'
import { evaluateFeePayerPrf, type PrfEvaluator } from '@veil/prf'

import { ensureFeePayer, getFeePayerMode, peekFeePayerSecret } from './feePayer'
import { isPasskeyCancellation } from './passkeyOutcome'
import { trackWalletCreated } from './supabase'
import { walletLocal, walletSession } from './walletStorage'

/**
 * Why there is no wallet yet:
 *  - `passkey`   the passkey was asked for and not used. Asking again goes on from there, with no second passkey;
 *  - `key`       this browser could not make the key of the spending account, and the passkey was not what was missing;
 *  - `only-here` the passkey does not make that key, so a key would be in this browser alone.
 */
export class WalletNotReady extends Error {
  constructor(readonly why: 'passkey' | 'key' | 'only-here') {
    super(why)
    this.name = 'WalletNotReady'
  }
}

export interface MadeWallet {
  /** The wallet's address, C…. */
  address: string
  /** The key of its spending account. */
  spending: Keypair
}

/** What the passkey gives for the key, null when it gives none. Throws when the person closed the prompt. */
async function askPasskey(credentialId: string): Promise<PrfEvaluator> {
  try {
    const given = await evaluateFeePayerPrf(credentialId)
    return async () => given
  } catch (error) {
    if (isPasskeyCancellation(error)) throw new WalletNotReady('passkey')
    return async () => null
  }
}

/**
 * Makes the wallet, or goes on with one whose passkey this browser has already.
 * `register` makes the passkey. It is called before anything is waited for:
 * Safari refuses a passkey prompt that comes later than the tap.
 */
export async function makeWallet(register: () => Promise<unknown>, { onPasskey, onSetUp, key = 'any' }: {
  /** The browser is about to ask for a new passkey. */
  onPasskey?: () => void
  /** The passkey is there, and the rest is made. */
  onSetUp?: () => void
  /**
   * Which spending key will do. `any`: one that only this browser has, when the
   * passkey gives none or was not used. `asked`: the same, but not before the
   * person has answered the prompt. `comes-back`: only one that the passkey makes
   * again. WalletNotReady says what was missing.
   */
  key?: 'any' | 'asked' | 'comes-back'
} = {}): Promise<MadeWallet> {
  const hasPasskey = !!walletLocal.getItem('invisible_wallet_key_id') && !!walletLocal.getItem('invisible_wallet_public_key')
  if (!hasPasskey) {
    onPasskey?.()
    if (!(await register())) throw new Error('Registration returned no result')
  }

  onSetUp?.()
  const credentialId = walletLocal.getItem('invisible_wallet_key_id')
  if (!credentialId) throw new Error('Passkey credential not found after registration')

  // The passkey makes the spending key (ADR 0003). One that cannot leaves the
  // wallet with a key of this browser's own, unless that was ruled out.
  let evaluator: PrfEvaluator | undefined
  if (key !== 'any' && !peekFeePayerSecret()) {
    evaluator = await askPasskey(credentialId)
    if (key === 'comes-back' && !(await evaluator(new Uint8Array()))) throw new WalletNotReady('only-here')
  }
  const spending = await ensureFeePayer(evaluator, { newHere: !hasPasskey })
  // Asked and dismissed, when its passkey makes the key. Otherwise the passkey was not what was missing.
  if (!spending) throw new WalletNotReady(getFeePayerMode()?.startsWith('prf') ? 'passkey' : 'key')

  // No secret: kept to show, and to fund, whichever way the key was made.
  walletLocal.setItem('veil_signer_public_key', spending.publicKey())

  // Nothing goes to the ledger here. The address follows from the factory, the
  // network and the passkey, and the contract is put there on first use
  // (lib/walletDeployment.ts).
  const address = walletLocal.getItem('invisible_wallet_address')
  if (!address) throw new Error('Could not work out your wallet address. Try again.')
  walletSession.setItem('invisible_wallet_address', address)
  trackWalletCreated(address, spending.publicKey())
  return { address, spending }
}
