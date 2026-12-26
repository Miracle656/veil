/**
 * Decode a signing request into something a user can judge.
 *
 * Two approval surfaces need the same thing — the WalletConnect modal and the
 * dApp browser's provider prompt — and a wallet that shows one request
 * accurately and the other vaguely is a wallet whose approvals mean different
 * things depending on how the dApp reached it. So the reading lives here, once.
 *
 * Everything is best-effort by design. A request that cannot be decoded comes
 * back as `unknown` with `undecodable: true`, and the caller's job is to present
 * that as "review carefully" — never to guess a friendlier description. Nothing
 * here throws: these values are produced for a screen, and a malformed XDR is
 * the dApp's problem to answer for, not a reason to break the UI.
 */

import { Address, Asset, Networks, Operation, Transaction, TransactionBuilder, hash, scValToNative, xdr } from '@stellar/stellar-sdk';

import { verifiedAsset } from './assets';
import { verifiedCodeForContract } from '../shared/lib/blendReserves';
import { formatUnits } from '../shared/lib/yield/units';

/** Money that a request moves, or lets somebody else move. */
export type RequestMove = {
  /** `allow`: `to` may take up to that much, later and without asking again. */
  does: 'move' | 'allow';
  /** "999 USDC". When Veil does not know the coin: the bare number, in its smallest units. */
  amount: string;
  /** The issuer or the contract of a coin that is not on Veil's list, whole: its name alone says nothing. */
  unknownCoin?: string;
  from?: string;
  to: string;
};

/** One call that is approved. `depth` is 0 for the call itself, 1 for one that it makes, and so on. */
export type RequestCall = { depth: number; contract: string; method: string; args: string[] };

/** What an envelope asks for, in the few words a prompt has room for. */
export type RequestDetails = {
  operationType: 'payment' | 'contract' | 'authEntry' | 'unknown';
  /** Only for a classic payment. */
  amount?: string;
  /** Only for a classic payment. */
  destination?: string;
  /** The contract a Soroban call targets, when it can be read. */
  contractAddress?: string;
  /** The Soroban function being invoked, when it can be read. */
  functionName?: string;
  /** Operations in the envelope — more than one is why this wallet refuses. */
  operationCount?: number;
  /** What it moves, as far as Veil can read it: also in the calls inside the call. */
  moves?: RequestMove[];
  /** It calls something Veil cannot explain, so money may leave the wallet beside `moves`. */
  unexplained?: boolean;
  /** What such a call is given, in its own order. */
  args?: string[];
  /** Every call that is approved, with the ones inside it, as the network says they are needed. */
  calls?: RequestCall[];
  /** The envelope could not be read at all, or not far enough to describe it. */
  undecodable?: boolean;
};

/** Labels for the one line a prompt shows. Keys match {@link RequestDetails.operationType}. */
export const REQUEST_TYPE_LABELS: Record<RequestDetails['operationType'], string> = {
  payment: 'Payment',
  contract: 'Contract call',
  authEntry: 'Soroban authorization',
  unknown: 'Unknown',
};

/** The answer when the envelope cannot be read: say so, and describe nothing. */
function unknown(): RequestDetails {
  return { operationType: 'unknown', undecodable: true };
}

/**
 * A full account or contract address, the way it is written on chain.
 *
 * `ScAddress` is an XDR union, and its own `toString()` is the generic one — it
 * renders `[object Object]`, which on an approval sheet is worse than showing
 * nothing: the user reads a blank-looking field as "there was nothing to read".
 * The address has to go through `Address`, and it is written out in full because
 * an elided one cannot be compared with anything.
 */
function addressToString(value: unknown): string | undefined {
  if (!value) return undefined;
  try {
    return Address.fromScAddress(value as xdr.ScAddress).toString();
  } catch {
    return undefined;
  }
}

/** A Soroban symbol, which does render as its own text. */
function symbolToString(value: unknown): string | undefined {
  if (!value) return undefined;
  try {
    const text = String(value);
    return text && text !== '[object Object]' ? text : undefined;
  } catch {
    return undefined;
  }
}

const networkOf = (passphrase: string) => (passphrase === Networks.PUBLIC ? 'mainnet' : 'testnet');

/** One thing a call is given, as text. Never throws. */
function argText(arg: xdr.ScVal): string {
  try {
    const value: unknown = scValToNative(arg);
    if (value instanceof Uint8Array) return `${value.length} bytes`;
    if (value === null || value === undefined) return 'nothing';
    return typeof value !== 'object' ? String(value) : JSON.stringify(value, (_, one) => (typeof one === 'bigint' ? one.toString() : one instanceof Uint8Array ? `${one.length} bytes` : one));
  } catch {
    return 'not readable';
  }
}

