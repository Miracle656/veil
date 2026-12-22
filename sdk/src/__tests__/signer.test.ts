/** @jest-environment @stryker-mutator/jest-runner/jest-env/node */
/**
 * The SDK signs through a TransactionSigner callback so no secret key has to
 * live in a client bundle. These tests use the real Stellar SDK (no network):
 * the "application" side of each test plays the backend that owns the key.
 */
import {
  Account,
  Asset,
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
  SorobanDataBuilder,
  StrKey,
  TransactionBuilder,
  xdr,
  type FeeBumpTransaction,
  type Transaction,
  type rpc,
} from '@stellar/stellar-sdk';
import { signForSubmission } from '../core';
import { assembleCall } from '../testnetFees';
import { createKeypairSigner, _resetSignerDeprecationWarnings, type TransactionSigner } from '../signer';

const PASSPHRASE = Networks.TESTNET;
const config = (extra: object = {}) =>
  ({ factoryAddress: 'C', rpcUrl: 'http://x', networkPassphrase: PASSPHRASE, ...extra }) as any;

function buildTx(source: string, amount = '1'): Transaction {
  return new TransactionBuilder(new Account(source, '0'), { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount }))
    .setTimeout(30)
    .build();
}

/** A backend signer that holds the key; the SDK only ever sees this object. */
function backendSigner(kp: Keypair, onCall?: (xdr: string, passphrase: string) => void): TransactionSigner {
  return {
    publicKey: kp.publicKey(),
    signTransaction: async (xdr, { networkPassphrase }) => {
      onCall?.(xdr, networkPassphrase);
      const tx = TransactionBuilder.fromXDR(xdr, networkPassphrase);
      tx.sign(kp);
      return tx.toXDR();
    },
  };
}

