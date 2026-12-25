/**
 * What the wallet has lent in Blend's pools in an asset that Yield does not lend. The
 * app's Earn tab lent XLM too, in Fixed V2, before Yield took its place. Yield shows
 * the USDC there (services/yield.ts); this shows everything else, on both networks,
 * and only takes it out.
 *
 * It also looks under the keys this phone kept when the wallet moved to another
 * spending account (lib/walletStore.ts): what those lent, in any asset, comes out to
 * the account in use now. The old key signs for it, and the account in use pays the fee.
 */
import { Address, Keypair, scValToNative, type Operation, type Transaction } from '@stellar/stellar-sdk';

import { getRetiredFeePayerSecrets } from '../lib/walletStore';
import { requirePasskey } from '../shared/lib/passkeyAuth';
import { getFeePayerKeypair } from '../shared/lib/passkeySigner';
import { buildBlendSubmit, loadPool, withdrawAllRequest } from '../shared/lib/blend';
import { verifiedCodeForContract } from '../shared/lib/blendReserves';
import { getNetwork } from '../shared/lib/network';
import { signAndSubmitSorobanXdr } from '../shared/lib/sorobanTx';
import { checkPoolTransaction } from '../shared/lib/yield/check';
import { freeInPool, takeOutPlan, type TakeOutPlan } from '../shared/lib/yield/free';
import { placesOn } from '../shared/lib/yield/places';
import { feeOf, requireXlm } from '../shared/lib/yield/ready';
import { readSpendingFunds } from '../shared/lib/yield/spending';
import { act, type Ended, type Ticket, type Told } from './act';
import { reading, spendingAccount } from './read';

/** Blend's request to take out (pool/src/pool/actions.rs). */
const WITHDRAW = 1;

export interface LentBefore extends Ticket {
  /** The pool's contract, and its name. */
  pool: string;
  poolName: string;
  /** What is lent, by its contract, and its code by Veil's own list: "XLM". */
  asset: string;
  code: string;
  /** What it is worth now, interest included, in units with 7 decimals. */
  held: bigint;
  /** What of it the pool can pay now. */
  now: bigint;
  /** The old spending account that lent it, when it is not the one in use. */
  owner?: string;
}

const AN_OLD_ACCOUNT = 'your old spending account';

/** The keys kept from before that are not the one in use. Rejects when the phone could not read them. */
async function oldKeys(account: string): Promise<Keypair[]> {
  const keys = (await getRetiredFeePayerSecrets()).flatMap((secret) => {
    try {
      return [Keypair.fromSecret(secret)];
    } catch {
      return [];
    }
  });
  return keys.filter((key) => key.publicKey() !== account);
}

async function look(pool: string, asset: string, account: string): Promise<{ held: bigint; plan: TakeOutPlan }> {
  const loaded = await loadPool(pool);
  const reserve = loaded.reserves.get(asset);
  const held = reserve ? (await loaded.loadUser(account)).getSupply(reserve) : 0n;
  return { held, plan: takeOutPlan(held, reserve && held > 0n ? await freeInPool(pool, asset, reserve) : 0n) };
}

/** `unread`: the pools that did not answer, by name. What is in them is not known, so say so. */
export function readLentBefore(): Promise<{ lent: LentBefore[]; unread: string[] }> {
  return reading(async (network) => {
    const account = await spendingAccount();
    if (!account) return { lent: [], unread: [] };
    const { asset: yields, places } = placesOn(network.name);
    const unread: string[] = [];
    const old = await oldKeys(account).catch(() => {
      unread.push(AN_OLD_ACCOUNT);
      return [];
    });
    const found = await Promise.all(
      places
        .filter(({ kind }) => kind === 'pool')
        .map(async ({ id, name }): Promise<LentBefore[]> => {
          try {
            const pool = await loadPool(id);
            const people = await Promise.all([account, ...old.map((key) => key.publicKey())].map(async (person) => ({ person, user: await pool.loadUser(person) })));
            // What the account in use has there in Yield's own coin is on Yield's list already.
            const others = people.flatMap(({ person, user }) =>
              [...pool.reserves.values()].filter((reserve) => (person !== account || reserve.assetId !== yields.contract) && user.getSupply(reserve) > 0n).map((reserve) => ({ person, reserve, held: user.getSupply(reserve) })),
            );
            return await Promise.all(
              others.map(async ({ person, reserve, held }) => {
                const { assetId: asset } = reserve;
                return {
                  network: network.name,
                  account,
                  pool: id,
                  poolName: person === account ? name : `${name}, by ${AN_OLD_ACCOUNT}`,
                  ...(person !== account && { owner: person }),
                  asset,
                  code: verifiedCodeForContract(asset, network.name, network.networkPassphrase) ?? `${asset.slice(0, 4)}…${asset.slice(-4)}`,
                  held,
                  now: takeOutPlan(held, await freeInPool(id, asset, reserve)).amount,
                };
              }),
            );
          } catch {
            unread.push(name);
            return [];
          }
        }),
    );
    return { lent: found.flat(), unread };
  });
}