/**
 * What one call does to money. Null when Veil cannot say: only `transfer` and `approve`
 * have a meaning that is the same for every token, and only a token on Veil's own list
 * is sure to do what its functions are called.
 */
function moveOf(call: xdr.InvokeContractArgs, passphrase: string): { move: RequestMove; sure: boolean } | null {
  const name = String(call.functionName());
  if (name !== 'transfer' && name !== 'approve') return null;
  try {
    const [from, to, amount] = call.args().map((arg): unknown => scValToNative(arg));
    if (typeof from !== 'string' || typeof to !== 'string' || typeof amount !== 'bigint') return null;
    const contract = Address.fromScAddress(call.contractAddress()).toString();
    const code = verifiedCodeForContract(contract, networkOf(passphrase), passphrase);
    return { move: { does: name === 'approve' ? 'allow' : 'move', amount: code ? `${formatUnits(amount)} ${code}` : amount.toString(), ...(code ? {} : { unknownCoin: contract }), from, to }, sure: !!code };
  } catch {
    return null;
  }
}

/** The same for a call and all the calls below it, as an authorisation lists them. */
function movesIn(node: xdr.SorobanAuthorizedInvocation, passphrase: string): Pick<RequestDetails, 'moves' | 'unexplained'> {
  const moves: RequestMove[] = [];
  let unexplained = false;
  const walk = (one: xdr.SorobanAuthorizedInvocation) => {
    const what = one.function();
    const found = what.switch().name === 'sorobanAuthorizedFunctionTypeContractFn' ? moveOf(what.contractFn(), passphrase) : null;
    if (found) moves.push(found.move);
    if (!found?.sure) unexplained = true;
    one.subInvocations().forEach(walk);
  };
  walk(node);
  return { ...(moves.length > 0 ? { moves } : {}), ...(unexplained ? { unexplained: true } : {}) };
}

/** Every node of the trees that `entries` approve, with how deep it lies. */
function nodesOf(entries: xdr.SorobanAuthorizationEntry[]): { depth: number; node: xdr.SorobanAuthorizedInvocation }[] {
  const below = (node: xdr.SorobanAuthorizedInvocation, depth: number): { depth: number; node: xdr.SorobanAuthorizedInvocation }[] => [
    { depth, node },
    ...node.subInvocations().flatMap((one) => below(one, depth + 1)),
  ];
  return entries.flatMap((entry) => below(entry.rootInvocation(), 0));
}

/** The contract call that a node is, or null when it makes or uploads a contract. */
const callOf = (node: xdr.SorobanAuthorizedInvocation): xdr.InvokeContractArgs | null =>
  node.function().switch().name === 'sorobanAuthorizedFunctionTypeContractFn' ? node.function().contractFn() : null;

/** Why no app may have `wallet` approve these, or null when it may be asked. The website refuses the same, in the same words. */
export function neverForAnApp(entries: xdr.SorobanAuthorizationEntry[], wallet: string): string | null {
  for (const { node } of nodesOf(entries)) {
    const call = callOf(node);
    if (!call) return 'This call would deploy a contract in your name. Veil does not approve that from another app.';
    if (addressToString(call.contractAddress()) === wallet) {
      return 'This call would change your wallet itself (its signers or settings). Veil does not approve that from another app.';
    }
  }
  return null;
}

/** What approving `entries` does: the money, and every call with the ones inside it. */
export function describeApproved(entries: xdr.SorobanAuthorizationEntry[], passphrase: string): Pick<RequestDetails, 'moves' | 'unexplained' | 'calls'> {
  const read = entries.map((entry) => movesIn(entry.rootInvocation(), passphrase));
  const moves = read.flatMap((one) => one.moves ?? []);
  const calls = nodesOf(entries).flatMap(({ depth, node }) => {
    const call = callOf(node);
    return call ? [{ depth, contract: addressToString(call.contractAddress()) ?? '', method: String(call.functionName()), args: call.args().map(argText) }] : [];
  });
  return { ...(moves.length > 0 ? { moves } : {}), ...(read.some((one) => one.unexplained) ? { unexplained: true } : {}), calls };
}

/** Names exactly what `entries` approve: another as soon as one call in them is another. */
export const digestOf = (entries: xdr.SorobanAuthorizationEntry[]): string =>
  hash(Buffer.from(entries.map((entry) => entry.rootInvocation().toXDR('base64')).sort().join('|'))).toString('hex');

/**
 * Read the contract and function out of an `invokeHostFunction` operation.
 *
 * A transaction that has come through `fromXDR` exposes its host function as the
 * legacy union, where an invoked contract is the `invokeContract` arm. A raw
 * `SorobanAuthorizedFunction`, as an authorization entry carries, names the same
 * payload `contractFn`. Each caller reads its own shape.
 */
