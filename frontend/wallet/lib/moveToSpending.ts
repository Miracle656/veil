/**
 * The move itself: an issued asset from the `C…` wallet to the `G…` spending
 * account, approved with the passkey.
 *
 * One copy, used by the dashboard and by Send. Send needs it because a payment
 * another app asks for (Veil Connect) lands there directly: somebody whose
 * USDC is in the wallet address would otherwise be told the payment failed and
 * have to know to go to the dashboard first.
 *
 * The rules about when a move is possible are in `./moveFromWallet.ts`.
 */
import { Horizon, rpc as SorobanRpc, type Keypair } from '@stellar/stellar-sdk'

import { hasNoPasskeyHere } from './feePayer'
import { errorInWords, loadPayingAccount } from './horizonError'
import { seenByHorizon } from './horizonSeen'
import { needXlmMessage, receiveReadiness, type IssuedWalletAsset } from './moveFromWallet'
import { getNetwork, type VeilNetwork } from './network'
import { buildSignAuthEntry, getFeePayerKeypair } from './passkeySigner'
import { PhraseKeyError, WORDS_NEEDED, needsWordsAgain } from './phraseSigner'
import { spendableNativeXlm, type HorizonAccountLike } from './reserves'
import { sweepContractBalance } from './sweepContractBalance'
import { buildChangeTrustTx, type HorizonBalanceLike } from './trustlines'
import { UnconfirmedTransactionError } from './txUnconfirmed'
import { ensureWalletDeployed, getUsableDeployment } from './walletDeployment'
import { sendAndWait } from './walletInvoke'
import type { TransactionSigner } from '@veil/sdk'

export const WALLET_NOT_SET_UP_MESSAGE =
  'Your wallet is not fully set up yet. Open your dashboard once, then try again.'

/** Said when nothing better is known. The last step says for itself when it may have gone through. */
export const MOVE_NOT_ANSWERED = 'Stellar did not answer just now, so your money has not moved. Try again in a moment.'

export const trustlineNotSeen = (code: string) =>
  `Stellar has not confirmed yet that your spending account can hold ${code}, so your money has not moved. Try again in a minute.`

/**
 * The spending account, which pays the fee of the move and receives it.
 *
 * The 12 words open a new one, so after coming back with them it does not
 * exist until somebody sends it a little XLM, even while the wallet's own
 * address holds plenty. "This wallet has no money in it yet" would be wrong.
 */
export function loadSpendingAccount() {
  const spending = getFeePayerKeypair().publicKey()
  return loadPayingAccount(
    () => new Horizon.Server(getNetwork().horizonUrl).loadAccount(spending),
    hasNoPasskeyHere()
      ? `Your 12 words opened a new spending account. It pays the network fee, and it is still empty. Send 2 XLM to ${spending} first, then try again. Nothing has moved.`
      : undefined,
  )
}

/**
 * Lets an account hold an asset, and resolves when the network has it.
 *
 * Through the Soroban node, like the setup before it and the transfer after it.
 * That node has just confirmed the setup, so it knows the account's next number,
 * and it knows the trustline when the transfer is tried on it. Horizon can be a
 * moment behind in either, and an account read before the setup always is.
 */
export async function openTrustline(
  key: Keypair,
  { code, issuer }: { code: string; issuer: string },
  { rpcUrl, networkPassphrase }: Pick<VeilNetwork, 'rpcUrl' | 'networkPassphrase'>,
): Promise<string> {
  const server = new SorobanRpc.Server(rpcUrl)
  const account = await loadPayingAccount(() => server.getAccount(key.publicKey()))
  const tx = buildChangeTrustTx({ account, networkPassphrase, code, issuer })
  tx.sign(key)
  try {
    return await sendAndWait(server, tx, 'trustline')
  } catch (err) {
    throw err instanceof UnconfirmedTransactionError ? new Error(trustlineNotSeen(code)) : err
  }
}

/**
 * Returns the hash of the transfer, once Horizon can show what it did.
 * What fails is thrown with words for the screen.
 *
 * `deploy` comes from the wallet hook. A screen without the hook leaves it
 * out, and a wallet that is not on chain yet is then refused with a sentence
 * rather than deployed from here.
 */
export async function moveAssetToSpending(
  ...move: Parameters<typeof moveAsset>
): Promise<string> {
  try {
    const hash = await moveAsset(...move)
    await seenByHorizon(hash)
    return hash
  } catch (err) {
    const words = errorInWords(err, MOVE_NOT_ANSWERED)
    // A closed passkey prompt is told apart by its name, so it goes on as it came.
    throw err instanceof Error && err.message === words ? err : new Error(words)
  }
}

async function moveAsset(
  asset: IssuedWalletAsset,
  walletAddress: string,
  deploy?: (signer: TransactionSigner) => Promise<unknown>,
): Promise<string> {
  // Before the trustline below, which would be sent and paid for, and the screen would say that nothing was.
  if (needsWordsAgain()) throw new PhraseKeyError(WORDS_NEEDED)
  const network = getNetwork()
  const feePayerKp = getFeePayerKeypair()
  const account = await loadSpendingAccount()
  const readiness = receiveReadiness(
    account.balances as unknown as HorizonBalanceLike[],
    spendableNativeXlm(account as unknown as HorizonAccountLike),
    asset,
  )
  // Said before anything is signed: the network would refuse the trustline
  // anyway, with a message nobody could act on.
  if (readiness === 'need-xlm') throw new Error(needXlmMessage(asset.code))

  if (deploy) {
    await ensureWalletDeployed(deploy, walletAddress)
  } else if ((await getUsableDeployment(walletAddress)) === 'undeployed') {
    throw new Error(WALLET_NOT_SET_UP_MESSAGE)
  }

  // After the setup, which the same account pays for: `account` was read before it, and its number is used by now.
  if (readiness === 'add-trustline') await openTrustline(feePayerKp, asset, network)

  return sweepContractBalance(
    walletAddress,
    feePayerKp,
    buildSignAuthEntry(),
    network.rpcUrl,
    network.networkPassphrase,
    { code: asset.code, issuer: asset.issuer },
  )
}
