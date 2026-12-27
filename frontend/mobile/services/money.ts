/**
 * The money the DeFi screens use: what the spending account has, what is still in
 * the wallet, and moving it over. Every DeFi feature is paid from the spending
 * account, and most people's money is in the wallet's own contract.
 */
import { Horizon } from '@stellar/stellar-sdk';

import type { DeployFn } from '../lib/deployWallet';
import { inSmartWallet, moveToSpending } from '../lib/earnFunding';
import { isFirstSpend } from '../lib/platformLimitation';
import { getWalletAddress } from '../lib/walletStore';
import { isHorizonNotFound } from '../shared/lib/horizonError';
import { getNetwork, getUsdcIssuer } from '../shared/lib/network';
import { fillTestAccount, isEmptyTestAccount } from '../shared/lib/testMoney';
import { balanceUnits, freeXlm, type HorizonAccount } from '../shared/lib/yield/spending';
import { formatUnits, parseUnits } from '../shared/lib/yield/units';
import { act, type Ended, type Ticket, type Told } from './act';
import { reading, readingAndKeeping, spendingAccount } from './read';

export { formatUnits, parseUnits };

export interface Holds {
  /** Units with 7 decimals, or null when the account cannot hold this network's USDC yet. */
  usdc: bigint | null;
  /** How much of that USDC its open offers hold. Left out when there is none to hold. */
  inOffers?: bigint;
  /** XLM it can spend: without what the network keeps locked. */
  xlm: bigint;
  /** False when the account is not on the network yet: nothing was ever sent to it. */
  there: boolean;
}

/** What an account holds, by its address. USDC is known by its issuer. */
export async function holdsUsdc(account: string): Promise<Holds> {
  const found = await new Horizon.Server(getNetwork().horizonUrl).loadAccount(account).catch((error: unknown) => {
    if (isHorizonNotFound(error)) return null;
    throw error;
  });
  if (!found) return { usdc: null, xlm: 0n, there: false };
  const { balances = [], ...rest } = found as unknown as HorizonAccount;
  const line = balances.find((b) => b.asset_code === 'USDC' && b.asset_issuer === getUsdcIssuer());
  return { usdc: line ? balanceUnits(line.balance) : null, inOffers: balanceUnits(line?.selling_liabilities), xlm: freeXlm({ balances, ...rest }), there: true };
}

export type Coin = 'XLM' | 'USDC';

export interface Money extends Ticket {
  spending: Holds;
  /** What is in the wallet's own contract (C…), in units. 0 when the wallet has none. */
  wallet: Record<Coin, bigint>;
  /** Moving something out of the wallet is its first use, which makes its contract. Also when the network did not say. */
  unmade?: boolean;
}

const units = (amount: number) => parseUnits(amount.toFixed(7)) ?? 0n;

/** Everything there is to use. Null when there is no wallet on this phone for this network. */
export function readMoney(): Promise<Money | null> {
  return reading(async (network) => {
    const account = await spendingAccount();
    if (!account) return null;
    const [spending, xlm, usdc] = await Promise.all([holdsUsdc(account), inSmartWallet('XLM'), inSmartWallet('USDC')]);
    const unmade = xlm + usdc > 0 && (await isFirstSpend(await getWalletAddress()).catch(() => true));
    return { network: network.name, account, spending, wallet: { XLM: units(xlm), USDC: units(usdc) }, unmade };
  });
}

/** What a ticket needs besides what the spending account has: null when it has enough. */
export function missing(money: Money, coin: Coin, needs: bigint): { move: bigint } | { why: string } | null {
  const has = coin === 'XLM' ? money.spending.xlm : (money.spending.usdc ?? 0n);
  if (has >= needs) return null;
  const move = needs - has;
  if (money.wallet[coin] >= move) return { move };
  return { why: `You have ${formatUnits(has + money.wallet[coin])} ${coin}, and this needs ${formatUnits(needs)}.` };
}

/**
 * Moves `amount` of `coin` from the wallet's contract to the spending account. The passkey
 * signs for the wallet itself here, so it does not work for a wallet that the website set
 * up: the contract takes a passkey from one place only, and the refusal says so.
 */
export function moveFromWallet(ticket: Ticket, args: { coin: Coin; amount: bigint; deploy: DeployFn }, told: Told): Promise<Ended> {
  return act({ network: ticket.network, account: ticket.account }, told, async () => {
    if (!(await getWalletAddress())?.startsWith('C')) throw new Error('All of this wallet’s money is in its spending account already.');
    const hash = await moveToSpending({ code: args.coin, amount: args.amount, deploy: args.deploy, onMoving: () => told({ is: 'passkey' }) });
    return { hash, value: undefined };
  });
}

/** Whether a testnet spending account has never been filled, so that nothing can be tried with it. Always false on mainnet. */
export const isEmptyForTests = (account: string): Promise<boolean> => reading(() => isEmptyTestAccount(account));

/** Testnet: Friendbot fills the account. Gives whether there is something in it now. Does nothing on mainnet. */
export function fillWithTestMoney(account: string): Promise<boolean> {
  return readingAndKeeping(async () => {
    await fillTestAccount(account);
    return !(await isEmptyTestAccount(account));
  });
}
