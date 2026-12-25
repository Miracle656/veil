/**
 * Where an answer of the assistant leads. It never does anything itself: it names a
 * screen or a swap, the app shows one button, and the person does it there. Every
 * address here comes from this app, never from the answer.
 */
import type { Href } from 'expo-router';

import type { AgentReply } from '../../lib/agentClient';
import { routeForScreen, SCREEN_NOT_IN_APP } from '../../lib/assistantScreens';
import { getAssetIssuer } from '../../lib/assets';
import type { Contact } from '../../hooks/useContacts';
import type { VeilNetworkName } from '../../lib/network';

/** One button under an answer, or a sentence in its place. */
export type HandOff = { label: string; to: Href; cashOut?: { amountNGN: number; rate: number } } | { instead: string };

/** "Send 5 XLM to Ada", as it was typed: how much, of what, and to whom. */
export function readSend(asked: string, contacts: readonly Contact[]): { amount?: string; code?: string; to?: Contact } {
  const said = /\b(?:send|pay)\s+(?:(\d+(?:\.\d{1,7})?)\s*([a-z]{2,12})?)?(?:.*?\bto\s+(.+?))?[.!?]?\s*$/i.exec(asked.trim());
  if (!said) return {};
  const [, amount, code, name] = said;
  const wanted = name?.trim().toLowerCase();
  const to = wanted ? contacts.find((one) => one.name.trim().toLowerCase() === wanted || one.address.toLowerCase() === wanted) : undefined;
  return { ...(amount && Number(amount) > 0 && { amount }), ...(code && !/^to$/i.test(code) && { code: code.toUpperCase() }), ...(to && { to }) };
}

const naira = (amount: number): string => `₦${amount.toLocaleString('en-NG', { maximumFractionDigits: 0 })}`;

/** What stands under an answer. Null: only its words. */
export function handOff(reply: AgentReply, { asked, contacts, network }: { asked: string; contacts: readonly Contact[]; network: VeilNetworkName }): HandOff | null {
  if (reply.pendingTxXdr) return null;
  if (reply.swapIntent) {
    const { from, to, amount } = reply.swapIntent;
    return { label: `Open Swap: ${amount ? `${amount} ` : ''}${from} to ${to}`, to: { pathname: '/swap', params: { from, to, ...(amount && { amount }) } } as Href };
  }
  if (reply.cashOutIntent) {
    if (network !== 'mainnet') return { instead: 'Cash out works with real money only.' };
    return { label: `Open Cash out: ${naira(reply.cashOutIntent.amountNGN)}`, to: '/cash-out' as Href, cashOut: reply.cashOutIntent };
  }
  if (reply.investIntent) {
    const { code } = reply.investIntent;
    if (code === 'USDC' || code === 'XLM') return { label: 'Open Yield', to: '/dashboard?tool=yield' as Href };
    return { label: 'Look at the prices', to: '/explore' as Href };
  }
  if (!reply.screenIntent) return null;
  const { screen, title } = reply.screenIntent;
  const route = routeForScreen(screen);
  if (!route) return { instead: SCREEN_NOT_IN_APP };
  if (screen !== 'send') return { label: `Open ${title}`, to: route as Href };
  const { amount, code, to } = readSend(asked, contacts);
  const issuer = code && code !== 'XLM' ? getAssetIssuer(code, network) : null;
  // An asset the app does not know by its name is chosen there.
  const known = !code || code === 'XLM' || !!issuer;
  const params = { ...(amount && known && { amount }), ...(code && known && { asset: code }), ...(issuer && { issuer }), ...(to && { to: to.address }) };
  return {
    label: `Open Send${amount && known ? `: ${amount}${code ? ` ${code}` : ''}` : ''}${to ? ` to ${to.name}` : ''}`,
    to: (Object.keys(params).length ? { pathname: route, params } : route) as Href,
  };
}

/** The assistant has read-only eyes on the real network. On the test network it can prepare, and not look. */
export const EXAMPLES: Record<VeilNetworkName, (friend: string) => readonly string[]> = {
  testnet: (friend) => ['Swap 10 XLM to USDC', `Send 5 XLM to ${friend}`, 'What is XLM worth now?'],
  mainnet: (friend) => ['Swap 10 XLM to USDC', `Send 5 XLM to ${friend}`, 'What did I spend this week?'],
};
export const NOT_SEEN_ON_TESTNET = 'It cannot see your test money or what you spent of it.';
/** A payment it builds is for the real network, so on the test network there is nothing to approve. */
export const NOT_BUILT_ON_TESTNET = 'The agent builds payments with real money only. On the test network, send it yourself.';
