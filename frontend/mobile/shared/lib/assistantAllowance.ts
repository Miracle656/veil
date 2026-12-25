/**
 * Paying per use on mainnet draws from an allowance on the wallet's contract. The
 * app does not do that, so here is only what paying on testnet needs, and a refusal
 * for the rest (frontend/wallet/lib/assistantAllowance.ts has all of it).
 */
import { Asset } from '@stellar/stellar-sdk';

import { getNetwork, getUsdcIssuer } from './network';

export const USDC_UNITS = 10_000_000n;

/** The USDC token contract on the active network. */
export function usdcTokenId(): string {
  return new Asset('USDC', getUsdcIssuer()).contractId(getNetwork().networkPassphrase);
}

/** The smallest unit as a plain decimal, without trailing zeros. */
export function unitsToUsdc(units: bigint): string {
  const whole = units / USDC_UNITS;
  const frac = (units % USDC_UNITS).toString().padStart(7, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole.toString();
}

type Allowance = { remaining: bigint; status: 'active' | 'expired' };

/** None: the app has no allowance to pay from. */
export async function readAssistantAllowance(_wallet: string): Promise<Allowance | null> {
  return null;
}

export async function drawFromAllowance(_wallet: string, _units: bigint): Promise<never> {
  throw new Error('Paying per use is not switched on for mainnet in the app. Nothing was paid.');
}
