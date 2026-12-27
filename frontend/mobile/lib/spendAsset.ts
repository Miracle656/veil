import { Horizon } from '@stellar/stellar-sdk';

import { balanceUnits, freeXlm, type HorizonAccount } from '../shared/lib/yield/spending';
import { formatUnits } from '../shared/lib/yield/units';
import { fetchContractAssetBalance, getFeePayerAddress } from './activity';
import { isWalletDeployed, sendAssetFromContract } from './contractSpend';
import { deployWalletIfNeeded, type DeployFn } from './deployWallet';
import { XLM_FOR, assertFeePayerCanCoverFee } from './feePayerCheck';
import { inclusionFee } from './fees';
import { getNetwork } from './network';
import { requirePasskey } from './passkey';
import { fetchPlatformFee, type PlatformFee } from './platformFee';
import { sendPayment, toStroops, type OnSending } from './sendPayment';
import { requireSigner } from './signer';
import { getWalletAddress } from './walletStore';

/**
 * Send an asset, choosing the source the way the send screen does.
 *
 * A Veil wallet holds the same asset in two places — the contract's own SAC
 * balance and the fee-payer's classic trustline — and which one a transfer
 * should leave from is a real decision with real consequences. Extracted here
 * so that decision exists once: a second screen reimplementing it would drift,
 * and the failure mode of drift in money-moving code is that two buttons
 * labelled the same thing spend from different accounts.
 *
 * `deploy` is injected because it comes from the wallet provider's context and
 * this module cannot reach a hook. It is only ever called when the contract is
 * the source and is not yet on chain, since __check_auth cannot run against a
 * counterfactual address.
 */

/**
 * The wallet as a whole holds less than the amount. Carries what it does hold,
 * so a screen can offer to send that instead.
 */
export class NotEnoughToSend extends Error {
  constructor(
    readonly available: number,
    readonly requested: number,
    readonly code: string,
  ) {
    super(`Your wallet holds ${available.toLocaleString('en-US', { maximumFractionDigits: 7 })} ${code}, less than ${requested}.`);
    this.name = 'NotEnoughToSend';
  }
}

// Removed NeedsXlmForFee (now handled by feePayerCheck)

function fmt(n: number): string {
  return n.toLocaleString('en-US', { maximumFractionDigits: 7 });
}

type Issued = { code: string; issuer: string };

/** What a payment of the spending account has to keep free for the network: its own part, and Veil's fee beside it. */
const forPaying = (): bigint => 2n * BigInt(inclusionFee());

/**
 * What the spending account can send, in units: of XLM what is free after the network's
 * fee. Null for an issued asset it has no trustline for (and so cannot hold at all).
 */
async function canSend(feePayer: string, asset?: Issued): Promise<bigint | null> {
  const account = (await new Horizon.Server(getNetwork().horizonUrl).loadAccount(feePayer)) as unknown as HorizonAccount;
  const line = asset && account.balances?.find((b) => b.asset_code === asset.code && b.asset_issuer === asset.issuer);
  if (asset && !line) return null;
  const free = line ? balanceUnits(line.balance) - balanceUnits(line.selling_liabilities) : freeXlm(account) - forPaying();
  return free > 0n ? free : 0n;
}

/**
 * What `spendAsset` would charge for this payment, without sending anything.
 *
 * Exists so a screen can show the fee before the passkey prompt. A charge the
 * user only discovers in their transaction history is not a fee, it is a
 * surprise — and the amount shown has to be the amount taken, so the decision
 * is made the same way in both places.
 *
 * Read-only, and it mirrors the branch below: the smart wallet pays no fee
 * because a Soroban transaction has no room for a second operation, so only a
 * payment from the spending account can carry one. If that branch changes,
 * this has to change with it — hence the comment on both.
 */
export async function previewSpendFee(params: {
  amount: string;
  asset?: Issued;
  /** A payment Veil has chosen to carry free, such as airtime until 31 December. */
  noVeilFee?: boolean;
}): Promise<PlatformFee | null> {
  const { amount, asset } = params;
  if (params.noVeilFee) return null;
  const amountNumber = Number(amount);
  if (!Number.isFinite(amountNumber) || amountNumber <= 0) return null;

  const feePayer = await getFeePayerAddress().catch(() => null);
  if (!feePayer) return null;

  const stored = await getWalletAddress().catch(() => null);
  const contract = stored?.startsWith('C') ? stored : null;
  const inWallet = contract ? await fetchContractAssetBalance(contract, asset).catch(() => 0) : 0;

  // The free path: the smart wallet can cover it alone.
  if (contract && inWallet > 0 && amountNumber <= inWallet) return null;

  const fee = await fetchPlatformFee(asset?.code ?? 'XLM', amountNumber);
  if (!fee) return null;

  const inSpending = await canSend(feePayer, asset).catch(() => null);

  // Not shown when it will not be charged.
  if ((inSpending ?? 0n) < toStroops(amount) + toStroops(fee.amount)) return null;
  return fee;
}

