/**
 * Agent limits, for the screens. A test wallet is made for the visit, owned by the
 * passkey on this phone. The agent gets a key of its own, which the wallet lets
 * spend up to a limit a day, and only at the shops on a list. Testnet only. Nothing
 * is kept: when the app closes, the wallet and the key are gone.
 *
 * The agent's key never leaves the phone. Veil's assistant, on the server, says what
 * it would like to buy, and the phone buys it with that key, or the wallet refuses.
 */
import { Account, Address, BASE_FEE, Keypair, Operation, TransactionBuilder, nativeToScVal, rpc, type xdr } from '@stellar/stellar-sdk';

import { VEIL_SERVER, fetch } from '../shared/lib/onPhone';
import { hearPasskey } from '../shared/lib/passkeyAuth';
import { rpcOptions } from '../shared/lib/rpcOptions';
import { simulateRead } from '../shared/lib/sorobanRead';
import {
  AGENT_PAYMENT_XLM,
  ASSISTANT_PATH,
  ASSISTANT_QUESTION_CHARS,
  DEFAULT_LIMIT_XLM,
  MAX_LIMIT_XLM,
  agentAddsToList,
  agentBuys,
  agentPays,
  askAssistant,
  buyOutcome,
  changeList as change,
  checkNewRecipient,
  grantAgentKey,
  makeShops,
  parseLimit,
  snapshot,
  takeKeyAway,
  type AssistantStep,
  type Refusal,
  type Shop,
} from '../shared/lib/v2/agentLimits';
import { V2_TESTNET } from '../shared/lib/v2/config';
import { walletPasskey } from '../shared/lib/v2/passkey';
import { submitThrough, type Receipt } from '../shared/lib/v2/submit';
import { FUND_XLM, PASSPHRASE, createMainAccount, ownerSigner, startSession, stroops, type Session } from '../shared/lib/v2/test';
import { endOf, linkTo, onItsNetwork, type Doing, type Ended } from './act';
import { closed, mustBeOpen } from './open';
import { reading, ready } from './read';
import { NO_ANSWER, say } from './say';

export { AGENT_PAYMENT_XLM, ASSISTANT_QUESTION_CHARS, DEFAULT_LIMIT_XLM, FUND_XLM, MAX_LIMIT_XLM, checkNewRecipient, parseLimit };
export type { AssistantStep, Refusal, Shop };

/** One visit: hold it in the screen's state. It lives in memory alone. */
export interface Visit {
  /** Not for a screen. */
  session: Session;
  /** The test wallet, C…. */
  wallet: string;
  shops: Shop[];
  /** Whether Veil pays the fees. When not, buying is off and paying still works. */
  veilPays: boolean;
  key: { limitXlm: number; removed: boolean } | null;
}

/** The wallet said no to something the agent tried. That is the point of it, not an error. */
export interface WalletRefused {
  is: 'wallet-refused';
  refusal: Refusal;
  message: string;
}

export type AgentEnded<T = undefined> = Ended<T> | WalletRefused;
export type AgentTold<T = undefined> = (doing: Doing<T> | WalletRefused) => void;

/** Which contract said no, and with what number: to look up, for whoever wants to. */
export interface Proof {
  who: string;
  contract: string;
  code: number;
  name: string;
}

/** The contract behind a refusal. It answers before anything is sent, so there is no transaction to show. */
export function proofOf(visit: Visit, refusal: Refusal): Proof {
  switch (refusal) {
    case 'not-listed':
      return { who: 'The list of shops', contract: V2_TESTNET.recipientAllowlistPolicy, code: 4203, name: 'RecipientNotAllowed' };
    case 'over-limit':
      return { who: 'The daily limit', contract: V2_TESTNET.spendingLimitPolicy, code: 3221, name: 'SpendingLimitExceeded' };
    case 'wrong-key':
      return { who: 'The wallet', contract: visit.wallet, code: 3002, name: 'UnvalidatedContext' };
    case 'no-key':
      return { who: 'The wallet', contract: visit.wallet, code: 3000, name: 'ContextRuleNotFound' };
  }
}

