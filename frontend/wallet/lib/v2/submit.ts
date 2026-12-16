/**
 * Submit one contract call through an account that is not the wallet.
 *
 * A v2 wallet authorises with signed authorization entries, so anybody can be
 * the transaction's source and pay its fee. For a private account that is the
 * point: it never has a G account of its own, because the source of a
 * transaction is public and would tie its accounts together.
 *
 * `submitThrough` submits from a key held here, such as the test page's
 * throwaway testnet account. `./relay.ts` hands the same signed call to Veil's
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
  if (rpc.Api.isSimulationError(sim)) throw new Error(`The network refused this call: ${sim.error}`);

  let auth = sim.result?.auth ?? [];
  if (signAuth && auth.some(isWalletEntry)) {
    const expiration = sim.latestLedger + 200;
    const signed: xdr.SorobanAuthorizationEntry[] = [];
    for (const entry of auth) signed.push(isWalletEntry(entry) ? await signAuth(entry, expiration) : entry);
    tx = build(signed);
    sim = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) throw new Error(`The wallet's signatures were refused: ${sim.error}`);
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
  const prepared = rpc.assembleTransaction(tx, sim).build();
  prepared.sign(submitter);
  const sent = await server.sendTransaction(prepared);
  if (sent.status !== 'PENDING') throw new Error(`The network did not accept the transaction (${sent.status}).`);
  const done = await server.pollTransaction(sent.hash, { attempts: 60, sleepStrategy: () => 1000 });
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
