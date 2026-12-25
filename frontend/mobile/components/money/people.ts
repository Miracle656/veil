/** The people of "Who paid?" in words: how each of them stands, and which one is open. */
import type { DepositsNow } from '../../services/deposits';
import { sum, sums, whenInWords } from './words';

export type One = DepositsNow['addresses'][number];

/** All that was asked for is there. An address that asks for no sum is paid once anything came in. */
export const hasPaid = ({ address, cameIn }: One): boolean => cameIn.state === 'paid' || cameIn.state === 'over' || (address.amount === null && cameIn.deposits.length > 0);

/** On the strip. */
export function standing(one: One): string {
  const { address: { asset, amount }, cameIn } = one;
  if (hasPaid(one)) return cameIn.state === 'over' ? 'Paid more than asked' : amount === null ? `Paid ${sums(cameIn.totals)}` : `Paid ${sum(amount, asset!)}`;
  if (cameIn.state === 'part') return 'Part paid';
  return amount === null || !asset ? 'Waiting' : `Waiting for ${sum(amount, asset)}`;
}

/** Under the figure of one who paid. */
export function receipt(one: One): string {
  const { address: { asset, amount }, cameIn } = one;
  const last = cameIn.deposits.at(-1);
  const at = last ? whenInWords(Date.parse(last.at)) : '';
  const ready = `${at ? `came in ${at}, and it is` : 'is'} ready to spend.`;
  if (amount === null || !asset) return `It ${ready}`;
  if (cameIn.state === 'over') return `You asked for ${sum(amount, asset)}. The last of it ${ready}`;
  return `All you asked for. It ${ready}`;
}

/** For one who has paid a part of it. */
export function stillToCome({ address: { asset, amount }, cameIn }: One): string | null {
  if (cameIn.state !== 'part' || !asset || amount === null) return null;
  const came = cameIn.totals[asset] ?? 0n;
  return `${sum(came, asset)} came in, ${sum(amount - came, asset)} still to come.`;
}

/** "2 of 4 paid". */
export const count = (all: One[]): string | undefined => (all.length ? `${all.filter(hasPaid).length} of ${all.length} paid` : undefined);

/** The newest who paid, or else the newest who was asked. `all` is newest first. */
export function firstOpen(all: One[]): string | null {
  const paid = all.filter(hasPaid).map((one) => ({ id: one.address.id, at: Date.parse(one.cameIn.deposits.at(-1)?.at ?? '') || 0 }));
  paid.sort((a, b) => b.at - a.at);
  return paid[0]?.id ?? all[0]?.address.id ?? null;
}

/** "Ada's", and "James'" without another s. */
export const whose = (name: string): string => (/s$/i.test(name) ? `${name}’` : `${name}’s`);
