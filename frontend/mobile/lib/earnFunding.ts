/**
 * Move money from the smart wallet to the spending account.
 *
 * Trading, lending, pools and some payments run from the spending (fee-payer) account,
 * and a wallet's money usually sits in the smart wallet: that is where the receive
 * screen points. The passkey signs the same transfer that a send uses.
 */

import { Asset, Horizon } from '@stellar/stellar-sdk';

import { isHorizonNotFound } from '../shared/lib/horizonError';
import { formatUnits } from '../shared/lib/yield/units';
import { fetchContractAssetBalance, getFeePayerAddress } from './activity';
import type { EarnAsset } from './blend';
import { sendAssetFromContract } from './contractSpend';
import { deployWalletIfNeeded, type DeployFn } from './deployWallet';
import { enableUsdc } from './enableUsdc';
import { XLM_FOR } from './feePayerCheck';
import { getNetwork, getNetworkName } from './network';
import { usdcIssuerFor } from './receiveReadiness';
import { getWalletAddress } from './walletStore';

function usdcAsset(): { code: string; issuer: string } {
  return { code: 'USDC', issuer: usdcIssuerFor(getNetworkName()) };
}

async function smartWallet(): Promise<string | null> {
  const address = await getWalletAddress().catch(() => null);
  return address?.startsWith('C') ? address : null;
}

/** What the smart wallet holds of `code`. 0 for a classic wallet, and when the network does not say. */
export async function inSmartWallet(code: EarnAsset): Promise<number> {
  const wallet = await smartWallet();
  return wallet ? fetchContractAssetBalance(wallet, code === 'USDC' ? usdcAsset() : undefined) : 0;
}

/**
 * Moves `amount` of `code`, in units, in one transfer. What is not there yet is made first:
 * the wallet's contract, and the spending account's USDC. With too little XLM for all of it
 * nothing is sent, and the refusal says how much is needed. Gives the hash of the move.
 */
export async function moveToSpending(params: {
  code: EarnAsset;
  amount: bigint;
  deploy: DeployFn;
  onMoving?: () => void;
}): Promise<string> {
  const wallet = await smartWallet();
  const feePayer = await getFeePayerAddress();
  if (!wallet || !feePayer) throw new Error('This device has no smart wallet to move funds from.');
  const asset = params.code === 'USDC' ? usdcAsset() : undefined;

  const horizon = new Horizon.Server(getNetwork().horizonUrl);
  const account = await horizon.loadAccount(feePayer).catch((error: unknown) => {
    if (isHorizonNotFound(error)) return null;
    throw error;
  });
  const turnsOn = !!asset && !account?.balances.some((line) => 'asset_issuer' in line && line.asset_code === asset.code && line.asset_issuer === asset.issuer);

  // Horizon can be a few seconds behind the ledger. Each transaction counts the account's
  // number up by one, so it is known by that when Horizon has seen all of them.
  let number = BigInt(account?.sequence ?? 0);
  const seen = async () => {
    for (let i = 0; i < 10; i++) {
      const now = await horizon.loadAccount(feePayer).catch(() => null);
      if (now && BigInt(now.sequence) >= number) return;
      await new Promise((r) => setTimeout(r, 1500));
    }
  };

  // `__check_auth` cannot run against an undeployed contract. The wallet comes before the
  // coin, so that no XLM is kept aside for a move that is refused on the way.
  if (await deployWalletIfNeeded(params.deploy, wallet, XLM_FOR.moving + (turnsOn ? XLM_FOR.turningOn : 0n))) {
    number += 1n;
    if (turnsOn) await seen();
  }
  if (turnsOn && (await enableUsdc())) number += 1n;

  params.onMoving?.();
  const hash = await sendAssetFromContract(wallet, feePayer, formatUnits(params.amount), asset);
  // What the money is moved for is checked against Horizon. When it does not show at all, it moved all the same.
  number += 1n;
  await seen();
  return hash;
}

/** Stellar's SAC id for an Earn asset on the active network. */
export function earnAssetContract(code: EarnAsset): string {
  const passphrase = getNetwork().networkPassphrase;
  return code === 'XLM'
    ? Asset.native().contractId(passphrase)
    : new Asset('USDC', usdcAsset().issuer).contractId(passphrase);
}