const REFUSED: Readonly<Record<Refusal, string>> = {
  'not-listed': 'The wallet refused: this shop is not on the agent’s list.',
  'over-limit': 'The wallet refused: this would pass the agent’s limit for the day.',
  'wrong-key': 'The wallet refused: the agent’s key may not do this.',
  'no-key': 'The wallet refused: the agent has no key any more.',
};

/** Why agent limits cannot be used here, or null: the network, or a wallet on this phone without a passkey. */
export async function agentClosed(): Promise<string | null> {
  const why = closed('agent', (await ready()).name);
  if (why) return why;
  return (await walletPasskey()) ? null : 'Agent limits need a wallet with a passkey on this phone.';
}

/** Whether a visit still belongs to the wallet on this phone. After another wallet was made here, it does not. */
export async function isStillMine(visit: Visit): Promise<boolean> {
  const passkey = await walletPasskey();
  const its = visit.session.passkey.credentialId;
  return !!passkey && passkey.credentialId.length === its.length && passkey.credentialId.every((byte, i) => byte === its[i]);
}

/** Whether Veil's assistant is there to be asked. */
export async function assistantIsReady(): Promise<boolean> {
  try {
    const answer = (await (await fetch(ASSISTANT_PATH)).json()) as { ready?: unknown };
    return answer.ready === true;
  } catch {
    return false;
  }
}

type Worked<T> = { hash: string | null; value: T } | { refusal: Refusal };
let busy = false;

/** Runs one thing at a time on testnet, and tells each step. Never throws. */
async function run<T>(told: AgentTold<T>, work: (sendingNow: () => void) => Promise<Worked<T>>): Promise<AgentEnded<T>> {
  let sending = false;
  let ended: AgentEnded<T>;
  told({ is: 'checking' });
  if (busy) {
    ended = { is: 'refused', message: 'One thing at a time. Wait for the last one to end.' };
    told(ended);
    return ended;
  }
  busy = true;
  const sendingNow = () => {
    sending = true;
    told({ is: 'sending' });
  };
  const stop = hearPasskey((is) => (is === 'approved' ? sendingNow() : told({ is: 'passkey' })));
  try {
    const worked = await onItsNetwork('testnet', async () => {
      mustBeOpen('agent', 'testnet');
      return work(sendingNow);
    });
    ended = 'refusal' in worked
      ? { is: 'wallet-refused', refusal: worked.refusal, message: REFUSED[worked.refusal] }
      : { is: 'sent', network: 'testnet', hash: worked.hash, link: linkTo('testnet', worked.hash), value: worked.value };
  } catch (error) {
    ended = endOf(error, 'testnet');
    // Veil's server sends for the wallet, so an answer that got lost says nothing of what was sent.
    if (ended.is === 'refused' && ((sending && ended.message === NO_ANSWER) || /may still have gone through/.test(ended.message))) {
      ended = { is: 'unknown', network: 'testnet', hash: null, link: null, until: null, message: 'There was no answer, so it may have gone through. Look at the wallet before you try again.' };
    }
  } finally {
    stop();
    busy = false;
  }
  told(ended);
  return ended;
}

const sentBy = (receipt: Receipt) => ({ hash: receipt.hash, value: undefined });

/**
 * Makes the test wallet, sends it test XLM and opens three shops. One passkey
 * prompt, and about half a minute. When a phone network is shared by many people,
 * Veil's server can refuse to pay for another wallet for an hour, and says so.
 */
export function startVisit(told: AgentTold<Visit>): Promise<AgentEnded<Visit>> {
  return run<Visit>(told, async () => {
    const passkey = await walletPasskey();
    if (!passkey) throw new Error('Agent limits need a wallet with a passkey on this phone.');
    const session = await startSession(passkey);
    const shops = await makeShops(session);
    const { address, deploy } = await createMainAccount(session);
    return { hash: deploy.hash, value: { session, wallet: address, shops, veilPays: session.relay !== null, key: null } };
  });
}

