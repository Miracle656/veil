/** What a person reads of whatever was thrown: a sentence, never a code or the network's own words for itself. */
import { Account, Horizon, Keypair, NetworkError, Networks, NotFoundError, Operation, StrKey, TransactionBuilder, rpc, xdr } from '@stellar/stellar-sdk';
import { AxiosError } from 'axios';

import { errorMessage } from '../../lib/errorMessage';
import { FeePayerNotFunded, FeePayerShort } from '../../lib/feePayerCheck';
import { NO_ANSWER_MESSAGE } from '../../shared/lib/horizonError';
import { NO_ANSWER, SOMETHING_WRONG, say } from '../say';
import { catchAll } from '../testing/http';

const refused = (name: 'txInsufficientBalance' | 'txBadSeq' | 'txNotSupported' | 'txSorobanInvalid') => {
  const result = new xdr.TransactionResult({ feeCharged: xdr.Int64.fromString('0'), result: xdr.TransactionResultResult[name](), ext: new xdr.TransactionResultExt(0) });
  return `Transaction rejected: ${result.toXDR('base64')} (${name})`;
};
const CONTRACT = StrKey.encodeContract(Buffer.alloc(32));
const LOG = `Event log (newest first):\n   0: [Diagnostic Event] contract:${CONTRACT}, topics:[error, Error(Storage, MissingValue)], data:["trying to get non-existing value for contract instance", ${CONTRACT}]`;

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

/** All that the steps of a payment out of the wallet throw in the network's own words: the SDK's making of a wallet, and the app's calls. */
const RAW = {
  'too little XLM': refused('txInsufficientBalance'),
  'another transaction was first': refused('txBadSeq'),
  'a refusal nobody put in words': refused('txNotSupported'),
  'a refusal of the call itself': refused('txSorobanInvalid'),
  'a refusal without a reason': 'Transaction rejected: unknown error',
  'the wallet cannot be made': `Deploy failed to simulate: HostError: Error(Storage, MissingValue)\n\n${LOG} (factory CCZ3JLRE…, via app.useveilapp.xyz, 1012-character envelope)`,
  'the call cannot be made': `Smart-wallet transaction failed to simulate: HostError: Error(WasmVm, InvalidAction)\n\n${LOG} (mainnet via app.useveilapp.xyz, 940-character envelope)`,
  'the call cannot be made after the passkey': `Re-simulation (enforce mode) failed: HostError: Error(Contract, #7)\n\n${LOG}`,
  'the payment to a contract cannot be made': 'Simulation failed: Could not unmarshal transaction',
  'it failed in a ledger': 'Transaction failed: FAILED',
  'making the wallet failed in a ledger': 'Transaction failed with status: FAILED',
  'nobody confirmed the making': `Transaction ${'ab'.repeat(32)} not confirmed after 30 attempts`,
  'the wallet did not give its number': `Could not read the wallet nonce (needed to sign) after retries: Error: ${LOG}`,
  'this phone wrote it wrong': 'Smart-wallet transaction: this device produced a transaction it cannot read back (940 characters). Base64 encoding is broken in this build, so the network would reject it too. Cause: XDR Read Error',
  'Horizon’s codes': 'Payment rejected: {"transaction":"tx_failed","operations":["op_exceeded_work_limit"]}',
};

/** What Horizon answers to a transaction that it refuses. */
const byHorizon = (transaction: string, operations?: string[]) =>
  Object.assign(new Error('Request failed with status code 400'), { response: { status: 400, data: { title: 'Transaction Failed', extras: { envelope_xdr: 'AAAA', result_codes: { transaction, operations } } } } });
const ANSWERS = {
  'too little XLM for the offer': byHorizon('tx_insufficient_balance'),
  'too little XLM to keep aside for USDC': byHorizon('tx_failed', ['op_low_reserve']),
  'a price that moved too far': byHorizon('tx_failed', ['op_success', 'op_under_dest_min']),
  'an answer of Horizon that nobody put in words': byHorizon('tx_failed', ['op_success', 'op_exceeded_work_limit']),
};

