/**
 * The last look at a swap on mainnet, just before it is signed (lib/sorobanTx.ts,
 * `check`). It has to be exactly the swap that was shown: from this account and back
 * to it, that coin and that amount paid, that coin received by its issuer, and never
 * less than was said. It has one of two shapes: a path payment of Stellar's own
 * exchange, with the fee of Soroswap's that was shown beside it, or a call of one of
 * Soroswap's two contracts, with one thing allowed below it: the move of what is paid.
 * Nothing else is signed.
 */
import { Address, Asset, scValToNative, type Operation, type Transaction, type xdr } from '@stellar/stellar-sdk';

import { formatUnits, parseUnits } from '../shared/lib/yield/units';

export interface ExpectedSwap {
  account: string;
  paid: Asset;
  pays: bigint;
  /** What Soroswap keeps of that in a payment beside the swap, as it was shown. Its contract takes it out itself: then 0n. */
  kept: bigint;
  got: Asset;
  least: bigint;
  networkPassphrase: string;
}

/**
 * Soroswap's contracts on mainnet: the router of its own pools, and the one that splits
 * a swap over several exchanges, as api.soroswap.finance/api/mainnet/aggregator names
 * it. Read on chain on 25 December 2026: their two calls below are as their code has
 * them, and the least of the second is of what arrives, after every fee.
 */
const ROUTER = 'CAG5LRYQ5JVEUI5TEID72EYOVX44TTUJT5BQR2J6J77FH65PCCFAJDDH';
const AGGREGATOR = 'CARVQXFP4JF5ELLXUMQ6DALR346YVGBMQOHB4ENA7SSVXAYABXLBDDC4';

/** In stroops: 1 XLM. A swap offered 0.0034 to 0.0061 XLM on 25 December 2026. */
const MOST_FEE = 10_000_000n;
/** The router works its least and its fee out on its own, and may round the last digit the other way. */
const HAIR = 1n;

const NOT_AS_SHOWN = 'The swap that came back was not the one shown, so it was not signed and nothing was sent. Try again in a moment.';
const NEEDS_UPDATE = 'Veil needs an update to swap this way, so nothing was sent. Get the newest version of Veil, then try again.';

const contractOf = (call: xdr.InvokeContractArgs) => Address.fromScAddress(call.contractAddress()).toString();
const argsOf = (call: xdr.InvokeContractArgs) => call.args().map((arg): unknown => scValToNative(arg));

/** What Soroswap keeps in a payment beside the swap. Null when that is more than was shown, or it is anything else. */
function keptBeside(beside: Operation[], { paid, kept }: ExpectedSwap): bigint | null {
  if (beside.length === 0) return 0n;
  const [op] = beside;
  if (beside.length > 1 || op.type !== 'payment' || !op.asset.equals(paid)) return null;
  const amount = parseUnits(op.amount);
  return amount !== null && amount <= kept + HAIR ? amount : null;
}

function isPathPayment([op, ...beside]: Operation[], expected: ExpectedSwap): boolean {
  if (op.type !== 'pathPaymentStrictSend') return false;
  const { account, paid, pays, got, least } = expected;
  const [swapped, lowest, kept] = [parseUnits(op.sendAmount), parseUnits(op.destMin), keptBeside(beside, expected)];
  if (swapped === null || lowest === null || kept === null) return false;
  // The two together are the sum that was shown, or the last digit less where both were rounded down.
  const all = swapped + kept;
  return op.destination === account && op.sendAsset.equals(paid) && all <= pays && all + HAIR >= pays && op.destAsset.equals(got) && lowest + HAIR >= least;
}

function isSwapCall(call: xdr.InvokeContractArgs, { account, paid, pays, got, least, networkPassphrase }: ExpectedSwap): boolean {
  const name = call.functionName().toString();
  const [from, into] = [paid.contractId(networkPassphrase), got.contractId(networkPassphrase)];
  const enough = (lowest: unknown) => typeof lowest === 'bigint' && lowest + HAIR >= least;
  const args = argsOf(call);
  if (contractOf(call) === ROUTER && name === 'swap_exact_tokens_for_tokens') {
    const [amount, lowest, path, to] = args;
    return args.length === 5 && amount === pays && enough(lowest) && Array.isArray(path) && path[0] === from && path[path.length - 1] === into && to === account;
  }
  if (contractOf(call) === AGGREGATOR && name === 'swap_exact_in') {
    // It pays out to the one who swaps.
    const [user, tokenIn, amount, tokenOut, lowest] = args;
    return args.length === 7 && user === account && tokenIn === from && amount === pays && tokenOut === into && enough(lowest);
  }
  return false;
}

/** Whether the account allows one thing below the call: a move of the coin and the sum that are paid. */
function movesWhatIsPaid(root: xdr.SorobanAuthorizedInvocation, { account, paid, pays, networkPassphrase }: ExpectedSwap): boolean {
  const [move, ...more] = root.subInvocations();
  if (!move || more.length > 0 || move.subInvocations().length > 0) return false;
  if (move.function().switch().name !== 'sorobanAuthorizedFunctionTypeContractFn') return false;
  const call = move.function().contractFn();
  const [from, , amount] = argsOf(call);
  return contractOf(call) === paid.contractId(networkPassphrase) && call.functionName().toString() === 'transfer' && from === account && amount === pays;
}

function isAsShown(tx: Transaction, expected: ExpectedSwap): boolean {
  if (tx.source !== expected.account || tx.operations.length === 0) return false;
  if (tx.operations.some(({ source }) => source !== undefined && source !== expected.account)) return false;
  const [op] = tx.operations;
  if (op.type !== 'invokeHostFunction') return isPathPayment(tx.operations, expected);
  if (tx.operations.length !== 1) return false;
  const { func, auth = [] } = op as Operation.InvokeHostFunction;
  if (func.switch().name !== 'hostFunctionTypeInvokeContract') return false;
  const call = func.invokeContract();
  if (!isSwapCall(call, expected)) return false;
  // One authorisation: the account's own, given by signing this transaction, for this very call.
  if (auth.length !== 1 || auth[0].credentials().switch().name !== 'sorobanCredentialsSourceAccount') return false;
  const root = auth[0].rootInvocation();
  if (root.function().switch().name !== 'sorobanAuthorizedFunctionTypeContractFn') return false;
  return root.function().contractFn().toXDR('base64') === call.toXDR('base64') && movesWhatIsPaid(root, expected);
}

/** Whether it swaps through a contract that this version does not know. Soroswap moves to a new one now and then. */
function isNewWay({ operations: [op] }: Transaction): boolean {
  if (op?.type !== 'invokeHostFunction' || op.func.switch().name !== 'hostFunctionTypeInvokeContract') return false;
  const call = op.func.invokeContract();
  return call.functionName().toString().startsWith('swap') && ![ROUTER, AGGREGATOR].includes(contractOf(call));
}

/** Throws, with nothing signed, when `tx` is not the swap that was shown, or offers a fee far above what one costs. */
export function checkSwap(tx: Transaction, expected: ExpectedSwap): void {
  let asShown = false;
  try {
    asShown = isAsShown(tx, expected);
  } catch {
    // Not a shape that is known.
  }
  if (!asShown) throw new Error(isNewWay(tx) ? NEEDS_UPDATE : NOT_AS_SHOWN);
  const fee = BigInt(tx.fee);
  if (fee > MOST_FEE) throw new Error(`The network fee asked for is ${formatUnits(fee)} XLM, far more than a swap costs. It was not signed and nothing was sent.`);
}