/** One prompt: gives the agent its key. The value is the visit with it: put that in the screen's state. */
export function giveKey(visit: Visit, args: { limit: string; recipients: string[] }, told: AgentTold<Visit>): Promise<AgentEnded<Visit>> {
  return run<Visit>(told, async () => {
    const limit = parseLimit(args.limit);
    if (!limit.ok) throw new Error(limit.reason);
    const { hash } = await grantAgentKey(visit.session, { limitXlm: limit.value, recipients: args.recipients });
    return { hash, value: { ...visit, key: { limitXlm: limit.value, removed: false } } };
  });
}

/** The wallet's own words for a key: the policy wants the whole rule back when its limit changes. */
async function ruleOf({ server }: Session, wallet: string, rule: number): Promise<xdr.ScVal> {
  const tx = new TransactionBuilder(new Account(Keypair.random().publicKey(), '0'), { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(Operation.invokeContractFunction({ contract: wallet, function: 'get_context_rule', args: [nativeToScVal(rule, { type: 'u32' })] }))
    .setTimeout(60)
    .build();
  const read = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(read) || !read.result) throw new Error('The agent’s key could not be read just now, so nothing was changed.');
  return read.result.retval;
}

/**
 * One prompt: another limit a day for the key that the agent has. What it spent
 * today still counts. Veil does not pay for this call, so the visit's test account does.
 */
export const changeLimit = (visit: Visit, typed: string, told: AgentTold<Visit>): Promise<AgentEnded<Visit>> =>
  run<Visit>(told, async () => {
    const limit = parseLimit(typed);
    if (!limit.ok) throw new Error(limit.reason);
    const { session, wallet, key } = visit;
    if (!key || key.removed || !session.allowance) throw new Error('The agent has no key, so there is no limit to change.');
    const args = [
      nativeToScVal(stroops(limit.value), { type: 'i128' }),
      await ruleOf(session, wallet, session.allowance.ruleId),
      Address.fromString(wallet).toScVal(),
    ];
    const call = { contract: V2_TESTNET.spendingLimitPolicy, fn: 'set_spending_limit', args };
    const { hash } = await submitThrough(session.server, PASSPHRASE, session.submitter, call, ownerSigner(session));
    return { hash, value: { ...visit, key: { ...key, limitXlm: limit.value } } };
  });

/** One prompt: puts an address on the agent's list, or takes it off. */
export const changeList = (visit: Visit, what: 'add' | 'remove', address: string, told: AgentTold): Promise<AgentEnded> =>
  run(told, async () => sentBy(await change(visit.session, what, address)));

/** One prompt: takes the key away, and the list with it. */
export const takeKey = (visit: Visit, told: AgentTold<Visit>): Promise<AgentEnded<Visit>> =>
  run<Visit>(told, async () => {
    const { hash } = await takeKeyAway(visit.session);
    return { hash, value: { ...visit, key: visit.key && { ...visit.key, removed: true } } };
  });

/** No prompt: the agent pays an address 1 XLM with its own key. */
export const agentPay = (visit: Visit, to: string, told: AgentTold): Promise<AgentEnded> =>
  run(told, async (sendingNow) => {
    sendingNow();
    const tried = await agentPays(visit.session, to);
    return tried.done ? sentBy(tried.receipt) : { refusal: tried.refusal };
  });

/** No prompt: the agent tries to put a shop on its own list. The wallet must refuse. */
export const agentAddsShop = (visit: Visit, address: string, told: AgentTold): Promise<AgentEnded> =>
  run(told, async (sendingNow) => {
    sendingNow();
    const tried = await agentAddsToList(visit.session, address);
    return tried.done ? sentBy(tried.receipt) : { refusal: tried.refusal };
  });

/** No prompt: the agent buys from a shop's paid address (x402). The value is what it bought, in the shop's words. */
export const agentBuy = (visit: Visit, shop: Shop, told: AgentTold<{ item: string }>): Promise<AgentEnded<{ item: string }>> =>
  run<{ item: string }>(told, async (sendingNow) => {
    sendingNow();
    const bought = await agentBuys(visit.session, shop, VEIL_SERVER);
    return bought.done ? { hash: bought.hash || null, value: { item: bought.item } } : { refusal: bought.refusal };
  });

/** What the assistant bought or was refused on the way to its answer. */
export type Bought = { shop: string } & ({ item: string; hash: string | null; link: string | null } | { refusal: Refusal; message: string } | { failed: string });

/** Asks Veil's assistant. It decides what to buy, and the phone buys it with the agent's key. The value is its answer in words. */
export const ask = (
  visit: Visit,
  question: string,
  heard: { step?: (step: AssistantStep) => void; bought?: (bought: Bought) => void },
  told: AgentTold<{ reply: string }>,
): Promise<AgentEnded<{ reply: string }>> =>
  run<{ reply: string }>(told, async (sendingNow) => {
    sendingNow();
    const buy = async (name: string) => {
      const shop = visit.shops.find((one) => one.name === name);
      if (!shop) throw new Error(`There is no shop called ${name} here.`);
      try {
        const bought = await agentBuys(visit.session, shop, VEIL_SERVER);
        heard.bought?.(
          bought.done
            ? { shop: name, item: bought.item, hash: bought.hash || null, link: linkTo('testnet', bought.hash || null) }
            : { shop: name, refusal: bought.refusal, message: REFUSED[bought.refusal] },
        );
        return buyOutcome(bought);
      } catch (error) {
        heard.bought?.({ shop: name, failed: say(error) });
        throw error;
      }
    };
    return { hash: null, value: { reply: await askAssistant(question, buy, { onStep: heard.step }) } };
  });

export interface VisitNow {
  walletXlm: number | null;
  /** The agent's list as the contract has it. Null without a key. */
  list: string[] | null;
  /** What each shop has received, by address. */
  received: Record<string, number>;
  /** The limit as the contract has it. Null without a key, or when it could not be read. */
  limits: AgentLimits | null;
}

/** Everything the screen shows of a visit, read from the network. */
export const readVisit = (visit: Visit): Promise<VisitNow> =>
  reading(async () => {
    const { session, key } = visit;
    const [seen, limits] = await Promise.all([
      snapshot(session, visit.shops, key?.removed ?? false),
      key && !key.removed && session.allowance ? readLimits(visit.wallet, session.allowance.ruleId).catch(() => null) : null,
    ]);
    return { ...seen, limits };
  });

export interface AgentLimits {
  /** XLM a day. */
  limitXlm: number;
  /** What was spent of it in the last day. */
  spentXlm: number;
  leftXlm: number;
  /** Whom the key may pay. */
  recipients: string[];
}

/** The limits that a wallet's contracts hold for one of its keys (`rule`), read from testnet. */
export async function readLimits(wallet: string, rule: number): Promise<AgentLimits> {
  const { name, rpcUrl, networkPassphrase } = await ready();
  mustBeOpen('agent', name);
  const server = new rpc.Server(rpcUrl, rpcOptions(rpcUrl));
  const args = [nativeToScVal(rule, { type: 'u32' }), Address.fromString(wallet).toScVal()];
  const [data, recipients, { sequence }] = await Promise.all([
    simulateRead(server, V2_TESTNET.spendingLimitPolicy, 'get_spending_limit_data', args, networkPassphrase),
    simulateRead(server, V2_TESTNET.recipientAllowlistPolicy, 'get_recipients', args, networkPassphrase),
    server.getLatestLedger(),
  ]);
  const { spending_limit: limit, period_ledgers: period, spending_history: history } = (data ?? {}) as Record<string, unknown>;
  if (typeof limit !== 'bigint' || typeof period !== 'number' || !Array.isArray(history) || !Array.isArray(recipients)) {
    throw new Error('The agent’s limits could not be read just now.');
  }
  // As the contract counts it: what was spent in the ledgers of the last day.
  const spent = (history as { amount: bigint; ledger_sequence: number }[]).reduce((sum, one) => (one.ledger_sequence > sequence - period ? sum + one.amount : sum), 0n);
  const xlm = (units: bigint) => Number(units) / 1e7;
  return { limitXlm: xlm(limit), spentXlm: xlm(spent), leftXlm: xlm(limit > spent ? limit - spent : 0n), recipients: recipients as string[] };
}
