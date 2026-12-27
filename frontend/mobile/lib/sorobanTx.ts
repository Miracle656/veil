import { rejectionFromResult } from './networkErrors';
import { Horizon, Transaction, TransactionBuilder, Keypair, rpc as SorobanRpc } from '@stellar/stellar-sdk';

import './polyfills';
import { assertRoundTrips, simulationErrorMessage } from './simulationError';
import { inclusionFee } from './fees';
import { checkFee } from '../shared/lib/fees';
import { submitClassic as postClassic } from '../shared/lib/submitClassic';
import { failedOnLedger } from '../shared/lib/txFailed';
import { LOOK_LIMIT_MS, SEND_LIMIT_MS, SEQUENCE_USED_POLLS, UnconfirmedTransactionError, sequenceUsed, withTimeLimit } from '../shared/lib/txUnconfirmed';
import { applyTxDeadline } from '../shared/lib/txValidity';

type Check = (tx: Transaction) => void | Promise<void>;
/** Told just before it is sent: from then on it may go through. Throws to stop it there. */
type OnSending = (sent: { hash: string; until: number | null }) => void;

/**
 * Sign and submit a classic (non-Soroban) transaction through Horizon.
 *
 * Rebuilt rather than submitted as received, for the same reason the Soroban
 * path rebuilds: the router's sequence number can be stale seconds after
 * another transaction from the same account, and its fee bid is a guess at
 * whatever the network wanted when the quote was made. The memo is carried
 * over — on the classic side it is allowed, and it is how the aggregator marks
 * its own trades.
 */
async function submitClassic(
  upstream: Transaction,
  signer: Keypair,
  horizonUrl: string,
  check?: Check,
  onSending?: OnSending,
): Promise<string> {
  const server = new Horizon.Server(horizonUrl);
  const account = await server.loadAccount(upstream.source);

  const builder = new TransactionBuilder(account, {
    fee: inclusionFee(),
    networkPassphrase: upstream.networkPassphrase,
  });
  for (const op of upstream.toEnvelope().v1().tx().operations()) {
    builder.addOperation(op);
  }
  builder.addMemo(upstream.memo);
  await applyTxDeadline(builder, server);

  const tx = builder.build();
  await check?.(tx);
  tx.sign(signer);
  return postClassic(server, tx, (hash) => onSending?.({ hash, until: Number(tx.timeBounds!.maxTime) }));
}

/**
 * Sign a Soroban transaction XDR with the fee-payer key and submit it over RPC.
 *
 * The incoming XDR (e.g. from Soroswap's build endpoint) is treated as an
 * OPERATION carrier, not a finished envelope: upstream builders can hand back
 * a stale sequence number (their view lags right after another transaction
 * from the same account, e.g. the trustline opened moments earlier → txBadSeq
 * with zero fee charged) and a 100-stroop inclusion bid that mainnet surge
 * pricing rejects. So the operations are lifted into a locally-built
 * transaction: fresh sequence from the SAME RPC that will receive it, our
 * network-aware inclusion bid, and resources re-simulated from scratch.
 *
 * `check` is given the transaction as it will be signed, and throws to stop it there.
 *
 * Resolves with the transaction hash once the network reports success. Throws an
 * UnconfirmedTransactionError, with the hash, when it was sent and nobody said what
 * became of it: it may still go through.
 */
export async function signAndSubmitSorobanXdr(params: {
  xdr: string;
  signerSecret: string;
  rpcUrl: string;
  networkPassphrase: string;
  horizonUrl: string;
  /** What this is, for error messages. Defaults to the first caller, a swap. */
  flow?: string;
  check?: Check;
  onSending?: OnSending;
}): Promise<string> {
  const flow = params.flow ?? 'Swap';
  const rpc = new SorobanRpc.Server(params.rpcUrl);
  const signer = Keypair.fromSecret(params.signerSecret);

  const upstream = TransactionBuilder.fromXDR(params.xdr, params.networkPassphrase);
  if (!(upstream instanceof Transaction)) {
    throw new Error('What came back cannot be used, so nothing was sent.');
  }

  // Soroswap does not always hand back a Soroban transaction. With SDEX among
  // the quoted protocols the router may route through the classic order book
  // instead, and then `build` returns an ordinary pathPaymentStrictSend — with
  // a memo on it ("SoroswapAggregator-…"), which Soroban forbids outright:
  //
  //   Transaction contains a memo. Soroban transactions do not support memos.
  //
  // A classic transaction has nothing to simulate and no footprint to assemble.
  // It is signed and posted to Horizon, memo intact.
  const isSoroban = upstream.operations.every(
    (op) =>
      op.type === 'invokeHostFunction' ||
      op.type === 'extendFootprintTtl' ||
      op.type === 'restoreFootprint',
  );
  if (!isSoroban) {
    return submitClassic(upstream, signer, params.horizonUrl, params.check, params.onSending);
  }

  const source = await rpc.getAccount(upstream.source);
  const builder = new TransactionBuilder(source, {
    fee: inclusionFee(),
    networkPassphrase: params.networkPassphrase,
  });
  // Copy the raw XDR operations — this preserves the invocation and its auth
  // entries (source-account credentials stay valid: same source account).
  for (const op of upstream.toEnvelope().v1().tx().operations()) {
    builder.addOperation(op);
  }
  await applyTxDeadline(builder, new Horizon.Server(params.horizonUrl));
  const built = builder.build();

  // The footprint and resource fees have to be assembled before submit; the
  // simulation also revalidates the invocation against the current ledger.
  const encoded = built.toXDR();
  assertRoundTrips(encoded, params.networkPassphrase, flow);

  const sim = await rpc.simulateTransaction(built);
  if (SorobanRpc.Api.isSimulationError(sim)) {
    throw new Error(
      simulationErrorMessage({
        error: sim.error,
        flow,
        rpcUrl: params.rpcUrl,
        network: params.networkPassphrase.includes('Test') ? 'testnet' : 'mainnet',
        xdrLength: encoded.length,
      }),
    );
  }
  // As it stands in what is signed below. The figure that the node names beside it is not signed.
  checkFee(BigInt(built.fee) + sim.transactionData.build().resourceFee().toBigInt(), params.networkPassphrase);

  const assembled = SorobanRpc.assembleTransaction(built, sim).build();
  await params.check?.(assembled);
  assembled.sign(signer);
  const hash = assembled.hash().toString('hex');
  const until = Number(assembled.timeBounds!.maxTime);
  params.onSending?.({ hash, until });

  const lost = () => new UnconfirmedTransactionError('Transaction timed out — check its status manually', hash, until);
  const sendResult = await withTimeLimit(rpc.sendTransaction(assembled), SEND_LIMIT_MS).catch(() => {
    throw lost();
  });
  // A used sequence number can be this very transaction, taken by another node.
  const mayBeIn = sendResult.status === 'ERROR' && sequenceUsed(sendResult);
  if (sendResult.status === 'ERROR' && !mayBeIn) {
    throw new Error(
      rejectionFromResult(sendResult.errorResult)
    );
  }

  for (let attempt = 0; attempt < (mayBeIn ? SEQUENCE_USED_POLLS : 30); attempt += 1) {
    // A look that failed is not an answer: ask again.
    const result = await withTimeLimit(rpc.getTransaction(hash), LOOK_LIMIT_MS).catch(() => null);
    if (result && result.status !== SorobanRpc.Api.GetTransactionStatus.NOT_FOUND) {
      if (result.status !== SorobanRpc.Api.GetTransactionStatus.SUCCESS) {
        throw failedOnLedger(result, result.status);
      }
      return hash;
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }

  throw lost();
}
