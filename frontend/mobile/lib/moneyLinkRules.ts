/**
 * What the app decides about money links, beside the transactions themselves
 * (shared/lib/moneyLink.ts): how much goes into one, what a note may say, how a link is
 * read, and how the ledger tells who has the money.
 */
import { Keypair, StrKey } from '@stellar/stellar-sdk';

import { START, START_FOR_WALLET } from '../shared/lib/moneyLink';
import type { VeilNetworkName } from './network';

const ONE = 10_000_000n;
export const LEAST_IN_LINK = { XLM: ONE, USDC: 100_000n } as const;
export const MOST_IN_LINK = { XLM: 1_000n * ONE, USDC: 100n * ONE } as const;
/** The highest bid for one operation, in stroops, that the XLM of a link bears for somebody new. */
export const HIGHEST_BID = 833_333;
/** XLM that an older link needs on its key's account: before somebody new can take it, and for a moment from somebody who has an account. */
export const OLD_LINK_START = { new: 35_000_000n, coin: 22_000_000n, xlm: 15_000_000n } as const;
export const MOST_NOTE = 80;

/** The XLM that goes into a link beside the money. */
export const startOf = (native: boolean, forNew: boolean): bigint => (forNew ? START[native ? 'XLM' : 'other'] : START_FOR_WALLET);
/** What the sender's account keeps while a link for somebody with an account waits, and gets back when it is taken. */
export const keptFor = (native: boolean, forNew: boolean, base: bigint): bigint => (forNew ? 0n : base * (native ? 3n : 4n));
/** How many operations make one. */
export const stepsToMake = (native: boolean, forNew: boolean): number => (native ? 2 : 4) + (forNew ? 0 : 2);
/** The number of the next transaction of an account, from the one Horizon gives. */
export const nextSequence = (sequence: string): string => (BigInt(sequence) + 1n).toString();

const NOT_IN_A_NOTE = {
  scheme: /\b(?:https?|ftp|mailto|tel|javascript|data|vbscript|file|veil|web\+stellar)\s*:|\/\/\S+/i,
  www: /\bwww\.[a-z0-9-]+/i,
  site: /(?:^|[\s(@])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,24}|xn--[a-z0-9-]{2,})(?=$|[\s/:?#),.!])|[a-z0-9-][\u3002\uFF0E\uFF61][a-z]{2,}/i,
  number: /\b(?:\d{1,3}\.){3}\d{1,3}\b|\[[0-9a-f:]+\]/i,
};

/** What is wrong with a note, or null. A note is one line of plain words, without links or markup. */
export function noteProblem(note: string | null | undefined): string | null {
  if (!note) return null;
  // Only characters that can be seen.
  if (/[\u0000-\u001F\u007F\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/.test(note)) return 'A note is one line of plain text.';
  const text = note.trim();
  if (text.length > MOST_NOTE) return `A note can have ${MOST_NOTE} characters at most.`;
  if (Object.values(NOT_IN_A_NOTE).some((pattern) => pattern.test(text))) return 'A note cannot have a link or a web address in it.';
  if (/[<>&`]|\[[^\]]*\]\([^)]*\)|!\[[^\]]*\]/.test(text)) return 'A note is plain text, without < > & or markup.';
  return null;
}

// ── What became of one ───────────────────────────────────────────────────────────

export interface OperationRecord {
  type: string;
  into?: string;
  signer_key?: string;
  transaction_hash?: string;
  created_at?: string;
}
export type Gone = { is: 'mine' | 'taken-back' | 'taken'; hash: string | null; /** Taken back by whoever asks. */ byMe?: true } | { is: 'nothing' };

/** Who has the money of a link whose account is closed. `last` and `first`: the last operation of the account, and its first setOptions. */
export function goneTo(last: OperationRecord | null, first: OperationRecord | null, me: string | null): Gone {
  if (last?.type !== 'account_merge' || !last.into) return { is: 'nothing' };
  const hash = last.transaction_hash ?? null;
  if (first?.signer_key === last.into) return { is: 'taken-back', hash, ...(last.into === me && { byMe: true }) };
  return { is: last.into === me ? 'mine' : 'taken', hash };
}

// ── The link ─────────────────────────────────────────────────────────────────────

/** The key that stands in a link, or null when it is damaged. */
export function keyInLink(secret: string | null | undefined): Keypair | null {
  const text = secret?.trim() ?? '';
  return StrKey.isValidEd25519SecretSeed(text) ? Keypair.fromSecret(text) : null;
}
/** A link to read by eye: its page, and its code. The note is left out, because the link works without it. Null for an older link, which is too long to read. */
export function linkLines(url: string): [page: string, code: string] | null {
  const [, page, code] = /^(https:\/\/[^/#?]+\/mt?#)([A-Za-z0-9]{25})(?:\.|$)/.exec(url) ?? [];
  return page && code ? [page, code] : null;
}
export const networkInLink = (text: string | null | undefined): VeilNetworkName | null => (text === 'mainnet' || text === 'testnet' ? text : null);
