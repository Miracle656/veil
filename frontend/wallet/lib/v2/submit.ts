/**
 * Submit one contract call through an account that is not the wallet.
 *
 * A v2 wallet authorises with signed authorization entries, so anybody can be
 * the transaction's source and pay its fee. For a private account that is the
 * point: it never has a G account of its own, because the source of a
 * transaction is public and would tie its accounts together.
 *
 * In the test page the submitter is a throwaway testnet account. In production
 * it is a shared relayer.
 */

import {
  BASE_FEE,
  Operation,
  TransactionBuilder,
  rpc,
  xdr,
  type Keypair,
} from '@stellar/stellar-sdk';

export type Receipt = {
  hash: string;
  feeXlm: number;
  instructions: number;
  txBytes: number;
  returnValue?: xdr.ScVal;
};

/** Signs one wallet authorization entry, valid until `expirationLedger`. */
export type AuthSigner = (
  entry: xdr.SorobanAuthorizationEntry,
  expirationLedger: number,
) => Promise<xdr.SorobanAuthorizationEntry>;

export type Call = { contract: string; fn: string; args: xdr.ScVal[] };

const isWalletEntry = (entry: xdr.SorobanAuthorizationEntry) =>
  entry.credentials().switch().value === xdr.SorobanCredentialsType.sorobanCredentialsAddress().value;

export async function submitThrough(
  server: rpc.Server,
  networkPassphrase: string,
  submitter: Keypair,
  call: Call,
  signAuth?: AuthSigner,
): Promise<Receipt> {
  const build = async (auth?: xdr.SorobanAuthorizationEntry[]) =>
    new TransactionBuilder(await server.getAccount(submitter.publicKey()), {
      fee: BASE_FEE,
      networkPassphrase,
    })
      .addOperation(
        Operation.invokeContractFunction({ contract: call.contract, function: call.fn, args: call.args, auth }),
      )
      .setTimeout(180)
      .build();

  let tx = await build();
  let sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`The network refused this call: ${sim.error}`);

  const entries = sim.result?.auth ?? [];
  if (signAuth && entries.some(isWalletEntry)) {
    const expiration = sim.latestLedger + 200;
    const signed: xdr.SorobanAuthorizationEntry[] = [];
    for (const entry of entries) signed.push(isWalletEntry(entry) ? await signAuth(entry, expiration) : entry);
    // Simulate again with the real signatures, so the footprint and budget
    // include what the wallet's own signature check costs.
    tx = await build(signed);
    sim = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) throw new Error(`The wallet's signatures were refused: ${sim.error}`);
  }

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
