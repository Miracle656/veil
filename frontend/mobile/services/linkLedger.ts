/** What a money link's services ask of Stellar's ledger, and how they send. The rest is in shared/lib/moneyLink.ts. */
import { Horizon, type Transaction } from '@stellar/stellar-sdk';
import { inclusionFee } from '@veil/sdk';

import { goneTo, HIGHEST_BID, type Gone, type OperationRecord } from '../lib/moneyLinkRules';
import { networkNow } from '../lib/networkTime';
import { USDC_MAINNET_ISSUER, USDC_TESTNET_ISSUER } from '../shared/lib/assets';
import { askHorizon } from '../shared/lib/horizonAsk';
import { CannotTake, type LinkAccount } from '../shared/lib/moneyLink';
import { NETWORKS } from '../shared/lib/network';
import { submitClassic } from '../shared/lib/submitClassic';
import { TX_VALID_SECONDS } from '../shared/lib/txValidity';
import type { VeilNetworkName } from './read';

export const BUSY = 'Stellar is busy. Nothing moved. Try again in a few minutes.';

export const passphraseOf = (network: VeilNetworkName): string => NETWORKS[network].networkPassphrase;

const records = <T>(body: Record<string, unknown> | null): T[] => ((body?._embedded as { records?: T[] } | undefined)?.records ?? []);
/** A list of Horizon's. An account it never heard of has none. */
export const askList = async <T>(network: VeilNetworkName, path: string): Promise<T[]> => records<T>((await askHorizon(network, path)).body);

/** The account, or null when it is not open. */
export const accountNow = async (network: VeilNetworkName, id: string): Promise<LinkAccount | null> =>
  (await askHorizon(network, `/accounts/${id}`)).body as LinkAccount | null;

/** The reserve the network keeps for each thing, in units of XLM. */
export async function baseReserve(network: VeilNetworkName): Promise<bigint> {
  const [ledger] = await askList<{ base_reserve_in_stroops?: number }>(network, '/ledgers?order=desc&limit=1');
  if (!Number.isInteger(ledger?.base_reserve_in_stroops)) throw new Error('Stellar did not answer just now. Try again in a moment.');
  return BigInt(ledger.base_reserve_in_stroops!);
}

/** Who has the money of a link whose account is not open. */
export async function whoHasIt(network: VeilNetworkName, link: string, me: string | null): Promise<Gone> {
  const of = `/accounts/${link}/operations`;
  const [[last], begin] = await Promise.all([
    askList<OperationRecord>(network, `${of}?order=desc&limit=1`),
    askList<OperationRecord>(network, `${of}?order=asc&limit=10`),
  ]);
  return goneTo(last ?? null, begin.find(({ type, signer_key }) => type === 'set_options' && !!signer_key) ?? null, me);
}

export const usdcOn = (network: VeilNetworkName): string => (network === 'mainnet' ? USDC_MAINNET_ISSUER : USDC_TESTNET_ISSUER);
/** The bid for each operation, in stroops. */
export const bidOn = (network: VeilNetworkName): string => inclusionFee(NETWORKS[network]);

/** Whether `asset` is XLM or Circle's USDC of `network`: nothing else goes into a link, and nothing else is taken out. */
export const knownCoin = (asset: { isNative(): boolean; getCode(): string; getIssuer(): string }, network: VeilNetworkName): boolean =>
  asset.isNative() || (asset.getCode() === 'USDC' && asset.getIssuer() === usdcOn(network));

const refusedFor = (error: unknown): string | undefined =>
  (error as { response?: { data?: { extras?: { result_codes?: { transaction?: string } } } } } | null)?.response?.data?.extras?.result_codes?.transaction;

/**
 * Sends what `build` gives for a bid and a last moment, by the network's clock. When
 * Stellar asks for more, it is built once more with twice what it takes now, up to what
 * a link can bear, or up to `highest`. `onSending` hears each one just before it is sent.
 */
export async function sendLink(network: VeilNetworkName, build: (fee: string, until: number) => Transaction, onSending?: (tx: Transaction, until: number) => void, highest = HIGHEST_BID): Promise<string> {
  const server = new Horizon.Server(NETWORKS[network].horizonUrl);
  // Who is paid is the person's own account, or the link's: neither asks for a memo.
  const plain = { checkMemoRequired: async () => {}, submitTransaction: server.submitTransaction.bind(server) };
  const send = async (fee: string) => {
    const until = (await networkNow(server)) + TX_VALID_SECONDS;
    const tx = build(fee, until);
    return submitClassic(plain, tx, () => onSending?.(tx, until));
  };
  const bid = bidOn(network);
  try {
    return await send(bid);
  } catch (error) {
    if (refusedFor(error) !== 'tx_insufficient_fee') throw error;
  }
  if (highest <= Number(bid)) throw new Error(BUSY);
  const { body } = await askHorizon(network, '/fee_stats');
  const taken = Number((body?.fee_charged as { p99?: string } | undefined)?.p99 ?? 0);
  try {
    return await send(String(Math.min(highest, Math.max(taken * 2, Number(bid) * 2))));
  } catch (error) {
    throw refusedFor(error) === 'tx_insufficient_fee' || error instanceof CannotTake ? new Error(BUSY) : error;
  }
}
