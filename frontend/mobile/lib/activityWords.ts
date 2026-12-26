/**
 * What a row of Activity says. The network tells who paid whom, and how much; people
 * know names, and what they did themselves. Nothing is guessed: where it is not known
 * what a payment was for, the row says "Sent" or "Received", and to or from whom.
 */
import { CCTP_STELLAR } from '../shared/lib/cctp';
import { PERPS_MARKETS, pairOf } from '../shared/lib/perpsMarkets';
import { BLEND_FIXED_V2, BLEND_FIXED_V21 } from '../shared/lib/yield/mainnet';
import { BLEND_LENDING_POOLS_TESTNET, DEFINDEX_USDC_VAULT_TESTNET, SOROSWAP_ROUTER_TESTNET } from '../shared/lib/yield/testnet';
import type { TxRecord } from './activityFeed';
import { DUST_AMOUNT_LABEL, isDustRecord } from './dust';
import { BILL_TITLES, feeForWords, isBill, localPhone, nameOfNetwork, type KeptOrder } from './nairaWords';
import type { VeilNetworkName } from './network';
import { isVeilFee } from './platformFee';

/** The names a person's own phone knows. */
export interface Names {
  /** What they call each deposit address, by its number. */
  numbered: ReadonlyMap<string, string>;
  /** Their contacts, by address. */
  people: ReadonlyMap<string, string>;
  /** The wallet's contract and its spending account: money between them only moved. */
  own: { wallet: string | null; account: string | null };
  /** Where they paid to cash out. How the order stands is not known here, so the row says only what was sent. */
  cashedOutTo: ReadonlySet<string>;
  /** The orders in naira that this phone wrote down, by the payment that belongs to each. */
  orders: ReadonlyMap<string, KeptOrder>;
  /** The accounts of the money links that this wallet made, and of those it took. */
  links: { made: ReadonlySet<string>; taken: ReadonlySet<string> };
}
export const NO_NAMES: Names = { numbered: new Map(), people: new Map(), own: { wallet: null, account: null }, cashedOutTo: new Set(), orders: new Map(), links: { made: new Set(), taken: new Set() } };

/** The filters of the Activity page. A swap and a move between one's own places are under "All". */
export type Kind = 'Sent' | 'Received' | 'DeFi' | 'Swap' | 'Moved';

export interface Said {
  kind: Kind;
  /** "Kemi paid you", "Sent to Ada", "Put into Yield". */
  name: string;
  /** "Their own deposit address", "GAIH…ZNSR", "TestnetV2". */
  about: string;
  /** "+5", "−4.00". */
  sum: string;
  unit: string;
  /** Money that came in. */
  gain: boolean;
  /** What was given for it, or the other half of it: "25 XLM". */
  other?: { name: string; value: string };
  /** Somebody else's address, whole, when it is one. */
  who?: { label: 'To' | 'From'; address: string };
}

/** Stellar's own tap for test money. */
const FAUCET = 'GAIH3ULLFQ4DGSECF2AR555KZ4KNDGEKN4AFI4SU2M7B43MGK3QJZNSR';

type Tool = { tool: 'Yield' | 'Perps' | 'Other chains'; place: string };
const TOOLS: Record<VeilNetworkName, ReadonlyMap<string, Tool>> = {
  testnet: new Map<string, Tool>([
    ...[...BLEND_LENDING_POOLS_TESTNET, DEFINDEX_USDC_VAULT_TESTNET].map(({ id, name }): [string, Tool] => [id, { tool: 'Yield', place: name }]),
    ...PERPS_MARKETS.map((market): [string, Tool] => [market.contract, { tool: 'Perps', place: pairOf(market) }]),
    [CCTP_STELLAR.testnet.forwarder, { tool: 'Other chains', place: 'From another chain' }],
  ]),
  mainnet: new Map<string, Tool>([
    ...[BLEND_FIXED_V21, BLEND_FIXED_V2].map(({ id, name }): [string, Tool] => [id, { tool: 'Yield', place: name }]),
    [CCTP_STELLAR.mainnet.forwarder, { tool: 'Other chains', place: 'From another chain' }],
  ]),
};

