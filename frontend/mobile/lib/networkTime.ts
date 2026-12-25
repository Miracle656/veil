import type { Horizon, Transaction, TransactionBuilder } from '@stellar/stellar-sdk';

import { applyTxDeadline } from '../shared/lib/txValidity';

const WAIT_MS = 2_500;

/**
 * The time in Unix seconds by the network's own clock, or by this phone's when the
 * network does not say. A phone's clock can be wrong by minutes, or by a day. Horizon
 * is known by the answers it gave before, so ask it something first.
 */
export async function networkNow(server: Pick<Horizon.Server, 'fetchTimebounds'>): Promise<number> {
  const mine = Math.floor(Date.now() / 1000);
  try {
    const bounds = await Promise.race([server.fetchTimebounds(0), new Promise<null>((resolve) => setTimeout(() => resolve(null), WAIT_MS))]);
    const theirs = Number(bounds?.maxTime);
    return Number.isFinite(theirs) && theirs > 0 ? theirs : mine;
  } catch {
    return mine;
  }
}

/** Builds `builder`, with a last moment by the network's own clock. Set last, so that nothing waited for before eats into it. */
export async function buildInTime(builder: TransactionBuilder, server: Pick<Horizon.Server, 'fetchTimebounds'>): Promise<Transaction> {
  await applyTxDeadline(builder, server);
  return builder.build();
}
