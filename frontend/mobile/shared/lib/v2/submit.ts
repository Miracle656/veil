// Copied from frontend/wallet/lib/v2/submit.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * Submit one contract call through an account that is not the wallet.
 *
 * A v2 wallet authorises with signed authorization entries, so anybody can be
 * the transaction's source and pay its fee. For a private account that is the
 * point: it never has a G account of its own, because the source of a
 * transaction is public and would tie its accounts together.
 *
 * `submitThrough` submits from a key held here, such as the test page's
 * throwaway testnet account. Testnet only, like the v2 wallet. `./relay.ts` hands the same signed call to Veil's
 * fee payer instead.
 */

import {
  Account,
  BASE_FEE,
  Operation,
  TransactionBuilder,
  rpc,
  xdr,
  type Keypair,
  type Transaction,
} from '@stellar/stellar-sdk';

import { assembleCall, signCall } from '@veil/testnet-fees';

/** A question a node does not answer in this time has failed: a dropped connection can leave one open for minutes. */
const ANSWER_LIMIT_MS = 20_000;

/** An RPC client with that limit. The SDK has no option for it, so it goes on its HTTP client. */
export function withAnswerLimit(server: rpc.Server): rpc.Server {
  const { httpClient } = server as unknown as { httpClient: { defaults: { timeout?: number } } };
  httpClient.defaults.timeout = ANSWER_LIMIT_MS;
  return server;
}

/** Said when a call was sent and nobody knows how it ended. */
export const MAY_BE_IN = 'The network has not said whether this went through, and it still may. Look at the test wallet before trying again.';

/** Said when a question got no answer. */
export const NO_ANSWER = 'The network did not answer. Check your connection and try again.';

/** Whether an error is the HTTP client's own, for a question that got no answer. */
export const gotNoAnswer = (error: unknown): boolean =>
  error instanceof Error && ['ERR_NETWORK', 'ECONNABORTED', 'ETIMEDOUT'].includes((error as { code?: string }).code ?? '');

export type Receipt = {
  hash: string;
  feeXlm: number;
  instructions: number;
  txBytes: number;
  returnValue?: xdr.ScVal;
  /** The account that paid the fee, when it was Veil's fee payer. */
  paidBy?: string;
};

/** Signs one wallet authorization entry, valid until `expirationLedger`. */
export type AuthSigner = (
  entry: xdr.SorobanAuthorizationEntry,
  expirationLedger: number,
) => Promise<xdr.SorobanAuthorizationEntry>;

export type Call = { contract: string; fn: string; args: xdr.ScVal[] };

const isWalletEntry = (entry: xdr.SorobanAuthorizationEntry) =>
  entry.credentials().switch().value === xdr.SorobanCredentialsType.sorobanCredentialsAddress().value;

/**
 * The contract errors a failed simulation's diagnostic events report, as
 * `Error(Contract, #n)`, oldest first. The error text alone often names only
 * the outer failure: when a policy refuses inside the wallet's signature
 * check, it says `Error(Auth, InvalidAction)`, and the policy's own code is in
 * the events.
 */
export function contractErrors(events: readonly xdr.DiagnosticEvent[]): string[] {
  const found: string[] = [];
  for (const event of events) {
    const body = event.event().body();
    if (body.switch() !== 0) continue;
    const [kind, value] = body.v0().topics();
    if (kind?.switch().value !== xdr.ScValType.scvSymbol().value || kind.sym().toString() !== 'error') continue;
    if (value?.switch().value !== xdr.ScValType.scvError().value) continue;
    const error = value.error();
    if (error.switch().value !== xdr.ScErrorType.sceContract().value) continue;
    const text = `Error(Contract, #${error.contractCode()})`;
    if (!found.includes(text)) found.push(text);
  }
  return found;
}

/** A failed simulation as an error: what failed, the network's reason, and any contract errors behind it. */
function refusal(what: string, sim: rpc.Api.SimulateTransactionErrorResponse): Error {
  const more = contractErrors(sim.events ?? []).filter((code) => !sim.error.includes(code));
  return new Error(`${what}: ${sim.error}${more.length ? ` (${more.join(', ')})` : ''}`);
}

export type PreparedCall = {
  tx: Transaction;
  sim: rpc.Api.SimulateTransactionSuccessResponse;
  /** The call's authorizations: the wallet's signed, any others as simulated. */
  auth: xdr.SorobanAuthorizationEntry[];
};

/**
 * Simulate `call` from `source`, have the wallet sign its authorizations, and
 * simulate again with the signatures so the footprint and budget include what
 * the wallet's own signature check costs.
 */
export async function prepareCall(
  server: rpc.Server,
  networkPassphrase: string,
  source: string,
  call: Call,
  signAuth?: AuthSigner,
): Promise<PreparedCall> {
  const account = await server.getAccount(source);
  const build = (auth?: xdr.SorobanAuthorizationEntry[]) =>
    new TransactionBuilder(new Account(account.accountId(), account.sequenceNumber()), {
      fee: BASE_FEE,
      networkPassphrase,
    })
      .addOperation(
        Operation.invokeContractFunction({ contract: call.contract, function: call.fn, args: call.args, auth }),
      )
      .setTimeout(180)
      .build();

  let tx = build();
  let sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw refusal('The network refused this call', sim);

  let auth = sim.result?.auth ?? [];
  if (signAuth && auth.some(isWalletEntry)) {
    const expiration = sim.latestLedger + 200;
    const signed: xdr.SorobanAuthorizationEntry[] = [];
    for (const entry of auth) signed.push(isWalletEntry(entry) ? await signAuth(entry, expiration) : entry);
    tx = build(signed);
    sim = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) throw refusal("The wallet's signatures were refused", sim);
    auth = signed;
  }
  return { tx, sim, auth };
}

export async function submitThrough(
  server: rpc.Server,
  networkPassphrase: string,
  submitter: Keypair,
  call: Call,
  signAuth?: AuthSigner,
): Promise<Receipt> {
  const { tx, sim } = await prepareCall(server, networkPassphrase, submitter.publicKey(), call, signAuth);
  const prepared = signCall(assembleCall(tx, sim), submitter);
  const lost = (error: unknown): never => {
    throw gotNoAnswer(error) ? new Error(MAY_BE_IN) : error;
  };
  const sent = await server.sendTransaction(prepared).catch(lost);
  if (sent.status !== 'PENDING') throw new Error(`The network did not accept the transaction (${sent.status}).`);
  const done = await server.pollTransaction(sent.hash, { attempts: 60, sleepStrategy: () => 1000 }).catch(lost);
  if (done.status === rpc.Api.GetTransactionStatus.NOT_FOUND) throw new Error(MAY_BE_IN);
  if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(`The transaction did not succeed (${done.status}).`);
  }
  return {
    hash: sent.hash,
    feeXlm: Number(done.resultXdr.feeCharged().toString()) / 1e7,
    instructions: sim.transactionData.build().resources().instructions(),
    txBytes: prepared.toEnvelope().toXDR().length,
    returnValue: done.returnValue,
  };
}