/** Dollars and euros have their cents. */
const WITH_CENTS = /^(USD|EUR|GBP|NGN)/;
/** "10,000", "4.00", "0.0217": the feed's own rounding, with cents where people expect them. */
export function amountWords(amount: string, asset: string): string {
  if (!WITH_CENTS.test(asset) || !/^[\d,]+(\.\d)?$/.test(amount)) return amount;
  const [whole, rest = ''] = amount.split('.');
  return `${whole}.${rest.padEnd(2, '0')}`;
}

const short = (address: string): string => (address.length > 12 ? `${address.slice(0, 4)}…${address.slice(-4)}` : address);

/** What Veil's fee was for: by the order that was paid with it, else by what the same transaction did. */
function feeAbout(tx: TxRecord, names: Names, order: KeptOrder | undefined): string {
  if (order) return feeForWords(order);
  if (tx.feeFor === 'swap') return 'For the swap';
  if (!tx.feeFor) return '';
  return names.cashedOutTo.has(tx.feeFor.to) ? 'For the cash-out' : 'For a payment';
}

/** Something bought from Services: "Airtime", "MTN, 0803 512 4471". */
function boughtWords(order: Extract<KeptOrder, { category: unknown }>): Pick<Said, 'name' | 'about'> {
  const { category, provider, identifier } = order;
  const phone = category === 'airtime' || category === 'data';
  return { name: BILL_TITLES[category] ?? 'Bill', about: [provider && nameOfNetwork(provider), phone ? localPhone(identifier) : identifier].filter(Boolean).join(', ') };
}

const isAddress = (text: string) => /^[GCMW][A-Z2-7]{55,68}$/.test(text);

/**
 * `known`: the name that Veil's directory gives for the other side, when it was looked up.
 * `of`: the coin whose own page this stands on. Of two sums, that coin's is told.
 */