describe.each([...Object.entries(RAW).map(([name, raw]) => [name, new Error(raw)] as const), ...Object.entries(ANSWERS)])('%s', (_, error) => {
  it.each([['say', say], ['errorMessage', errorMessage]] as const)('%s', (_name, words) => {
    const said = words(error);
    expect(said).toMatch(/^[A-Z][^\n]*[.]$/);
    expect(said.length).toBeLessThan(200);
    expect(said).not.toMatch(/AAAA|Error|HostError|#\d|\btx|\bop_|status|character|\bvia\b|[0-9a-f]{12}|[{}()[\]_]|FAILED|simulat|unmarshal/);
    expect(said).not.toMatch(/trustline|slippage|stale|\breserve/i);
  });
});

it('says what to do about too little XLM', () => {
  expect(say(new Error(RAW['too little XLM']))).toMatch(/enough XLM/);
});

it('keeps the raw answer in the console, for whoever builds the app', () => {
  say(new Error(RAW['the wallet cannot be made']));
  expect(console.warn).toHaveBeenCalledWith(expect.any(String), RAW['the wallet cannot be made']);
});

it('leaves a sentence as it is', () => {
  const sentence = 'Your spending account needs 0.66 XLM to spare for this, and it has 0.6. Nothing was sent. Send at least 0.06 XLM to G… first.';
  expect(say(new Error(sentence))).toBe(sentence);
  expect(errorMessage(new Error(sentence))).toBe(sentence);
});

it('leaves a sentence as it is, whatever letters the address in it has', () => {
  const address = `GA${'XDRJSON'.repeat(8)}`.slice(0, 56);
  for (const error of [new FeePayerShort(address, 0.6, 0.66), new FeePayerNotFunded(address, 0.1)]) {
    expect(error.message).toContain(`XLM to ${address} first.`);
    expect(say(error)).toBe(error.message);
    expect(errorMessage(error)).toBe(error.message);
  }
  expect(say(new Error(`Bad XDR for ${address}`))).toBe(SOMETHING_WRONG);
});

it('says that there was no answer when Horizon is too busy or down', () => {
  // On a phone the SDK's error has no words then.
  for (const error of [new NetworkError('', { status: 503 }), new NetworkError('Service Unavailable', {})]) {
    expect(say(error)).toBe(NO_ANSWER);
    expect(errorMessage(error)).toBe(NO_ANSWER_MESSAGE);
  }
  for (const words of [say, errorMessage]) expect(words(new NotFoundError('', { status: 404 }))).toBe('Something went wrong. Please try again.');
});

describe('whatever of Stellar is asked', () => {
  const account = Keypair.random().publicKey();
  const tx = new TransactionBuilder(new Account(account, '1'), { fee: '100', networkPassphrase: Networks.TESTNET }).addOperation(Operation.bumpSequence({ bumpTo: '0' })).setTimeout(30).build();
  const asks = {
    Horizon: () => new Horizon.Server('https://horizon.example').loadAccount(account),
    'the RPC, for an account': () => new rpc.Server('https://rpc.example').getAccount(account),
    'the RPC, for a call': () => new rpc.Server('https://rpc.example').simulateTransaction(tx),
  };
  const answers = {
    'is too busy': async () => ({ status: 429, body: '{"title":"Rate Limit Exceeded","status":429}' }),
    'is down': async () => ({ status: 503, body: '<html><body>503 Service Temporarily Unavailable</body></html>' }),
    'says nothing': async () => ({ status: 504, body: '' }),
    'cannot be reached': () => Promise.reject(new AxiosError('Network Error', 'ERR_NETWORK')),
  };

  it.each(Object.entries(asks).flatMap(([asked, ask]) => Object.entries(answers).map(([how, answer]) => [asked, how, ask, answer] as const)))('%s, that it %s is said in a sentence', async (_asked, _how, ask, answer) => {
    const stop = catchAll(answer);
    const error = await (ask() as Promise<unknown>).catch((thrown: unknown) => thrown);
    stop();
    for (const words of [say, errorMessage]) expect(words(error)).toMatch(/^(Stellar did not answer|Stellar is asked too often|Your account could not be read on Stellar) just now[.] [A-Z][^<>{}\d]*[.]$/);
  });
});
