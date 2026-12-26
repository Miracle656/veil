/**
 * Classic Stellar DEX swap — a Horizon path payment through the on-chain order
 * book. Unlike Soroswap (whose API + liquidity are mainnet-only), the SDEX runs
 * on testnet, so this is the swap engine used there. It self-sends via
 * pathPaymentStrictSend and auto-adds the destination trustline when missing.
 *
 * Liquidity still has to exist: if no offers bridge the pair, the path lookup
 * returns nothing and we surface a clear "no liquidity" error.
 */

import { Asset, Horizon, Keypair, Operation, TransactionBuilder } from '@stellar/stellar-sdk';

import { getNetwork } from './network';
import { inclusionFee } from './fees';
import { classicAsset, pathPaysOut, sameSwapAsset, type PathRecordAssets, type SwapAsset } from './swapAssets';
import { assertFeePayerCanCoverFee } from './feePayerCheck';
import type { PlatformFee } from './platformFee';
import { spendableNativeXlm } from './reserves';
import { canAffordSdexSwapFee } from './sdexSwapFeeAttach';
import { applyTxDeadline } from '../shared/lib/txValidity';

// Assets arrive as registry-checked code:issuer pairs (lib/swapAssets). This
// module used to keep its own code → issuer table — a third, unsynced copy of
// the registry — and resolve a symbol through it (#793).

type PathHop = { asset_type: string; asset_code?: string; asset_issuer?: string };
type PathRecord = PathRecordAssets & { destination_amount: string; path: PathHop[] };

function hopToAsset(h: PathHop): Asset {
  return h.asset_type === 'native' ? Asset.native() : new Asset(h.asset_code!, h.asset_issuer!);
}

/** The best path that pays out exactly `to` — never a path to another asset. */
function bestPathTo(records: unknown, to: SwapAsset): PathRecord | undefined {
  return (records as PathRecord[]).find((r) => pathPaysOut(r, to));
}

/** Best-effort quote: the destination amount for `amountIn` of `from`. */
export async function getSdexQuote(
  from: SwapAsset,
  amountIn: string,
  to: SwapAsset,
): Promise<{ amountOut: string; path: Asset[] } | null> {
  if (!(Number(amountIn) > 0) || sameSwapAsset(from, to)) return null;

  const server = new Horizon.Server(getNetwork().horizonUrl);
  try {
    const res = await server.strictSendPaths(classicAsset(from), amountIn, [classicAsset(to)]).call();
    const best = bestPathTo(res.records, to);
    if (!best) return null;
    return { amountOut: best.destination_amount, path: (best.path ?? []).map(hopToAsset) };
  } catch {
    return null;
  }
}

/** Does the account already trust (or issue) this asset? */
function trustsAsset(balances: Array<Record<string, unknown>>, asset: Asset): boolean {
  if (asset.isNative()) return true;
  return balances.some(
    (b) => b['asset_code'] === asset.getCode() && b['asset_issuer'] === asset.getIssuer(),
  );
}

/**
 * Execute an XLM↔asset swap on the classic DEX. Adds the destination trustline
 * first when missing, then a pathPaymentStrictSend to self. Returns the hash.
 */
export async function sdexSwap(params: {
  signerSecret: string;
  from: SwapAsset;
  amountIn: string;
  to: SwapAsset;
  slippageBps: number;
  /** The least to accept, as it was shown. Left out, it is worked out from the price as it is sent. */
  least?: string;
  /** The Veil fee that was shown, and null when none was. No other is taken. */
  veilFee: PlatformFee | null;
  /** Told the hash just before it is sent: from then on it may go through. */
  onSending?: (sent: { hash: string; until: number | null }) => void;
}): Promise<string> {
  const src = classicAsset(params.from);
  const dst = classicAsset(params.to);

  const network = getNetwork();
  const server = new Horizon.Server(network.horizonUrl);
  const kp = Keypair.fromSecret(params.signerSecret);

  await assertFeePayerCanCoverFee(kp.publicKey());

  const paths = await server.strictSendPaths(src, params.amountIn, [dst]).call();
  const best = bestPathTo(paths.records, params.to);
  if (!best) throw new Error('No DEX path for this pair — there is no liquidity bridging it.');

  if (params.least && Number(best.destination_amount) < Number(params.least)) {
    throw new Error('The price has moved since this was shown, so nothing was sent. Look at the new price, then try again.');
  }
  const destMin = params.least ?? (Number(best.destination_amount) * (1 - params.slippageBps / 10_000)).toFixed(7);
  const path = (best.path ?? []).map(hopToAsset);

  const account = await server.loadAccount(kp.publicKey());
  const builder = new TransactionBuilder(account, {
    fee: inclusionFee(),
    networkPassphrase: network.networkPassphrase,
  });

  // The order book pays out `dst`, so the account must trust it first.
  const addsTrustline = !trustsAsset(account.balances as unknown as Array<Record<string, unknown>>, dst);
  if (addsTrustline) {
    builder.addOperation(Operation.changeTrust({ asset: dst }));
  }

  builder.addOperation(
    Operation.pathPaymentStrictSend({
      sendAsset: src,
      sendAmount: params.amountIn,
      destination: kp.publicKey(),
      destAsset: dst,
      destMin,
      path,
    }),
  );

  // The Veil fee that was shown rides on this transaction as one more payment op — classic
  // operations only, and only when the swap pays in XLM: the fee is
  // denominated in what the account is already spending, so no second balance
  // or trustline is ever needed to carry it.
  //
  // Appended after the user's own operations, and dropped whenever the account
  // cannot cover it at the transaction's REAL cost — including the extra
  // operation's share of the fee bid and the 0.5 XLM reserve a changeTrust in
  // this same transaction locks (#1201). A fee nobody asked for must never
  // turn a swappable balance into a failed swap.
  const platformFee = src.isNative() ? params.veilFee : null;
  const accountLike = account as unknown as Parameters<typeof spendableNativeXlm>[0];
  if (
    platformFee &&
    canAffordSdexSwapFee({
      spendableXlm: spendableNativeXlm(accountLike),
      nativeAmountIn: params.amountIn,
      feeAmount: platformFee.amount,
      perOpBidStroops: Number(inclusionFee()),
      // Counted, never built: build() moves the account's sequence number
      // on, so building here and again below sent a number the network
      // had not reached and every such swap came back tx_bad_seq.
      opsWithoutFee: addsTrustline ? 2 : 1,
      addsTrustline,
    })
  ) {
    builder.addOperation(
      Operation.payment({
        destination: platformFee.destination,
        // Native has no issuer, and `new Asset('XLM', undefined)` is not it.
        asset: Asset.native(),
        amount: platformFee.amount,
      }),
    );
  }

  await applyTxDeadline(builder, server);
  const tx = builder.build();

  tx.sign(kp);
  const maxTime = Number(tx.timeBounds?.maxTime);
  params.onSending?.({ hash: tx.hash().toString('hex'), until: maxTime > 0 ? maxTime : null });
  const res = await server.submitTransaction(tx);
  return res.hash;
}