export async function spendAsset(params: {
  to: string;
  /** Whole units, as typed. */
  amount: string;
  /** Omit for native XLM. */
  asset?: Issued;
  deploy: DeployFn;
  /** The fee that was shown (previewSpendFee), and null when none was. No other is taken. */
  veilFee: PlatformFee | null;
  /** Told just before the payment itself is sent, not before money is moved together for it, with the fee that is signed in it. */
  onSending?: (sent: Parameters<OnSending>[0] & { fee: PlatformFee | null }) => void;
}): Promise<string> {
  const { to, amount, asset, deploy, onSending } = params;
  const wanted = toStroops(amount);
  const code = asset?.code ?? 'XLM';

  const feePayer = await getFeePayerAddress();
  if (!feePayer) throw new Error('This device has no spending key.');
  const stored = await getWalletAddress().catch(() => null);
  const contract = stored?.startsWith('C') ? stored : null;

  // Every path below is a transaction whose source — and fee payer — is the
  // spending account, including a transfer out of the smart wallet. If it
  // cannot cover the fee bid above its reserve, the network refuses with
  // tx_insufficient_balance, which reads as "not enough USDC" to anyone
  // holding plenty. Say what is actually missing, before building anything.
  await assertFeePayerCanCoverFee(feePayer);

  const inWallet = contract ? toStroops((await fetchContractAssetBalance(contract, asset)).toFixed(7)) : 0n;

  // Prefer the contract when it can cover the amount: it is the wallet the
  // user believes they are spending from, and the fee payer is plumbing.
  if (contract && inWallet > 0n && wanted <= inWallet) {
    // With the public key it was made from, resolved and checked against the
    // address — see lib/deployWallet.ts for why the SDK alone could not.
    await deployWalletIfNeeded(deploy, contract);
    // The passkey prompt raised inside this call IS the security gate — it
    // signs the Soroban authorization entry that __check_auth verifies on
    // chain, rather than merely proving presence.
    return sendAssetFromContract(contract, to, amount, asset, onSending && ((sent) => onSending({ ...sent, fee: null })));
  }

  const inSpending = await canSend(feePayer, asset);
  if (inSpending === null) {
    throw new Error(
      inWallet > 0n
        ? `Your smart wallet holds ${fmt(Number(formatUnits(inWallet)))} ${code}, less than ${amount}, and your spending account can't hold ${code} yet.`
        : `This wallet has no ${code} to send.`,
    );
  }

  let passkeyShown = false;

  // Neither account covers it alone. A balance split across the two used to
  // fall through to the spending account regardless, which then failed on
  // chain with the money plainly in the wallet. Move the shortfall across
  // first — the same passkey-authorised transfer a send uses — then pay.
  if (inSpending < wanted) {
    // Moving XLM, and making the wallet for it, takes some of what the account has, so that
    // is moved too. Without an answer there is room for the making.
    const made = !!contract && (await isWalletDeployed(contract).catch(() => false));
    const costs = asset ? 0n : XLM_FOR.moving + (made ? 0n : XLM_FOR.making);
    const most = inWallet > costs ? inSpending + inWallet - costs : inSpending;
    if (!contract || most < wanted) throw new NotEnoughToSend(Number(formatUnits(most)), Number(amount), code);
    // Of another coin, the payment that comes after it needs XLM as well.
    await deployWalletIfNeeded(deploy, contract, XLM_FOR.moving + (asset ? forPaying() : 0n));
    await sendAssetFromContract(contract, feePayer, formatUnits(wanted - inSpending + costs), asset);
    passkeyShown = true;

    // Confirmed on Soroban; Horizon, which the payment below reads, can lag
    // a few seconds behind, or not answer one time.
    let arrived = false;
    for (let i = 0; i < 10 && !arrived; i++) {
      arrived = ((await canSend(feePayer, asset).catch(() => null)) ?? 0n) >= wanted;
      if (!arrived) await new Promise((r) => setTimeout(r, 1500));
    }
    if (!arrived) {
      throw new Error(
        `The ${code} moved into your spending account but has not shown up yet. Wait a moment, then pay again.`,
      );
    }
  }

  // Fee-payer path. The passkey here is a presence gate: the transaction is
  // signed by the fee-payer keypair, so the assertion proves the person is
  // there rather than authorising the transfer itself. Skipped when the move
  // above has just asked for it.
  if (!passkeyShown) await requirePasskey();
  const signer = await requireSigner();

  // The fee rides only on this path, and that is a product decision as much
  // as a technical one.
  //
  // Technically: a transaction may hold at most one Soroban operation, so a
  // SAC transfer out of the smart wallet above has no room for a second op,
  // and charging there would mean a separate transaction — a second passkey
  // prompt, and a window where one settles and the other does not.
  //
  // So spending from the smart wallet is free, and spending from the
  // spending account carries the fee. Since `spendAsset` prefers the wallet
  // whenever it can cover the amount, free is the ordinary case.
  //
  // Null whenever anything is wrong — unset, unreachable, malformed. A fee is
  // a payment the user did not ask for, and no fee is always a better answer
  // than a blocked transaction or a guessed amount.
  // Denominated in whatever is being sent, so affording the payment means
  // affording the fee: no second balance, no extra trustline, and no way for
  // a missing fee asset to take the real payment down with it.
  const asked = params.veilFee;
  // Not charged when the balance would not cover both. Losing the thing
  // they came to do, in order to collect ten cents, is a bad trade.
  const fee = asked && inSpending >= wanted + toStroops(asked.amount) ? asked : null;

  const result = await sendPayment(
    to,
    amount,
    signer,
    undefined,
    asset,
    undefined,
    fee ?? undefined,
    onSending && ((sent) => onSending({ ...sent, fee })),
  );
  return result.hash;
}
