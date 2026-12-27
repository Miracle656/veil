/** Whether a wallet is made on Stellar: yes, no, and no answer are three different things. */
import { Contract, StrKey, xdr } from '@stellar/stellar-sdk';

import { catchAll } from '../../services/testing/http';
import { isWalletDeployed } from '../contractSpend';

const wallet = StrKey.encodeContract(Buffer.alloc(32, 6));

/** What `isWalletDeployed` gives when the network answers `there`, or nothing at all. */
async function asked(there: boolean | null): Promise<boolean> {
  const stop = catchAll(async ({ body }) => {
    if (there === null) return { status: 503, body: '{}' };
    const { params } = JSON.parse(body!) as { params: { keys: string[] } };
    const key = xdr.LedgerKey.fromXDR(params.keys[0], 'base64').contractData();
    expect(key.contract()).toEqual(new Contract(wallet).address().toScAddress());
    const entry = new xdr.ContractDataEntry({ ext: new xdr.ExtensionPoint(0), contract: key.contract(), key: key.key(), durability: key.durability(), val: xdr.ScVal.scvVoid() });
    const entries = there ? [{ key: params.keys[0], xdr: xdr.LedgerEntryData.contractData(entry).toXDR('base64'), lastModifiedLedgerSeq: 1 }] : [];
    return { status: 200, body: JSON.stringify({ jsonrpc: '2.0', id: 1, result: { entries, latestLedger: 2 } }) };
  });
  return isWalletDeployed(wallet).finally(stop);
}

it('says yes and no as the ledger does', async () => {
  expect(await asked(true)).toBe(true);
  expect(await asked(false)).toBe(false);
});

it('does not take no answer for a no', async () => {
  await expect(asked(null)).rejects.toThrow();
});
