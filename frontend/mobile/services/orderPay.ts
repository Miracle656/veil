/**
 * Paying an order for naira: airtime, and cash out. What is sent is written down just
 * before, with the order it pays, so that a lost answer or a closed app never offers
 * the same payment again. Only when the network says that it did not go through may it
 * be paid once more.
 */
import { NotEnoughToSend, previewSpendFee, spendAsset } from '../lib/spendAsset';
import type { DeployFn } from '../lib/deployWallet';
import type { PlatformFee } from '../lib/platformFee';
import { isHorizonNotFound } from '../shared/lib/horizonError';
import { LOOK_LIMIT_MS, UnconfirmedTransactionError, withTimeLimit } from '../shared/lib/txUnconfirmed';
import { Horizon } from '@stellar/stellar-sdk';
import { onItsNetwork } from './act';
import { ready, spendingAccount, type VeilNetworkName } from './read';
import { forgetTrade, keepTrade, sentTrade, tradeOutcome } from './unconfirmed';

export { NotEnoughToSend, previewSpendFee };

export type OrderKind = 'airtime' | 'cashout';

export type OrderPayment =
  | { is: 'nothing' }
  /** Nobody knows yet: ask again in a few seconds, and offer no other payment until then. */
  | { is: 'not-yet'; orderId: string; hash: string; fee?: string }
  /** Write it down with the order, then say so with orderNoted: until then it is told again. */
  | { is: 'went-through'; orderId: string; hash: string; fee?: string }
  | { is: 'did-not'; orderId: string; hash: string; fee?: string };

export const ORDER_IN_DOUBT = 'A payment you made a moment ago is not confirmed yet, so nothing more was paid. Wait until Veil knows what became of it.';

export const TOO_LATE = 'The time of this order ran out, so nothing was sent.';

/** What became of the last order of this kind that was paid and not confirmed. For a Veil name (services/takeName.ts) its number is the name. */
export async function settleOrder(kind: OrderKind | 'name'): Promise<OrderPayment> {
  const { name } = await ready();
  const account = await spendingAccount();
  const sent = account ? sentTrade(name, account, kind) : null;
  if (!account || !sent) return { is: 'nothing' };
  const { what: orderId, hash, fee } = sent;
  const paid = { orderId, hash, ...(fee && { fee }) };
  const became = await tradeOutcome(name, sent);
  if (!became) return { is: 'not-yet', ...paid };
  if (became === 'did-not') forgetTrade(name, account, hash, kind);
  return { is: became, ...paid };
}

/** The order has its payment written down now, so this one is let go of. */
export async function orderNoted(kind: OrderKind | 'name', hash: string): Promise<void> {
  const { name } = await ready();
  const account = await spendingAccount();
  if (account) forgetTrade(name, account, hash, kind);
}

/**
 * Pays an order, once. 'not-yet' is a payment that was sent and that nobody confirmed:
 * go on with settleOrder. Throws when nothing was paid (lib/spendAsset.ts says why).
 */
export async function payOrder(order: {
  kind: OrderKind;
  orderId: string;
  network: VeilNetworkName;
  to: string;
  amount: string;
  asset?: { code: string; issuer: string };
  deploy: DeployFn;
  /** The last moment it may be sent (Unix ms). It is looked at once more just before the payment is sent. */
  before?: number;
  /** The Veil fee that was shown beside the button: it is signed, and no other. */
  veilFee: PlatformFee | null;
}): Promise<{ is: 'went-through' | 'not-yet'; hash: string; /** The Veil fee that was signed, in whole units. */ fee?: string }> {
  const { kind, orderId, network, before: last, ...payment } = order;
  return onItsNetwork(network, async () => {
    const before = await settleOrder(kind);
    if (before.is === 'not-yet') throw new Error(ORDER_IN_DOUBT);
    // This very order was paid already.
    if (before.is === 'went-through' && before.orderId === orderId) return { is: 'went-through', hash: before.hash, ...(before.fee && { fee: before.fee }) };
    const account = await spendingAccount();
    if (!account) throw new Error('This device has no spending key.');
    let hash: string | null = null;
    let signed: { fee?: string } = {};
    try {
      const paid = await spendAsset({
        ...payment,
        onSending: ({ hash: it, until, fee }) => {
          if (last !== undefined && Date.now() > last) throw new Error(TOO_LATE);
          signed = fee ? { fee: fee.amount } : {};
          keepTrade(network, account, { hash: it, until, what: orderId, ...signed }, kind);
          hash = it;
        },
      });
      return { is: 'went-through', hash: paid, ...signed };
    } catch (error) {
      if (!hash) throw error;
      if (error instanceof UnconfirmedTransactionError) return { is: 'not-yet', hash, ...signed };
      forgetTrade(network, account, hash, kind);
      throw error;
    }
  });
}

type Paid = { type: string; from?: string; to?: string; transaction_hash: string; created_at: string; transaction_successful?: boolean; asset_balance_changes?: { from?: string; to?: string }[] };

/**
 * The payment that one of `mine` made to an order's address since `since` (Unix ms),
 * from the ledger; null when there is none. For an order that was paid before the app
 * wrote payments down. Rejects when the ledger did not answer: then nobody knows.
 */
export async function paidOnLedger(to: string, mine: string[], since: number): Promise<string | null> {
  const { horizonUrl } = await ready();
  let page;
  try {
    page = await withTimeLimit(new Horizon.Server(horizonUrl).payments().forAccount(to).order('desc').limit(100).call(), LOOK_LIMIT_MS);
  } catch (error) {
    if (isHorizonNotFound(error)) return null;
    throw error;
  }
  const from = (who?: string) => !!who && mine.includes(who);
  // The clocks of two machines can differ by a little.
  const recent = (page.records as unknown as Paid[]).filter((one) => new Date(one.created_at).getTime() >= since - 120_000 && one.transaction_successful !== false);
  return recent.find((one) => (from(one.from) && one.to === to) || one.asset_balance_changes?.some((change) => from(change.from) && change.to === to))?.transaction_hash ?? null;
}