export function saysOf(tx: TxRecord, names: Names, network: VeilNetworkName, known?: string | null, of?: string): Said {
  const { counterparty, asset } = tx;
  const received = tx.type === 'received';
  const dust = isDustRecord(tx);
  const amount = dust ? DUST_AMOUNT_LABEL : amountWords(tx.amount, asset);
  const sum = dust ? amount : `${received ? '+' : '−'}${amount}`;
  const base = { sum, unit: asset, gain: received };
  const second = tx.destAmount && tx.destAsset ? { amount: amountWords(tx.destAmount, tx.destAsset), asset: tx.destAsset } : null;

  if (tx.pool) {
    // The row has the dollars, when one of the two is dollars. Opened, it has both.
    const first = { amount, asset };
    const theOther = second && (of ? of === second.asset && of !== asset : WITH_CENTS.test(second.asset) && !WITH_CENTS.test(asset));
    const [shown, other] = theOther ? [second, first] : [first, second];
    return {
      kind: 'DeFi',
      name: tx.pool === 'in' ? 'Put into a pool' : 'Took out of a pool',
      about: second ? `${asset} and ${second.asset}` : asset,
      sum: `${received ? '+' : '−'}${shown.amount}`,
      unit: shown.asset,
      gain: received,
      ...(other && { other: { name: 'And', value: `${other.amount} ${other.asset}` } }),
    };
  }
  if (tx.type === 'swapped') {
    const paid = `${amount} ${asset}`;
    if (!second) return { kind: 'Swap', name: 'Swapped', about: paid, sum: `−${amount}`, unit: asset, gain: false };
    if (of === asset) return { kind: 'Swap', name: 'Swapped', about: `${asset} to ${second.asset}`, sum: `−${amount}`, unit: asset, gain: false, other: { name: 'You got', value: `${second.amount} ${second.asset}` } };
    return { kind: 'Swap', name: 'Swapped', about: `${asset} to ${second.asset}`, sum: `+${second.amount}`, unit: second.asset, gain: true, other: { name: 'You gave', value: paid } };
  }

  const tool = TOOLS[network].get(counterparty);
  if (tool) {
    const name = tool.tool === 'Other chains' ? 'Brought in' : `${received ? 'Took out of' : 'Put into'} ${tool.tool}`;
    return { kind: 'DeFi', name, about: tool.place, ...base };
  }

  const order = tx.hash ? names.orders.get(tx.hash) : undefined;
  if (isVeilFee(tx)) return { kind: 'Sent', name: 'Veil’s fee', about: feeAbout(tx, names, order), ...base };

  const { wallet, account } = names.own;
  if (counterparty === wallet || counterparty === account) {
    return { kind: 'Moved', name: 'Moved', about: counterparty === account ? 'To your spending account' : 'To your wallet’s own address', sum: amount, unit: asset, gain: false };
  }
  // XLM that went or came with a coin, in the same transaction.
  const beside = second && { other: { name: 'And', value: `${second.amount} ${second.asset}` } };
  if (names.links.made.has(counterparty)) return { kind: received ? 'Received' : 'Sent', name: received ? 'Money link taken back' : 'Money link', about: received ? 'It came back to you' : 'To whoever opens it', ...base, ...beside };
  if (received && names.links.taken.has(counterparty)) return { kind: 'Received', name: 'From a money link', about: 'You opened it', ...base, ...beside };
  const who = isAddress(counterparty) ? { label: received ? ('From' as const) : ('To' as const), address: counterparty } : undefined;
  if (received) {
    if (order && !isBill(order) && order.kind === 'buy') return { kind: 'Received', name: 'Bought with naira', about: 'By bank transfer', ...base };
    const label = tx.numbered ? names.numbered.get(tx.numbered) : undefined;
    if (label) return { kind: 'Received', name: `${label} paid you`, about: 'Their own deposit address', ...base, who };
    const person = names.people.get(counterparty) ?? known;
    if (person) return { kind: 'Received', name: `${person} paid you`, about: short(counterparty), ...base, who };
    if (network === 'testnet' && counterparty === FAUCET) return { kind: 'Received', name: 'Received', about: 'From the test faucet', ...base };
    return { kind: 'Received', name: 'Received', about: who ? `From ${short(counterparty)}` : '', ...base, ...beside, who };
  }
  if (order && isBill(order)) return { kind: 'Sent', ...boughtWords(order), ...base };
  if (order || names.cashedOutTo.has(counterparty)) return { kind: 'Sent', name: 'Sent to cash out', about: order && !isBill(order) && order.bankName ? `To ${order.bankName}` : 'For a bank account', ...base };
  const person = names.people.get(counterparty) ?? known;
  if (counterparty === SOROSWAP_ROUTER_TESTNET) return { kind: 'Swap', name: 'Swapped', about: asset, ...base };
  return { kind: 'Sent', name: person ? `Sent to ${person}` : 'Sent', about: who ? `${person ? '' : 'To '}${short(counterparty)}` : '', ...base, ...beside, who };
}

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
const timeOf = (date: Date) => date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

/** "Today", "Yesterday", "21 December", and the year when it is another one. */
export function dayWords(seconds: number, now = new Date()): string {
  const date = new Date(seconds * 1000);
  if (sameDay(date, now)) return 'Today';
  const before = new Date(now);
  before.setDate(now.getDate() - 1);
  if (sameDay(date, before)) return 'Yesterday';
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', ...(date.getFullYear() !== now.getFullYear() && { year: 'numeric' }) });
}
/** "5:06 PM". Where no heading names the day, `withDay` does: "21 Dec". */
export function whenWords(seconds: number, withDay = false, now = new Date()): string {
  if (!seconds) return '';
  const date = new Date(seconds * 1000);
  if (!withDay || sameDay(date, now)) return timeOf(date);
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(date.getFullYear() !== now.getFullYear() && { year: 'numeric' }) });
}
/** "24 December 2026, 5:06 PM", for the payment opened. */
export const wholeTime = (seconds: number): string => {
  const date = new Date(seconds * 1000);
  return `${date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}, ${timeOf(date)}`;
};

/** The rows under each day, newest day first. */
export function byDay<T>(rows: readonly T[], secondsOf: (row: T) => number, now = new Date()): { day: string; rows: T[] }[] {
  const days: { day: string; rows: T[] }[] = [];
  for (const row of rows) {
    const day = dayWords(secondsOf(row), now);
    const last = days[days.length - 1];
    if (last?.day === day) last.rows.push(row);
    else days.push({ day, rows: [row] });
  }
  return days;
}
