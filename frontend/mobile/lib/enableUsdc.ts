/**
 * Add a USDC trustline to the wallet's classic account, so it can be paid.
 *
 * Stellar will not deliver a non-native asset to an account that does not
 * already trust it. A payer gets `op_no_trust` and the payment fails, which is
 * how a wallet that "works" ends up rejecting somebody's salary.
 *
 * This is deliberately the user's own operation, signed with the user's own
 * key on their own device. The alternative — a sponsored trustline posted by
 * Veil — needs both the sponsor's signature and the user's in one transaction,
 * which means a co-signing service. That is the right long-term design and it
 * is not a thing to build the week of a payout.
 *
 * The 0.5 XLM this locks is a refundable reserve, not a fee: removing the
 * trustline later returns it.
 */

import {
  Asset,
  BASE_FEE,
  Horizon,
  Operation,
  TransactionBuilder,
  Keypair,
} from '@stellar/stellar-sdk';

import { emptyPoolLines, freedWith } from '../shared/lib/pools/list';
import { buildInTime } from './networkTime';
import { getNetwork, getNetworkName } from './network';
import { getSignerSecret } from './walletStore';
import { usdcIssuerFor } from './receiveReadiness';
import { getAssetIssuer } from './assets';
import { TRUSTLINE_RESERVE_COST_XLM } from './reserves';
import { FeePayerNotFunded, FeePayerShort, XLM_FOR, inXlm } from './feePayerCheck';
import { inclusionFee } from './fees';
import { freeXlm } from '../shared/lib/yield/spending';

export class MissingTrustline extends Error {
  constructor(readonly assetCode: string = 'USDY') {
    super(
      `You need to enable ${assetCode} to hold it. Adding a trustline requires 0.5 XLM of refundable reserve.`,
    );
    this.name = 'MissingTrustline';
  }
}

export class NonZeroBalanceError extends Error {
  constructor(readonly balance: string, readonly assetCode: string) {
    super(
      `Cannot remove ${assetCode} trustline: balance is ${balance} (must be 0 to remove and reclaim ${TRUSTLINE_RESERVE_COST_XLM} XLM reserve).`,
    );
    this.name = 'NonZeroBalanceError';
  }
}

/**
 * Add a trustline for the specified asset (USDC, USDY, etc.) to the wallet's classic account.
 * Issuer is verified against the asset registry (V176).
 *
 * Resolves with the transaction hash, or with `null` when the trustline is
 * already there — an existing trustline is success, not an error. `approve` is
 * asked before it is signed, once it is known that the account has the XLM for it.
 */
export async function enableTrustline(assetCode: string, approve?: () => Promise<void>): Promise<string | null> {
  const secret = await getSignerSecret();
  if (!secret) throw new Error('This device has no signing key for the classic account.');

  const upperCode = assetCode.toUpperCase();
  const networkName = getNetworkName();
  
  let issuer: string | null = null;
  if (upperCode === 'USDC') {
    issuer = usdcIssuerFor(networkName);
  } else {
    issuer = getAssetIssuer(upperCode, networkName);
  }

  if (!issuer) {
    throw new Error(`Unregistered asset code "${assetCode}". Cannot verify issuer against registry.`);
  }

  const network = getNetwork();
  const kp = Keypair.fromSecret(secret);
  const asset = new Asset(upperCode, issuer);
  const server = new Horizon.Server(network.horizonUrl);

  let account: Awaited<ReturnType<typeof server.loadAccount>>;
  try {
    account = await server.loadAccount(kp.publicKey());
  } catch (err) {
    const status = (err as { response?: { status?: number } })?.response?.status;
    if (status === 404) throw new FeePayerNotFunded(kp.publicKey(), inXlm(XLM_FOR.turningOn));
    throw err;
  }

  const balances = account.balances as Array<{
    asset_type: string;
    asset_code?: string;
    asset_issuer?: string;
    balance: string;
  }>;

  const already = balances.some(
    (b) => b.asset_code === upperCode && b.asset_issuer === asset.issuer,
  );
  if (already) return null;

  const free = freeXlm(account);
  if (free < XLM_FOR.turningOn) throw new FeePayerShort(kp.publicKey(), inXlm(free), inXlm(XLM_FOR.turningOn));
  await approve?.();

  const tx = await buildInTime(
    new TransactionBuilder(account, {
    fee: inclusionFee(),
    networkPassphrase: network.networkPassphrase,
  })
    .addOperation(Operation.changeTrust({ asset })),
    server,
  );

  tx.sign(kp);
  const res = await server.submitTransaction(tx);
  return res.hash;
}

