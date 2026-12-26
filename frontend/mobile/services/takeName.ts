/**
 * Taking a Veil name, once. What is sent is written down just before, as for an order in
 * naira (services/orderPay.ts), so that a lost answer or a closed app never offers to pay
 * for a second name while nobody knows what became of the first.
 */
import { registerName } from '../lib/names';
import { UnconfirmedTransactionError } from '../shared/lib/txUnconfirmed';
import { settleOrder } from './orderPay';
import { ready, spendingAccount } from './read';
import { forgetTrade, keepTrade } from './unconfirmed';

export const NAME_IN_DOUBT = 'A name you took a moment ago is not confirmed yet, so nothing more was paid. Wait until Veil knows what became of it.';

/** 'not-yet': it was sent and nobody confirmed it. Go on with settleOrder('name'). Throws when nothing was paid. */
export async function takeName(wallet: string, name: string, years: number): Promise<{ is: 'went-through' | 'not-yet'; hash: string }> {
  const { name: network } = await ready();
  const account = await spendingAccount();
  if (!account) throw new Error('This phone has no spending account, so nothing can be paid from here.');
  if ((await settleOrder('name')).is === 'not-yet') throw new Error(NAME_IN_DOUBT);
  let hash: string | null = null;
  try {
    const took = await registerName(wallet, name, years, ({ hash: it, until }) => {
      keepTrade(network, account, { hash: it, until, what: name }, 'name');
      hash = it;
    });
    forgetTrade(network, account, took, 'name');
    return { is: 'went-through', hash: took };
  } catch (error) {
    if (!hash) throw error;
    if (error instanceof UnconfirmedTransactionError) return { is: 'not-yet', hash };
    forgetTrade(network, account, hash, 'name');
    throw error;
  }
}
