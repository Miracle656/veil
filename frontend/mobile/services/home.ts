/**
 * What Home shows: all the money of the wallet, by asset, in both places that a
 * wallet keeps it (its own contract and its spending account), and what an XLM is
 * worth. Either everything was read, or it throws: a sum that leaves a part out would
 * tell somebody that their money is gone.
 */
import { Asset, Horizon, rpc } from '@stellar/stellar-sdk';

import { fetchPrice } from '../lib/fetchPrice';
import { getWalletAddress } from '../lib/walletStore';
import { isHorizonNotFound } from '../shared/lib/horizonError';
import { getUsdcIssuer } from '../shared/lib/network';
import { fetch } from '../shared/lib/onPhone';
import { candlesUrl, parseCandles } from '../shared/lib/perpsMarketData';
import { balanceUnits } from '../shared/lib/yield/spending';
import type { Ticket } from './act';
import { reading, spendingAccount, type VeilNetwork } from './read';

export interface Held {
  code: string;
  /** Null for XLM. */
  issuer: string | null;
  /** In units with 7 decimals. */
  units: bigint;
}

export interface HomeNow {
  network: Ticket['network'];
  /** The wallet as it is stored: its contract (C…), or an account that is only a key (G…). */
  address: string;
  /** XLM first, then USDC, then the rest by name. Nothing at all: the wallet has never had anything. */
  held: Held[];
}

/** Android drops a request now and then, so it is asked once more before it counts as no answer. */
async function twice<T>(ask: () => Promise<T>): Promise<T> {
  try {
    return await ask();
  } catch (error) {
    if (isHorizonNotFound(error)) throw error;
    await new Promise((ok) => setTimeout(ok, 400));
    return ask();
  }
}

type Line = { asset_type: string; asset_code?: string; asset_issuer?: string; balance: string };

/** What the account holds. Nothing when it is not on the network yet. */
async function inAccount(network: VeilNetwork, account: string): Promise<Held[]> {
  const found = await twice(() => new Horizon.Server(network.horizonUrl).loadAccount(account)).catch((error: unknown) => {
    if (isHorizonNotFound(error)) return null;
    throw error;
  });
  return ((found?.balances ?? []) as unknown as Line[]).flatMap(({ asset_type, asset_code, asset_issuer, balance }): Held[] =>
    asset_type === 'native'
      ? [{ code: 'XLM', issuer: null, units: balanceUnits(balance) }]
      : asset_type.startsWith('credit_alphanum') && asset_code && asset_issuer
        ? [{ code: asset_code, issuer: asset_issuer, units: balanceUnits(balance) }]
        : [],
  );
}

/** What the wallet's contract holds of one asset. */
async function inContract(network: VeilNetwork, contract: string, { code, issuer }: Pick<Held, 'code' | 'issuer'>): Promise<bigint> {
  const server = new rpc.Server(network.rpcUrl);
  const asset = issuer ? new Asset(code, issuer) : Asset.native();
  const { balanceEntry } = await twice(() => server.getSACBalance(contract, asset, network.networkPassphrase));
  return BigInt(balanceEntry?.amount ?? 0);
}

/** XLM, then the USDC that Veil knows, then whatever else there is. */
const rank = ({ issuer }: Held, usdc: string) => (issuer === null ? 0 : issuer === usdc ? 1 : 2);

/** Null when there is no wallet on this phone for this network. */
export function readHome(): Promise<HomeNow | null> {
  return reading(async (network) => {
    const [address, account] = await Promise.all([getWalletAddress(), spendingAccount()]);
    if (!address) return null;
    const contract = address.startsWith('C') ? address : null;
    // A wallet without a spending account on this phone has only what its contract holds.
    const held = contract && !account ? [] : await inAccount(network, contract ? account! : address);
    if (contract) {
      // XLM and USDC can lie in the contract without the account ever having had any.
      for (const one of [{ code: 'XLM', issuer: null }, { code: 'USDC', issuer: getUsdcIssuer() }]) {
        if (!held.some(({ code, issuer }) => code === one.code && issuer === one.issuer)) held.push({ ...one, units: 0n });
      }
      const there = await Promise.all(held.map((one) => inContract(network, contract, one)));
      there.forEach((units, i) => {
        held[i].units += units;
      });
    }
    const usdc = getUsdcIssuer();
    // USDC that has nothing in it, and that the wallet never turned on, is not a line of its own.
    const shown = held.filter(({ code, issuer, units }) => units > 0n || !contract || code !== 'USDC' || issuer !== usdc);
    return { network: network.name, address, held: shown.sort((a, b) => rank(a, usdc) - rank(b, usdc) || a.code.localeCompare(b.code)) };
  });
}

/**
 * What one XLM is worth, in US dollars, by the last trades on Stellar's own exchange
 * with real money. The test network's exchange trades at made-up prices, so it is not
 * asked. Null when it could not be read.
 */
export async function readXlmPrice(): Promise<number | null> {
  try {
    const answer = await fetch(candlesUrl(15 * 60_000, 1), { signal: AbortSignal.timeout(8_000) });
    const [last] = parseCandles(await answer.json()).slice(-1);
    return last && last.average > 0 ? last.average : null;
  } catch {
    return null;
  }
}

export const keyOf = ({ code, issuer }: Pick<Held, 'code' | 'issuer'>): string => (issuer ? `${code}:${issuer}` : code);

/** What one of each is worth in US dollars, on mainnet. Test money is worth nothing: only XLM's price is told there. */
export async function readPrices(network: Ticket['network'], held: Held[]): Promise<Record<string, number | null>> {
  if (network === 'testnet') return { XLM: await readXlmPrice() };
  const prices = await Promise.all(held.map(({ code, issuer }) => fetchPrice(code, issuer).catch(() => null)));
  return Object.fromEntries(held.map((one, i) => [keyOf(one), prices[i]]));
}
