/**
 * The network's fee in words, for who is about to sign. The figures hold for what Stellar's
 * mainnet asked for each step (lib/__tests__/feeSaid.test.ts). "Never" is the limit of
 * `checkFee` (shared/lib/fees.ts): the test network has none, so there it is not said.
 */
import { getNetworkName } from './network';

const never = (before: string): string => (getNetworkName() === 'mainnet' ? `${before}never more than 0.5 XLM` : '');

/** A payment out of the wallet to an account. */
export const USUAL_FEE = 'Usually less than 0.02 XLM';

/** The rest of it, for a payment that may be the wallet's first: that one makes the wallet too. */
export const firstFee = (it = 'The network fee'): string => `${it} is about 0.1 XLM more the first time you use this wallet${never(', and ')}.`;

/**
 * One payment by contract, whose steps are known. A contract that never had the coin costs more to pay.
 * `first` is null when the network did not say whether it makes the wallet.
 */
export function feeSaid({ first, toContract }: { first: boolean | null; toContract: boolean }): string {
  const usual = toContract ? 'Usually less than 0.06 XLM' : USUAL_FEE;
  const what = first ? `About ${toContract ? 0.15 : 0.1} XLM this first time` : first === null ? `${usual}, about 0.1 more the first time you use this wallet` : usual;
  return `${what}${never(', ')}`;
}
