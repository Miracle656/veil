/**
 * Veil names, from the phone.
 *
 * `register(buyer, name, years)` moves `price × years` of USDC from the buyer
 * to the Veil treasury and mints the name, in one transaction. No pending
 * state, no refund path. The buyer is whichever of the user's two accounts holds
 * enough USDC (`services/takeName.ts`): the smart wallet, authorised through
 * `__check_auth` and the passkey, or the spending account, which signs for itself.
 *
 * ## The shape rules are duplicated, and checked against the contract
 *
 * `validateName` mirrors what `contracts/veil-names` enforces. It is here so a
 * typo is caught before a passkey prompt rather than after a reverted
 * transaction — but it is a convenience, never the authority. The contract
 * rejects what the contract rejects, which is why a purchase that fails is
 * reported with the contract's own reason and not this file's opinion.
 *
 * Pricing is asked of the chain for the same reason: `pricePerYear` is here to
 * price a name as it is typed, and `quoteFromChain` is what is shown at the
 * moment of payment, because the contract is what takes the money.
 */

import { Keypair, nativeToScVal, xdr } from '@stellar/stellar-sdk';

import { invokeAsSpendingAccount, invokeAsWallet, simulateRead, tryCall } from './contractInvoke';
import type { OnSending } from './sendPayment';
import { namesContractId, type Payer } from './veilIans';

export const SUFFIX = '*useveilapp.xyz';
export const MIN_NAME_LENGTH = 3;
export const MAX_NAME_LENGTH = 20;
export const MIN_TERM_YEARS = 1;
export const MAX_TERM_YEARS = 5;

/**
 * Price per year by length band, in whole USDC.
 *
 * Non-monotonic on purpose: mid-length names cost the most, because they are
 * the ones people actually want. Mirrors `price_per_year` in the contract.
 */
export function pricePerYear(length: number): number {
  if (length <= 5) return 3;
  if (length <= 10) return 5;
  return 2;
}

export function totalUsdc(length: number, years: number): number {
  return pricePerYear(length) * years;
}

export function clampTerm(years: number): number {
  if (!Number.isFinite(years)) return MIN_TERM_YEARS;
  return Math.min(MAX_TERM_YEARS, Math.max(MIN_TERM_YEARS, Math.round(years)));
}

/** Fold a typed name to its canonical form. Case is not part of a name. */
export function normalizeName(input: string): string {
  return input.trim().toLowerCase();
}

export const VALIDATION_MESSAGES = {
  short: `Names need at least ${MIN_NAME_LENGTH} characters.`,
  long: `Names can be up to ${MAX_NAME_LENGTH} characters.`,
  invalid: 'Use lowercase letters, numbers and underscores only.',
  separator: 'Underscores cannot start or end a name, or sit next to each other.',
} as const;

export type ValidationProblem = keyof typeof VALIDATION_MESSAGES;

/**
 * The problem with a typed name, or null if the shape is fine.
 *
 * Shape only — it says nothing about whether the name is taken, which needs
 * the registry. An empty field is not a problem, it is an empty field.
 */
export function validateName(input: string): ValidationProblem | null {
  const name = normalizeName(input);
  if (name.length === 0) return null;
  if (name.length < MIN_NAME_LENGTH) return 'short';
  if (name.length > MAX_NAME_LENGTH) return 'long';
  if (!/^[a-z0-9_]+$/.test(name)) return 'invalid';
  if (name.startsWith('_') || name.endsWith('_') || name.includes('__')) return 'separator';
  return null;
}

/**
 * What the registry says about a name.
 *
 * `unknown` is the one that matters: when the lookup cannot be made this is
 * what comes back, never `available`. Telling somebody a name is free when
 * nothing can grant it to them is how a person pays for nothing.
 */
export type NameState = 'available' | 'taken' | 'yours' | 'in_recovery' | 'reserved' | 'unknown';

const str = (v: string): xdr.ScVal => nativeToScVal(v, { type: 'string' });
const u32 = (v: number): xdr.ScVal => nativeToScVal(v, { type: 'u32' });
const addr = (a: string): xdr.ScVal => nativeToScVal(a, { type: 'address' });

