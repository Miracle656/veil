/**
 * How orders in naira are written: sums, numbers, networks, and how an order stands.
 * One place, for the pages, for Activity and for its receipts.
 */
import type { PersistedBillOrder } from './billOrders';
import { plainOrderStatus } from '../shared/lib/nairaOrderState';
import { timeIsOver, type PersistedNairaOrder } from './nairaOrders';

export { plainOrderStatus };

/** ₦5,000, and ₦5,000.50 only when there are kobo. */
export const naira = (n: number): string => `₦${n.toLocaleString('en-NG', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })}`;

/** 0803 512 4471: a number that can be compared with the one on paper. */
export const localPhone = (digits: string): string => (/^\d{11}$/.test(digits) ? `${digits.slice(0, 4)} ${digits.slice(4, 7)} ${digits.slice(7)}` : digits);

const NETWORK_NAMES: Record<string, string | undefined> = { MTN: 'MTN', AIRTEL: 'Airtel', GLO: 'Glo', '9MOBILE': '9mobile' };
/** The mobile network, as it writes itself. */
export const nameOfNetwork = (provider: string): string => NETWORK_NAMES[provider.toUpperCase()] ?? provider;

/** "0.10 USDC": a fee with two places, rounded up, so that never less is shown than is taken. */
export function feeWords(amount: string | number, code: string): string {
  return `${(Math.ceil(Number(amount) * 100 - 1e-6) / 100).toFixed(2)} ${code.toUpperCase()}`;
}

/**
 * How an order that this phone wrote down stands, in a word or two. The time of one that
 * nobody paid is known here, also while the server still waits.
 */
export const orderInWords = (order: KeptOrder): ReturnType<typeof plainOrderStatus> =>
  isBill(order) ? plainOrderStatus(order.status, 'bill') : timeIsOver(order) ? { label: 'Expired', tone: 'failed' } : plainOrderStatus(order.status, order.kind);

export const BILL_TITLES: Record<PersistedBillOrder['category'], string> = {
  airtime: 'Airtime',
  data: 'Data',
  electricity: 'Electricity',
  cabletv: 'Cable TV',
  betting: 'Betting',
};

/** An order this phone has written down: a cash-out, a purchase with naira, or something bought with crypto. */
export type KeptOrder = PersistedNairaOrder | PersistedBillOrder;
export const isBill = (order: KeptOrder): order is PersistedBillOrder => 'category' in order;

/** "For the cash-out": what a fee went with. */
export function feeForWords(order: KeptOrder): string {
  if (!isBill(order)) return order.kind === 'cashout' ? 'For the cash-out' : 'For the purchase';
  const title = BILL_TITLES[order.category] ?? 'Bill';
  return `For the ${order.category === 'cabletv' ? 'cable TV' : title.toLowerCase()}`;
}

export interface Fact {
  name: string;
  value: string;
  /** A sum: covered while the eye is closed. */
  sum?: boolean;
}

/** What a receipt says of an order beside the crypto: how it stands, the naira, and for whom. */
export function orderFacts(order: KeptOrder): Fact[] {
  const facts: (Fact | false | undefined)[] = isBill(order)
    ? [
        { name: 'How it stands', value: orderInWords(order).label },
        { name: BILL_TITLES[order.category] ?? 'Bill', value: naira(order.amount), sum: true },
        order.category === 'airtime' || order.category === 'data' ? { name: 'Number', value: localPhone(order.identifier) } : { name: 'For', value: order.identifier },
        !!order.provider && { name: order.category === 'airtime' || order.category === 'data' ? 'Network' : 'Company', value: nameOfNetwork(order.provider) },
      ]
    : [
        { name: 'How it stands', value: orderInWords(order).label },
        { name: order.kind === 'buy' ? 'You paid' : 'Naira', value: naira(order.amountNGN), sum: true },
        !!order.bankName && { name: 'Bank', value: order.bankName },
        !!order.accountName && { name: 'Name', value: order.accountName },
      ];
  return facts.filter((one): one is Fact => !!one && !!one.value);
}
