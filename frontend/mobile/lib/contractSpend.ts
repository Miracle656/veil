/**
 * Spending the smart wallet's OWN funds — the `__check_auth` path.
 *
 * A transfer out of the C-address is a native-SAC `transfer(from=C, to, amount)`
 * whose address credential must be authorised by the wallet contract itself:
 * the passkey signs the Soroban authorization preimage and `__check_auth`
 * verifies that WebAuthn signature on-chain. `signXdrPayload` (lib/walletConnect)
 * already implements the whole ceremony — recording-mode simulate, passkey-sign
 * each auth entry, enforce-mode re-simulate, fee-payer wrap — so this module
 * just builds the unsigned transfer and routes it through.
 */

import { Asset, Contract, nativeToScVal, rpc as SorobanRpc } from '@stellar/stellar-sdk';

import { getNetwork } from './network';
import { invokeAsWallet } from './contractInvoke';
import { toStroops } from './sendPayment';
import { getFeePayerAddress } from './activity';

/** Whether the wallet's contract is made on Stellar. Rejects when the network does not say: that is not a no. */
export async function isWalletDeployed(contractAddress: string): Promise<boolean> {
  const { entries } = await new SorobanRpc.Server(getNetwork().rpcUrl).getLedgerEntries(new Contract(contractAddress).getFootprint());
  return entries.length > 0;
}

/** An issued asset, or `undefined`/native for XLM. */
export type SpendAsset = { code: string; issuer: string } | undefined;

/**
 * Send `amount` of `asset` out of the smart wallet's own balance to
 * `destination` (classic or contract). Prompts the passkey for the auth-entry
 * signature; the fee-payer wraps and pays the fee.
 *
 * Works for any asset, not just XLM, and that needs no contract change: the
 * wallet's `__check_auth` verifies a passkey signature over the authorization
 * payload and never inspects which asset is moving. Soroban invokes it whenever
 * this contract is the `from` of a SAC transfer, so USDC's SAC calls it exactly
 * as the native one does.
 *
 * Nor does the contract need a trustline. Per Stellar's SAC docs, a contract's
 * balance and authorization state live in contract storage rather than a
 * trustline — trustlines are a classic-account concept, and classic operations
 * cannot address a contract at all.
 */
export async function sendAssetFromContract(
  contractAddress: string,
  destination: string,
  amount: string,
  asset?: SpendAsset,
  onSending?: (sent: { hash: string; until: number | null }) => void,
): Promise<string> {
  const network = getNetwork();

  const feePayer = await getFeePayerAddress();
  if (!feePayer) throw new Error('No fee-payer key on this device.');

  // SAC ids are derived from the asset and the network passphrase, so every
  // asset resolves without configuration — and derivation is verifiable:
  // Asset('USDC', GA5ZSEJY…).contractId(PUBLIC) is the CCW67TSZ… that Horizon
  // reports as USDC's contract.
  const sacAsset = asset ? new Asset(asset.code, asset.issuer) : Asset.native();

  // The ceremony itself is in `./contractInvoke`: a transfer is one call among
  // several the wallet now makes, and three copies of it was three chances to
  // get the hardest sequence in this codebase subtly wrong.
  return invokeAsWallet(sacAsset.contractId(network.networkPassphrase), 'transfer', [
    nativeToScVal(contractAddress, { type: 'address' }),
    nativeToScVal(destination, { type: 'address' }),
    nativeToScVal(toStroops(amount), { type: 'i128' }),
  ], onSending);
}

/**
 * @deprecated Prefer {@link sendAssetFromContract}. Kept so existing callers
 * keep compiling; XLM is just the no-asset case.
 */
export function sendXlmFromContract(
  contractAddress: string,
  destination: string,
  amount: string,
): Promise<string> {
  return sendAssetFromContract(contractAddress, destination, amount);
}
