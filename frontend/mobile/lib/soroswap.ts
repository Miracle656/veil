import {
  SoroswapSDK,
  SupportedNetworks,
  SupportedProtocols,
  TradeType,
  type QuoteResponse,
} from '@soroswap/sdk';
import { Asset, Horizon, Keypair, Operation, TransactionBuilder } from '@stellar/stellar-sdk';

import { inclusionFee } from './fees';
import { getNetwork, getNetworkName } from './network';
import { PriceMoved } from './priceMoved';
import { classicAsset, quoteMismatch, type SwapAsset } from './swapAssets';
import { assertFeePayerCanCoverFee } from './feePayerCheck';
import { submitClassic } from '../shared/lib/submitClassic';
import { applyTxDeadline } from '../shared/lib/txValidity';

const SOROSWAP_API_KEY = process.env['EXPO_PUBLIC_SOROSWAP_API_KEY']?.trim() || '';

/** Whether the *currently active* network is testnet. Read per call, not cached. */
function isTestnet(): boolean {
  return getNetworkName() === 'testnet';
}

function getSoroswapClient(): SoroswapSDK | null {
  if (!SOROSWAP_API_KEY) {
    return null;
  }
  // Built per call rather than memoised: the user can switch networks at
  // runtime, and a client pinned at module load would keep quoting the old one.
  return new SoroswapSDK({
    apiKey: SOROSWAP_API_KEY,
    defaultNetwork: isTestnet() ? SupportedNetworks.TESTNET : SupportedNetworks.MAINNET,
  });
}

export interface SwapQuote {
  amountOut: string;
  path: string[];
  protocols: string[];
  rawQuote: QuoteResponse | null;
  ttl: number; // unix timestamp when the quote expires
}

export interface SwapParams {
  /** SAC of the asset paid — derived from code:issuer (lib/swapAssets), never looked up by symbol. */
  tokenIn: string;
  /** SAC of the asset received, derived the same way. */
  tokenOut: string;
  amountIn: string; // in stroops / base units as string
  slippageBps: number; // e.g. 50 = 0.5%
  feePayerAddress: string;
}

/**
 * The outcome of asking the router. A `mismatch` — the router answered about
 * a different asset than the SACs it was asked for — is never shown as a
 * quote (#793).
 */
export type SoroswapQuoteResult =
  | { ok: true; quote: SwapQuote }
  | { ok: false; kind: 'unavailable' | 'no-route' | 'mismatch'; reason: string };

/** What the exchange says no with: the body of its answer, or the connection's own error when there was none. */
interface No {
  isAxiosError?: boolean;
  statusCode?: number;
  message?: unknown;
  errorCode?: unknown;
  extra?: { errorCode?: unknown };
}

/** Its no in words. An answer that names no status is a page of whoever stands before the exchange. */
function refusalOf(error: unknown): { kind: 'unavailable' | 'no-route'; reason: string } {
  const { isAxiosError, statusCode = 500, message } = (error ?? {}) as No;
  const says = (reason: string, kind: 'unavailable' | 'no-route' = 'unavailable') => ({ kind, reason });
  if (isAxiosError) return says('The exchange did not answer. Check your connection, then try again in a moment.');
  if (/no path/i.test(String(message))) return says('There is no way between these two coins just now.', 'no-route');
  if (/too small/i.test(String(message))) return says('This sum is too small to swap. Type a larger one.');
  if (statusCode === 429) return says('Too many people are asking the exchange just now. Try again in a moment.');
  if (statusCode >= 500) return says('The exchange is busy just now. Try again in a moment.');
  return says('The exchange cannot make this swap just now. Try again in a moment.');
}

/** What Soroswap's splitting contract and its router answer when less than the least would come back. */
export const UNDER_LEAST = [7, 507];

/** Whether the exchange does not build it because its price is another one by now. */
function hasMoved(error: unknown): boolean {
  const { statusCode, errorCode, extra } = (error ?? {}) as No;
  return statusCode === 409 || UNDER_LEAST.includes(Number(errorCode ?? extra?.errorCode));
}

