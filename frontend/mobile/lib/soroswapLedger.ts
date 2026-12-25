/**
 * Soroswap's list of pairs, and who holds shares in them, read straight from the ledger:
 * two hundred at a time, instead of one simulated call for each. That is about ten requests
 * where there were more than a thousand, and people pay for their mobile data.
 *
 * It relies on how the two contracts keep these entries (checked on both networks against
 * the contracts' own answers on 25 December 2026). When an entry that has to be there is not,
 * the way they keep them has changed: then null is given, and the contracts are asked.
 */
import { Address, nativeToScVal, rpc, scValToNative, xdr } from '@stellar/stellar-sdk';

import { getNetwork } from './network';

/** The most that one request may ask for. */
export const KEYS_AT_ONCE = 200;

const entryOf = (contract: string, name: string, of: xdr.ScVal) =>
  xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({ contract: new Address(contract).toScAddress(), key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(name), of]), durability: xdr.ContractDataDurability.persistent() }),
  );
const shareKey = (pair: string, owner: string) => entryOf(pair, 'Balance', new Address(owner).toScVal());

/** What is kept under each key. An entry that is not there is left out. */
async function read(keys: xdr.LedgerKey[]): Promise<Map<string, unknown>> {
  const server = new rpc.Server(getNetwork().rpcUrl);
  const found = new Map<string, unknown>();
  for (let i = 0; i < keys.length; i += KEYS_AT_ONCE) {
    const some = keys.slice(i, i + KEYS_AT_ONCE);
    // Android drops a request now and then, so it is asked once more.
    const { entries } = await server.getLedgerEntries(...some).catch(() => server.getLedgerEntries(...some));
    for (const { key, val } of entries) found.set(key.toXDR('base64'), scValToNative(val.contractData().val()));
  }
  return found;
}

/** The addresses of the pairs with these numbers. One that is not known is left out. */
export async function pairsByNumber(factory: string, numbers: number[]): Promise<Map<number, string>> {
  const keys = numbers.map((n) => entryOf(factory, 'PairAddressesNIndexed', nativeToScVal(n, { type: 'u32' })));
  const found = await read(keys);
  const pairs = new Map<number, string>();
  keys.forEach((key, i) => {
    const pair = found.get(key.toXDR('base64'));
    if (typeof pair === 'string') pairs.set(numbers[i], pair);
  });
  return pairs;
}

/**
 * The shares that `owners` hold together in each pair, in the order of `pairs`. Null when
 * the entries are not kept as they are expected.
 */
export async function sharesIn(pairs: string[], owners: string[]): Promise<bigint[] | null> {
  if (pairs.length === 0) return [];
  // Every pair locks its first thousand shares in itself, for good. So this one is always there.
  const always = shareKey(pairs[0], pairs[0]);
  const keys = pairs.map((pair) => owners.map((owner) => shareKey(pair, owner)));
  const found = await read([always, ...keys.flat()]);
  if (typeof found.get(always.toXDR('base64')) !== 'bigint') return null;
  return keys.map((own) => own.reduce((sum, key) => {
    const share = found.get(key.toXDR('base64'));
    return sum + (typeof share === 'bigint' ? share : 0n);
  }, 0n));
}