describe('TransactionSigner callback path', () => {
  beforeEach(() => {
    _resetSignerDeprecationWarnings();
  });

  it('hands the signer the XDR and network, and returns a validly signed transaction', async () => {
    const kp = Keypair.random();
    const seen: Array<[string, string]> = [];
    const tx = buildTx(kp.publicKey());
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    const signed = (await signForSubmission(tx, backendSigner(kp, (x, p) => seen.push([x, p])), config())) as Transaction;

    expect(seen).toEqual([[tx.toXDR(), PASSPHRASE]]);
    expect(signed.signatures).toHaveLength(1);
    expect(kp.verify(signed.hash(), signed.signatures[0].signature)).toBe(true);
    expect(warn).not.toHaveBeenCalled(); // the callback path is not deprecated
    warn.mockRestore();
  });

  it('a signer that refuses makes the operation fail and nothing is signed', async () => {
    const kp = Keypair.random();
    const refusing: TransactionSigner = {
      publicKey: kp.publicKey(),
      signTransaction: async () => {
        throw new Error('policy: amount too large');
      },
    };
    await expect(signForSubmission(buildTx(kp.publicKey()), refusing, config())).rejects.toThrow('policy: amount too large');
  });

  it('rejects a signer that returns a different transaction', async () => {
    const kp = Keypair.random();
    const other = buildTx(kp.publicKey(), '999');
    other.sign(kp);
    const swapping: TransactionSigner = { publicKey: kp.publicKey(), signTransaction: async () => other.toXDR() };
    await expect(signForSubmission(buildTx(kp.publicKey(), '1'), swapping, config())).rejects.toThrow(/different transaction/);
  });

  it('rejects an unsigned echo and garbage from the signer', async () => {
    const kp = Keypair.random();
    const echo: TransactionSigner = { publicKey: kp.publicKey(), signTransaction: async (x) => x };
    await expect(signForSubmission(buildTx(kp.publicKey()), echo, config())).rejects.toThrow(/without adding a signature/);
    const garbage: TransactionSigner = { publicKey: kp.publicKey(), signTransaction: async () => 'not xdr' };
    await expect(signForSubmission(buildTx(kp.publicKey()), garbage, config())).rejects.toThrow(/not a transaction envelope/);
  });

  // Breaks: once testnet asks more than 429 XLM for it, a wallet cannot be made there at all. On mainnet such a fee is
  // a mistake, and nothing may be signed that offers it.
  it('sends a testnet call whose fee does not fit in a transaction in a fee bump of its own', async () => {
    const kp = Keypair.random();
    const call = (networkPassphrase: string) =>
      new TransactionBuilder(new Account(kp.publicKey(), '0'), { fee: BASE_FEE, networkPassphrase })
        .addOperation(Operation.invokeContractFunction({ contract: StrKey.encodeContract(Buffer.alloc(32, 3)), function: 'deploy', args: [] }))
        .setTimeout(30)
        .build();
    const asks = (stroops: number) =>
      ({
        _parsed: true, id: '1', latestLedger: 1, events: [], minResourceFee: String(stroops),
        transactionData: new SorobanDataBuilder().setResourceFee(stroops),
        result: { auth: [], retval: xdr.ScVal.scvVoid() },
      }) as unknown as rpc.Api.SimulateTransactionSuccessResponse;
    const send = (networkPassphrase: string, stroops: number) =>
      signForSubmission(assembleCall(call(networkPassphrase), asks(stroops)), backendSigner(kp), config({ networkPassphrase }));

    const dear = (await send(Networks.TESTNET, 5_000_000_000)) as FeeBumpTransaction;
    expect(dear.feeSource).toBe(kp.publicKey());
    // 500 XLM, a tenth and 10 XLM of room, and the bid for two operations.
    expect(dear.fee).toBe('5600000200');
    expect(kp.verify(dear.hash(), dear.signatures[0].signature())).toBe(true);
    expect(kp.verify(dear.innerTransaction.hash(), dear.innerTransaction.signatures[0].signature())).toBe(true);
    expect('innerTransaction' in (await send(Networks.TESTNET, 1_000_000))).toBe(false);
    expect((await send(Networks.PUBLIC, 1_000_000) as Transaction).fee).toBe('1000100');
    await expect(send(Networks.PUBLIC, 5_000_000_000)).rejects.toThrow();
  });

  it('wraps in a fee bump signed by a sponsorSigner callback', async () => {
    const kp = Keypair.random();
    const sponsor = Keypair.random();
    const out = await signForSubmission(
      buildTx(kp.publicKey()),
      backendSigner(kp),
      config({ sponsorSigner: backendSigner(sponsor) }),
    );
    expect(out.toXDR()).toBeTruthy();
    expect((out as any).feeSource).toBe(sponsor.publicKey());
    expect(sponsor.verify(out.hash(), out.signatures[0].signature)).toBe(true);
  });
});

  it('createKeypairSigner wraps a Keypair in a valid TransactionSigner', async () => {
    const kp = Keypair.random();
    const signer = createKeypairSigner(kp);
    expect(signer.publicKey).toBe(kp.publicKey());
    const tx = buildTx(kp.publicKey());
    const signed = (await signForSubmission(tx, signer, config())) as Transaction;
    expect(signed.signatures).toHaveLength(1);
    expect(kp.verify(signed.hash(), signed.signatures[0].signature())).toBe(true);
  });
});

describe('retired Keypair / secret inputs', () => {
  it('rejects raw Keypair and secret strings with a descriptive error', async () => {
    const kp = Keypair.random();
    const tx = buildTx(kp.publicKey());

    expect(kp.verify(a.hash(), a.signatures[0].signature)).toBe(true);
    expect(b.signatures).toHaveLength(1);
    expect(c.signatures).toHaveLength(1);
    const messages = warn.mock.calls.map((c) => String(c[0]));
    expect(messages.filter((m) => m.includes('Keypair'))).toHaveLength(1); // once, not per call
    expect(messages.filter((m) => m.includes('secret string'))).toHaveLength(1);
    expect(messages[0]).toMatch(/deprecated/);
    warn.mockRestore();
    await expect(signForSubmission(tx, kp as any, config())).rejects.toThrow(
      /Expected a TransactionSigner/,
    );
    await expect(signForSubmission(tx, kp.secret() as any, config())).rejects.toThrow(
      /Expected a TransactionSigner/,
    );
  });
});