/**
 * Add the canonical USDC trustline to the wallet's classic account.
 */
export async function enableUsdc(approve?: () => Promise<void>): Promise<string | null> {
  return enableTrustline('USDC', approve);
}

/**
 * Add the Ondo USDY trustline to the wallet's classic account (verified issuer: GAJMPX5NBOG6TQFPQGRABJEEB2YE7RFRLUKJDZAZGAD5GFX4J7TADAZ6).
 */
export async function enableUsdy(): Promise<string | null> {
  return enableTrustline('USDY');
}

/**
 * Add the Tether USDT0 trustline to the wallet's classic account (verified issuer: GATISXX6BZ6NC7IKQBY37CJD4SOZL3CYZJWXEDG6JVIY4WBS6KXJHN6Q).
 */
export async function enableUsdt0(): Promise<string | null> {
  return enableTrustline('USDT0');
}

/**
 * Remove a trustline for an asset when its balance is zero.
 * Setting the trustline limit to 0 removes it and returns 0.5 XLM reserve to the account.
 *
 * The line of a pool that uses the asset and has nothing left in it goes first, in the same transaction, and returns
 * 1 XLM: the network keeps the asset's line until then. Gives the XLM that is free again.
 */
export async function removeTrustline(assetCode: string): Promise<{ hash: string; freedXlm: number }> {
  const secret = await getSignerSecret();
  if (!secret) throw new Error('This device has no signing key for the classic account.');

  const upperCode = assetCode.toUpperCase();
  const networkName = getNetworkName();

  let issuer: string | null = null;
  if (upperCode === 'USDC') {
    issuer = usdcIssuerFor(networkName);
  } else {
    issuer = getAssetIssuer(upperCode, networkName);
  }

  if (!issuer) {
    throw new Error(`Unregistered asset code "${assetCode}". Cannot verify issuer against registry.`);
  }

  const network = getNetwork();
  const kp = Keypair.fromSecret(secret);
  const asset = new Asset(upperCode, issuer);
  const server = new Horizon.Server(network.horizonUrl);

  const account = await server.loadAccount(kp.publicKey());
  const balances = account.balances as Array<{
    asset_type: string;
    asset_code?: string;
    asset_issuer?: string;
    balance: string;
    buying_liabilities?: string;
    selling_liabilities?: string;
    liquidity_pool_id?: string;
  }>;

  const line = balances.find(
    (b) => b.asset_code === upperCode && b.asset_issuer === asset.issuer,
  );
  if (!line) {
    throw new Error(`No trustline found for ${upperCode}.`);
  }

  const balNum = Number(line.balance);
  if (!Number.isFinite(balNum)) {
    throw new Error(
      `Could not read the ${upperCode} balance ("${line.balance}"), so the trustline was not removed. Refresh and try again.`,
    );
  }
  if (balNum > 0) {
    throw new NonZeroBalanceError(line.balance, upperCode);
  }
  // Open DEX offers hold liabilities against the line, and Stellar refuses to
  // remove a trustline while any remain, even at a zero balance.
  if (Number(line.buying_liabilities ?? 0) > 0 || Number(line.selling_liabilities ?? 0) > 0) {
    throw new Error(
      `Cannot remove ${upperCode} trustline: you still have open offers on this asset. Cancel them first, then remove the trustline.`,
    );
  }

  const builder = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: network.networkPassphrase });
  const poolLines = emptyPoolLines(balances, { code: upperCode, issuer });
  for (const line of [...poolLines, asset]) builder.addOperation(Operation.changeTrust({ asset: line, limit: '0' }));
  const tx = await buildInTime(builder, server);

  tx.sign(kp);
  const res = await server.submitTransaction(tx);
  return { hash: res.hash, freedXlm: freedWith(poolLines.length) };
}

