/** @jest-environment node */
/** Making a wallet on Stellar: what is offered for it, and what counts as made. The ledger's answers are stand-ins. */
import { Account, Horizon, Keypair, Networks, SorobanDataBuilder, StrKey, Transaction, TransactionBuilder, nativeToScVal, rpc, xdr } from '@stellar/stellar-sdk';

import { InvisibleWalletCore } from '../core';
import { createKeypairSigner } from '../signer';

const FACTORY = StrKey.encodeContract(Buffer.alloc(32, 3));
/** What the main network asked for making a wallet on 26 December 2026, in stroops. */
const ASKED = '847674';

const payer = Keypair.random();
const publicKey = new Uint8Array(65).fill(4);
let simulate: jest.SpyInstance;
let send: jest.SpyInstance;

const deployOn = (networkPassphrase: string) => {
  const kept = new Map<string, string>();
  const wallet = new InvisibleWalletCore({
    factoryAddress: FACTORY,
    rpcUrl: 'https://rpc.invalid',
    networkPassphrase,
    rpId: 'wallet.example',
    origin: 'https://wallet.example',
    storage: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v), removeItem: (k) => void kept.delete(k) },
  });
  return wallet.deploy(createKeypairSigner(payer), publicKey);
};
const sent = (networkPassphrase: string) => TransactionBuilder.fromXDR(send.mock.calls[0][0].toXDR(), networkPassphrase) as Transaction;

beforeEach(() => {
  jest.spyOn(Horizon.Server.prototype, 'loadAccount').mockImplementation(async () => new Account(payer.publicKey(), '1') as never);
  simulate = jest.spyOn(rpc.Server.prototype, 'simulateTransaction').mockResolvedValue({
    id: '1',
    latestLedger: 1,
    events: [],
    _parsed: true,
    minResourceFee: ASKED,
    transactionData: new SorobanDataBuilder().setResourceFee(ASKED),
    result: { auth: [], retval: nativeToScVal(null) },
  } as never);
  send = jest.spyOn(rpc.Server.prototype, 'sendTransaction').mockResolvedValue({ status: 'PENDING', hash: 'ab' } as never);
  jest.spyOn(rpc.Server.prototype, 'getTransaction').mockResolvedValue({ status: 'SUCCESS' } as never);
});
afterEach(() => jest.restoreAllMocks());

// An account has to have all of it free, though little of it is taken. That day the dearest of
// 5,984 contract calls in 50 ledgers of the main network paid 202 stroops for its place.
it('offers 0.01 XLM for a place in a ledger of the main network', async () => {
  await expect(deployOn(Networks.PUBLIC)).resolves.toMatchObject({ alreadyDeployed: false });
  expect(sent(Networks.PUBLIC).fee).toBe(String(Number(ASKED) + 100_000));
});

it('names the reason when the network will not take it', async () => {
  const errorResult = new xdr.TransactionResult({
    feeCharged: new xdr.Int64(0),
    result: xdr.TransactionResultResult.txInsufficientBalance(),
    ext: new xdr.TransactionResultExt(0),
  });
  send.mockResolvedValue({ status: 'ERROR', hash: 'ab', errorResult } as never);
  await expect(deployOn(Networks.PUBLIC)).rejects.toThrow(
    `Transaction rejected: ${errorResult.toXDR('base64')} (txInsufficientBalance)`,
  );
});

describe('a wallet that the factory says is made already', () => {
  const refusal = (said: string) => simulate.mockResolvedValue({ id: '1', latestLedger: 1, events: [], _parsed: true, error: said } as never);

  it('is made, and nothing is sent', async () => {
    refusal('HostError: Error(Contract, #3)\n\nEvent log (newest first):\n   0: topics:[error, Error(Contract, #3)]');
    await expect(deployOn(Networks.TESTNET)).resolves.toMatchObject({ alreadyDeployed: true, walletAddress: expect.stringMatching(/^C/) });
    expect(send).not.toHaveBeenCalled();
  });

  it('is told by that answer alone, not by the number somewhere in the log of another one', async () => {
    refusal('HostError: Error(Contract, #2)\n\nEvent log (newest first):\n   0: topics:[error, Error(Contract, #3)]');
    await expect(deployOn(Networks.TESTNET)).rejects.toThrow('Error(Contract, #2)');
  });
});