/** Fetch a live swap quote from the Soroswap aggregator router. */
export async function getSoroswapQuote(params: SwapParams): Promise<SoroswapQuoteResult> {
  const client = getSoroswapClient();
  if (!client) {
    console.warn('[soroswap] EXPO_PUBLIC_SOROSWAP_API_KEY is missing; using SDEX fallback');
    return {
      ok: false,
      kind: 'unavailable',
      reason: 'Swaps are unavailable: this build has no Soroswap API key configured.',
    };
  }

  let result: QuoteResponse;
  try {
    result = await client.quote({
      assetIn: params.tokenIn,
      assetOut: params.tokenOut,
      amount: BigInt(params.amountIn),
      tradeType: TradeType.EXACT_IN,
      protocols: [
        SupportedProtocols.SOROSWAP,
        SupportedProtocols.AQUA,
        SupportedProtocols.SDEX,
      ],
      slippageBps: params.slippageBps,
    });
  } catch (err) {
    console.warn('[soroswap] getQuote failed:', err);
    return { ok: false, ...refusalOf(err) };
  }

  if (!result?.amountOut)
    return { ok: false, kind: 'no-route', reason: 'Soroswap found no route for this pair.' };
  if (!/^\d+$/.test(String(result.amountOut)))
    return { ok: false, kind: 'unavailable', reason: 'The exchange gave a price that cannot be read. Try again in a moment.' };
  if (quoteMismatch(result, params.tokenIn, params.tokenOut))
    return { ok: false, kind: 'mismatch', reason: 'The exchange gave a price for other coins than these two. Try again in a moment.' };

  const routePlan = result.routePlan ?? [];
  return {
    ok: true,
    quote: {
      amountOut: result.amountOut.toString(),
      path: routePlan.flatMap((r) => r.swapInfo.path),
      protocols: [...new Set(routePlan.map((r) => r.swapInfo.protocol))],
      rawQuote: result,
      ttl: Date.now() + 30_000, // 30-second TTL
    },
  };
}

/**
 * Build an assembled Soroswap swap XDR ready for passkey signing.
 * Returns null on failure (caller should fall back to classic SDEX).
 */
/** A swap the router could not build, carrying the reason it gave. */
export class SoroswapBuildError extends Error {
  readonly cause: unknown;

  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = 'SoroswapBuildError';
    this.cause = cause;
  }
}

/**
 * Build the swap from the quote the user reviewed — not a fresh one, which
 * could route differently from what was shown.
 */
export async function buildSoroswapSwapXdr(
  quote: QuoteResponse,
  feePayerAddress: string
): Promise<string> {
  const client = getSoroswapClient();
  if (!client) {
    // No API key configured, so the router is unreachable. Say that rather
    // than reporting it as a failed build — it is a deployment gap, not
    // something the user did.
    throw new SoroswapBuildError(
      'Swaps are unavailable: this build has no Soroswap API key configured.'
    );
  }

  await assertFeePayerCanCoverFee(feePayerAddress);

  try {
    const build = await client.build({
      quote,
      from: feePayerAddress,
      to: feePayerAddress,
    });

    return build.xdr;
  } catch (err) {
    console.warn('[soroswap] buildSwapXdr failed:', err);
    throw hasMoved(err) ? new PriceMoved() : new SoroswapBuildError(`${refusalOf(err).reason} Nothing was sent.`, err);
  }
}

/**
 * Make sure the spending account trusts the asset a swap will pay out. The
 * Soroswap router refuses to build a swap whose receiver lacks the destination
 * trustline ("Missing trustline in G… for asset: X"), and SAC payouts to a
 * G-account need one regardless. No-op for XLM and already-trusted assets.
 * The asset is the registry-checked code:issuer the swap was quoted for — the
 * same pair its SAC was derived from — so the trustline always matches what
 * the router delivers. It used to be looked up by code in Soroswap's token
 * list, which would trust whichever issuer that list happened to name (#793).
 * Note: a new trustline locks a further 0.5 XLM of base reserve.
 * Throws an UnconfirmedTransactionError when nobody said whether it went through.
 */
export async function ensureSwapOutTrustline(signerSecret: string, to: SwapAsset): Promise<void> {
  if (!to.issuer || isTestnet()) return;
  const asset = classicAsset(to);

  const network = getNetwork();
  const server = new Horizon.Server(network.horizonUrl);
  const kp = Keypair.fromSecret(signerSecret);
  const account = await server.loadAccount(kp.publicKey());
  const trusted = (account.balances as unknown as Array<Record<string, unknown>>).some(
    (b) => b['asset_code'] === asset.getCode() && b['asset_issuer'] === asset.getIssuer()
  );
  if (trusted) return;

  const builder = new TransactionBuilder(account, {
    fee: inclusionFee(),
    networkPassphrase: network.networkPassphrase,
  }).addOperation(Operation.changeTrust({ asset }));
  await applyTxDeadline(builder, server);
  const tx = builder.build();
  tx.sign(kp);
  await submitClassic(server, tx);
}