export interface TookOut {
  /** What came out: what the pool was asked for, and with all of it the last interest too. */
  amount: bigint;
  /** What the pool could not pay now. */
  left: bigint;
}

/** In stroops: 5 XLM, as shared/lib/yield/check.ts has it for taking out. */
const MOST_FEE = 50_000_000n;

/**
 * The last look at what an old key signs on mainnet: one call of that pool, for that
 * asset and amount, out of the old account and to the one in use, and nothing else.
 */
function checkOldTakeOut(tx: Transaction, { pool, asset, owner, to, amount }: { pool: string; asset: string; owner: string; to: string; amount: bigint }): void {
  let asShown = false;
  try {
    const [op] = tx.operations as Operation.InvokeHostFunction[];
    const call = op.func.invokeContract();
    const [from, spender, receiver, requests, ...more] = call.args().map((arg): unknown => scValToNative(arg));
    const [request, ...others] = requests as { address: string; amount: bigint; request_type: number }[];
    const [auth, ...auths] = op.auth ?? [];
    const root = auth.rootInvocation();
    asShown =
      tx.source === owner &&
      tx.operations.length === 1 &&
      (op.source === undefined || op.source === owner) &&
      Address.fromScAddress(call.contractAddress()).toString() === pool &&
      call.functionName().toString() === 'submit' &&
      from === owner && spender === owner && receiver === to && more.length === 0 && others.length === 0 &&
      request.address === asset && request.amount === amount && request.request_type === WITHDRAW &&
      auths.length === 0 &&
      auth.credentials().switch().name === 'sorobanCredentialsSourceAccount' &&
      root.function().contractFn().toXDR('base64') === call.toXDR('base64') &&
      root.subInvocations().length === 0;
  } catch {
    // Not a shape Veil builds.
  }
  if (!asShown) throw new Error('The transaction was not the one shown, so it was not signed and nothing was sent.');
  if (BigInt(tx.fee) > MOST_FEE) throw new Error('The network fee asked for is far more than this costs. It was not signed and nothing was sent.');
}

/** Takes all of it out, or what the pool can pay now, to the spending account: one transaction, one passkey. */
export function takeOutLentBefore(one: LentBefore, told: Told<TookOut>): Promise<Ended<TookOut>> {
  return act({ network: one.network, account: one.account }, told, async () => {
    const net = getNetwork();
    const payer = getFeePayerKeypair();
    const account = payer.publicKey();
    const { owner = account } = one;
    const signer = owner === account ? payer : (await oldKeys(account)).find((key) => key.publicKey() === owner);
    if (!signer) throw new Error('This phone does not have the key of that old account any more, so nothing was sent.');
    const build = async () => {
      const { held, plan } = await look(one.pool, one.asset, owner);
      if (held <= 0n) throw new Error('Nothing of yours is in that place.');
      if (plan.amount <= 0n) {
        throw new Error(`Everything in ${one.poolName} is lent out just now, so nothing can come out until borrowers repay or others lend more. Nothing was sent.`);
      }
      const request = plan.all ? withdrawAllRequest(one.asset, held) : { request_type: WITHDRAW, address: one.asset, amount: plan.amount };
      const xdr = await buildBlendSubmit({ poolId: one.pool, sourceAddress: owner, fromAddress: owner, toAddress: account, spenderAddress: owner, requests: [request] });
      return { xdr, asked: request.amount, value: { amount: plan.amount, left: held - plan.amount } };
    };
    const first = await build();
    const funds = await readSpendingFunds(account).catch(() => undefined);
    if (funds) requireXlm(funds, feeOf(first.xdr, net), ' for the network fee.');
    if (owner !== account && one.asset === placesOn(net.name).asset.contract && funds && !funds.canHold) throw new Error('Your spending account cannot hold USDC yet, so nothing was sent. Turn USDC on first.');
    await requirePasskey();
    // Read again just before it is signed: the prompt may have been open for a while.
    const { xdr, asked, value } = await build();
    const hash = await signAndSubmitSorobanXdr({
      xdr,
      signerSecret: signer.secret(),
      // The old account has only what the network locks, so the one in use pays.
      ...(owner !== account && { sponsorSecret: payer.secret() }),
      rpcUrl: net.rpcUrl,
      networkPassphrase: net.networkPassphrase,
      ...(net.name === 'mainnet' && { check: (tx) => owner !== account ? checkOldTakeOut(tx, { pool: one.pool, asset: one.asset, owner, to: account, amount: asked }) : checkPoolTransaction(tx, { action: 'take-out', pool: one.pool, asset: one.asset, account, amount: asked }) }),
    });
    return { hash, value };
  });
}