function describeInvokeHostFunction(operation: Operation.InvokeHostFunction, passphrase: string): RequestDetails {
  try {
    const invokeContract = operation.func?.invokeContract?.();
    const own = invokeContract ? moveOf(invokeContract, passphrase) : null;
    // The calls below this one are read from its authorisations.
    const below = (operation.auth ?? []).map((entry) => movesIn(entry.rootInvocation(), passphrase));
    const moves = [...(own ? [own.move] : []), ...below.flatMap((one) => one.moves ?? [])];
    const unique = moves.filter((one, i) => moves.findIndex((other) => JSON.stringify(other) === JSON.stringify(one)) === i);
    const unexplained = !own?.sure || below.some((one) => one.unexplained);
    return {
      operationType: 'contract',
      contractAddress: addressToString(invokeContract?.contractAddress?.()),
      functionName: symbolToString(invokeContract?.functionName?.()),
      ...(unique.length > 0 ? { moves: unique } : {}),
      ...(unexplained ? { unexplained, args: invokeContract?.args().map(argText) } : {}),
    };
  } catch {
    // Fall through: an entry whose inner shape is unexpected is still a contract
    // call the user must review carefully, not one to describe as something else.
    return { operationType: 'contract', unexplained: true };
  }
}

/**
 * Describe the transaction a dApp wants signed.
 *
 * `networkPassphrase` matters as much as the payload: an XDR is only decodable
 * against the network it was built for, and reading it against the wrong one
 * produces a hash that silently differs from what the chain will check.
 */
export function describeTransactionXdr(xdrString: string, networkPassphrase: string): RequestDetails {
  let transaction: Transaction;
  try {
    const parsed = TransactionBuilder.fromXDR(xdrString, networkPassphrase);
    // A fee-bump envelope wraps the real transaction; its own operation list is
    // empty, so describing it directly would report "0 operations".
    if ('transaction' in parsed) {
      transaction = (parsed as unknown as { transaction: Transaction }).transaction;
    } else {
      transaction = parsed as Transaction;
    }
  } catch {
    return unknown();
  }

  const operations = transaction.operations ?? [];
  const operationCount = operations.length;
  const first = operations[0];
  if (!first) return { operationType: 'unknown', operationCount, undecodable: true };

  if (first.type === 'payment') {
    const payment = first as Operation.Payment;
    const { asset } = payment;
    const native = !asset || asset.isNative();
    const known = native || !!verifiedAsset(asset.getCode(), asset.getIssuer(), networkOf(networkPassphrase));
    return {
      operationType: 'payment',
      amount: typeof payment.amount === 'string' ? payment.amount : undefined,
      destination: typeof payment.destination === 'string' ? payment.destination : undefined,
      moves: [{ does: 'move', amount: `${payment.amount} ${native ? 'XLM' : asset.getCode()}`, ...(known ? {} : { unknownCoin: (asset as Asset).getIssuer() }), to: payment.destination }],
      ...(operationCount > 1 && { unexplained: true }),
      operationCount,
    };
  }

  if (first.type === 'invokeHostFunction') {
    return { ...describeInvokeHostFunction(first as Operation.InvokeHostFunction, networkPassphrase), operationCount };
  }

  return { operationType: 'unknown', operationCount, undecodable: true };
}

/**
 * Describe one standalone Soroban authorization entry.
 *
 * The interesting fields are the contract the entry invokes and the function it
 * invokes, because that is what `__check_auth` will authorise. The entry also
 * names the wallet whose key must sign it, which the caller checks separately —
 * showing it is not enough, and refusing it is not the prompt's job.
 */
export function describeAuthEntryXdr(xdrString: string, networkPassphrase: string): RequestDetails {
  let entry: xdr.SorobanAuthorizationEntry;
  try {
    entry = xdr.SorobanAuthorizationEntry.fromXDR(xdrString, 'base64');
  } catch {
    return unknown();
  }

  try {
    const invocation = entry.rootInvocation().function();
    if (invocation.switch().name !== 'sorobanAuthorizedFunctionTypeContractFn') {
      // A create-contract or upload-wasm authorisation is still an authorisation
      // the user must read carefully; it is just not one this function can name.
      return { operationType: 'authEntry', undecodable: true };
    }
    const contractFn = invocation.contractFn();
    return {
      operationType: 'authEntry',
      contractAddress: addressToString(contractFn.contractAddress()),
      functionName: symbolToString(contractFn.functionName()),
      ...describeApproved([entry], networkPassphrase),
      args: contractFn.args().map(argText),
    };
  } catch {
    return unknown();
  }
}
