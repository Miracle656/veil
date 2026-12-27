/**
 * Every place where the app signs a contract call with a key it has, against a network that
 * names its fee. What the passkey signs is in signXdrPayload.test.ts, what goes into a pool
 * or to a deposit address in the tests of those.
 */
import { Account, Contract, Keypair, SorobanDataBuilder, StrKey, Transaction, TransactionBuilder, rpc as SorobanRpc, xdr } from '@stellar/stellar-sdk';

const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockSecure.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => void mockSecure.set(key, value)),
  deleteItemAsync: jest.fn(async (key: string) => void mockSecure.delete(key)),
}));
jest.mock('../passkey', () => ({ requirePasskey: async () => {} }));
jest.mock('react-native-passkeys', () => ({ isSupported: () => false, create: jest.fn(), get: jest.fn() }));
// Neither the time of the ledger nor what is in the account matters here.
jest.mock('../../shared/lib/txValidity', () => ({ applyTxDeadline: async (builder: { setTimeout: (seconds: number) => void }) => builder.setTimeout(90) }));
jest.mock('../feePayerCheck', () => ({ assertFeePayerCanCoverFee: async () => {} }));

import { approveProposal, proposeTransfer } from '../multisig';
import { clearNetworkOverride, getNetwork, hydrateNetwork, setNetwork, type VeilNetworkName } from '../network';
import { buildFinalizeRecoveryTransaction, buildRequestRecoveryTransaction } from '../recovery';
import { sendPayment } from '../sendPayment';
import { signAndSubmitSorobanXdr } from '../sorobanTx';
import { setSignerSecret } from '../walletStore';
import { send } from '../../services/send';

const me = Keypair.random();
const contractId = StrKey.encodeContract(Buffer.alloc(32, 3));
const HASH = 'ab'.repeat(32);

const recovering = { walletAddress: contractId, recoveryAddress: me.publicKey() };
const swap = () => {
  const { networkPassphrase, rpcUrl, horizonUrl } = getNetwork();
  const tx = new TransactionBuilder(new Account(me.publicKey(), '1'), { fee: '100', networkPassphrase }).addOperation(new Contract(contractId).call('swap')).setTimeout(60).build();
  return signAndSubmitSorobanXdr({ xdr: tx.toXDR(), signerSecret: me.secret(), rpcUrl, networkPassphrase, horizonUrl });
};
/** Pays 1 XLM from the spending account, as the check of Send has it. */
const paidBySend = async () => {
  const to = { address: contractId, kind: 'contract' as const, name: null, request: null, behind: null };
  const quote = { network: getNetwork().name, account: me.publicKey(), wallet: null, to, asset: { code: 'XLM', issuer: null }, amount: 10_000_000n, memo: null, from: 'spending' as const, fee: '', keeps: 0n, opens: false, note: null, numbered: null, passkey: true };
  const ended = await send(quote, async () => undefined, () => {});
  if (ended.is !== 'sent') throw new Error(ended.message);
};
const places: [string, () => Promise<unknown>][] = [
  ['a payment to a contract, in Send', paidBySend],
  ['a swap, and any other call of the spending account', swap],
  ['a payment to a contract, for an order', () => sendPayment(contractId, '1', { publicKey: me.publicKey(), sign: (tx) => tx.sign(me) })],
  ['a proposal in a shared wallet', () => proposeTransfer({ contractId, proposerSecret: me.secret(), to: contractId, amountXlm: '1' })],
  ['an approval in a shared wallet', () => approveProposal({ contractId, proposalId: 1, signerSecret: me.secret() })],
  ['the start of a recovery', () => buildRequestRecoveryTransaction({ ...recovering, newSigner: new Uint8Array(65) })],
  ['the end of a recovery', () => buildFinalizeRecoveryTransaction(recovering)],
];

/** What the network asks for a call, in stroops: it stands in what is signed. The node names a figure beside it, the same unless said otherwise. */
let asks: number;
let named: number | null;
let sent: Transaction[];

beforeEach(async () => {
  await hydrateNetwork();
  asks = 118_624;
  named = null;
  sent = [];
  jest.spyOn(SorobanRpc.Server.prototype, 'getAccount').mockImplementation(async (id: string) => new Account(id, '41'));
  jest.spyOn(SorobanRpc.Server.prototype, 'simulateTransaction').mockImplementation(async () =>
    SorobanRpc.parseRawSimulation({
      id: '1',
      latestLedger: 1,
      events: [],
      transactionData: new SorobanDataBuilder().setResourceFee(asks).build().toXDR('base64'),
      minResourceFee: String(named ?? asks),
      results: [{ auth: [], xdr: xdr.ScVal.scvVoid().toXDR('base64') }],
    }),
  );
  jest.spyOn(SorobanRpc.Server.prototype, 'sendTransaction').mockImplementation(async (tx) => {
    sent.push(tx as Transaction);
    return { status: 'PENDING', hash: HASH, latestLedger: 1, latestLedgerCloseTime: 1 };
  });
  jest.spyOn(SorobanRpc.Server.prototype, 'getTransaction').mockResolvedValue({ status: SorobanRpc.Api.GetTransactionStatus.SUCCESS } as never);
});
afterEach(async () => {
  jest.restoreAllMocks();
  await clearNetworkOverride();
});

/** What was signed for, in stroops: of what was sent, or of what comes back to be signed by others. */
async function feeOf(place: () => Promise<unknown>, on: VeilNetworkName): Promise<string> {
  await setNetwork(on);
  await setSignerSecret(me.secret());
  const given = await place();
  const [tx] = sent.length > 0 ? sent : [TransactionBuilder.fromXDR(given as string, getNetwork().networkPassphrase)];
  return tx.fee;
}

describe.each(places)('%s', (_name, place) => {
  it('offers 0.01 XLM to be taken quickly, on top of what it asks', async () => {
    expect(await feeOf(place, 'mainnet')).toBe('218624');
  });

  it('is not signed when the network asks more than 0.5 XLM with that', async () => {
    asks = 4_900_000;
    expect(await feeOf(place, 'mainnet')).toBe('5000000');
    sent = [];
    asks = 4_900_001;
    await expect(place()).rejects.toThrow('The network asks 0.51 XLM for this just now, far more than usual. Nothing was sent. Try again later.');
    expect(sent).toEqual([]);
  });

  it('is held to that by what would be signed, also when the node names less beside it', async () => {
    asks = 4_900_001;
    named = 118_624;
    await expect(feeOf(place, 'mainnet')).rejects.toThrow('The network asks 0.51 XLM for this just now');
    expect(sent).toEqual([]);
  });

  it('has no limit on the test network, which is dear at times', async () => {
    asks = 60_000_000;
    expect(Number(await feeOf(place, 'testnet'))).toBeGreaterThan(asks);
  });
});
