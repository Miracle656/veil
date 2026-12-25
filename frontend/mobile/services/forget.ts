/**
 * What the DeFi features keep of a wallet, forgotten when it is reset: its deposit
 * addresses and what came in to them, what it paid to others' a moment ago, and
 * transfers from other chains. Of the network the app is on, and of no other. A
 * transaction that is not confirmed yet stays noted for its account.
 */
import { forgetBlendDeposits } from '../shared/lib/blendDeposits';
import { forgetDeposits } from '../shared/lib/depositsKept';
import { forgetDepositsPaid } from '../shared/lib/depositsPaid';
import { forgetAllUnfinished } from '../shared/lib/unfinishedTransfers';
import { forgetReads } from './lastRead';

/** Never throws: a reset goes on without it. */
export function forgetDefiNotes(): void {
  for (const forget of [forgetDeposits, forgetDepositsPaid, forgetAllUnfinished, forgetBlendDeposits, forgetReads]) {
    try {
      forget();
    } catch (error) {
      console.warn('[services] could not forget a note', error);
    }
  }
}