/**
 * Ask the registry what it thinks of a name.
 *
 * `NameState` is a `#[contracttype]` enum with explicit discriminants, so it
 * arrives as the NUMBER 0, 1 or 2 — not the variant's name. Decoding it as a
 * string makes every name read `unknown`, which is a silent failure: the field
 * never says a name is taken and never says one is free, so nothing can be
 * bought and nothing explains why.
 *
 * `own` distinguishes a name this user already holds from one somebody else
 * does, which the registry does not answer in one call. It takes every address
 * the user has: a name points at the account that paid for it, and that can be
 * either.
 */
export async function nameState(
  name: string,
  own?: string | readonly string[],
): Promise<NameState> {
  const id = namesContractId();
  if (!id) return 'unknown';

  const value = await simulateRead(id, 'state', [str(name)]);
  const code = typeof value === 'bigint' ? Number(value) : value;
  if (typeof code !== 'number') return 'unknown';

  // 0 Active, 1 Recovery, 2 Open.
  if (code === 2) return openOrReserved(name);
  if (code === 1) return 'in_recovery';
  if (code !== 0) return 'unknown';

  const mine = (typeof own === 'string' ? [own] : (own ?? [])).filter(Boolean);
  if (mine.length === 0) return 'taken';
  const holder = await simulateRead(id, 'resolve', [str(name)]);
  return typeof holder === 'string' && mine.includes(holder) ? 'yours' : 'taken';
}

/**
 * The registry calls a name that Veil keeps back open too, and has no getter for it. Trying
 * to take the name tells, and does so before the buyer's money is looked at, so this can be
 * tried as an account that nobody has.
 */
async function openOrReserved(name: string): Promise<NameState> {
  const nobody = Keypair.random().publicKey();
  const tried = await tryRegister(nobody, { payer: 'spending', address: nobody }, name, MIN_TERM_YEARS).catch(() => null);
  if (!tried) return 'unknown';
  return 'refused' in tried && refusedWith(tried.refused) === RESERVED ? 'reserved' : 'available';
}

/**
 * What the registry itself says a registration costs, in USDC stroops.
 *
 * Null means it could not be asked — which is NOT free, and NOT the local
 * estimate. The caller shows the local price as an estimate and this one as
 * the charge.
 */
export async function quoteFromChain(name: string, years: number): Promise<bigint | null> {
  const id = namesContractId();
  if (!id) return null;
  const value = await simulateRead(id, 'quote', [str(name), u32(years)]);
  return typeof value === 'bigint' ? value : null;
}

/** The account that buys a name: it pays, and the name is its own afterwards. */
export type NameBuyer = { payer: Payer; address: string };

/** The registry, and what `register` is called with. */
function registration({ address }: NameBuyer, name: string, years: number): [string, 'register', xdr.ScVal[]] {
  const id = namesContractId();
  if (!id) throw new Error('Veil names are not available on this network.');
  return [id, 'register', [addr(address), str(name), u32(years)]];
}

/** Buy a name. Asks for the passkey when the smart wallet buys. Resolves with the transaction hash. */
export async function registerName(
  buyer: NameBuyer,
  name: string,
  years: number,
  /** Told the hash and its last moment just before it is sent. */
  onSending?: OnSending,
): Promise<string> {
  const call = registration(buyer, name, years);
  return buyer.payer === 'wallet'
    ? invokeAsWallet(...call, onSending)
    : invokeAsSpendingAccount(buyer.address, ...call, 'Veil name', onSending);
}

/** The number that a contract refused a call with, or '' when there is none in `text`. */
export const refusedWith = (text: string): string => /Error\(Contract, #(\d+)\)/.exec(text)?.[1] ?? '';
/** The registry's number for a name that Veil keeps back. */
export const RESERVED = '7';

/** The same without signing or sending it: what the spending account needs for it, or what stands in its way. */
export const tryRegister = async (spendingAddress: string, buyer: NameBuyer, name: string, years: number) =>
  tryCall(spendingAddress, ...registration(buyer, name, years));
