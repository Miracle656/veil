/** A payment the Agent tab prepared: what is checked, what the passkey is asked over, and how it is sent. */
import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';

const mockKey = Keypair.random();
jest.mock('../../lib/walletStore', () => ({ getWalletAddress: async () => null, getSignerSecret: async () => mockKey.secret(), getPasskeyId: async () => 'AAAA', getPasskeyPublicKey: async () => null }));
const mockSign = jest.fn();
jest.mock('../../lib/passkey', () => ({ signPayloadWithPasskey: (...args: unknown[]) => mockSign(...args), requirePasskey: jest.fn(), assertWithPrf: jest.fn() }));
const mockSubmit = jest.fn();
jest.mock('../../shared/lib/submitClassic', () => ({ submitClassic: (...args: unknown[]) => mockSubmit(...args) }));

import { hydrateNetwork } from '../../lib/network';
import { UnconfirmedTransactionError } from '../../shared/lib/txUnconfirmed';
import { approve, paysTo } from '../proposal';

const HASH = 'ab'.repeat(32);
const other = Keypair.random().publicKey();
const ticket = { network: 'testnet' as const, account: mockKey.publicKey() };
const steps: string[] = [];
const told = (doing: { is: string }) => void steps.push(doing.is);
const build = (source: string, add = Operation.payment({ destination: other, asset: Asset.native(), amount: '5' })) =>
  new TransactionBuilder(new Account(source, '1'), { fee: '100', networkPassphrase: Networks.TESTNET }).addOperation(add).setTimeout(60).build();

beforeAll(() => hydrateNetwork());
beforeEach(() => {
  steps.length = 0;
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  mockSign.mockReset().mockResolvedValue({});
  mockSubmit.mockReset().mockResolvedValue(HASH);
});

it('asks the passkey over this transaction, signs it with the spending account and sends it', async () => {
  const tx = build(mockKey.publicKey());
  expect(await approve(ticket, tx.toXDR(), told)).toMatchObject({ is: 'sent', hash: HASH });
  expect(Buffer.from(mockSign.mock.calls[0][0]).equals(tx.hash())).toBe(true);
  expect(mockKey.verify(tx.hash(), mockSubmit.mock.calls[0][1].signatures[0].signature())).toBe(true);
  expect(steps).toEqual(['checking', 'passkey', 'sending', 'sent']);
  expect(paysTo(tx.toXDR(), Networks.TESTNET, ticket.account)).toEqual([other]);
});

it('sends nothing when the prompt is closed', async () => {
  mockSign.mockResolvedValue(null);
  expect((await approve(ticket, build(mockKey.publicKey()).toXDR(), told)).is).toBe('cancelled');
  expect(mockSubmit).not.toHaveBeenCalled();
});

it.each([
  ['another account', () => build(other).toXDR()],
  ['a coin that only has a known name', () => build(mockKey.publicKey(), Operation.pathPaymentStrictSend({ destination: mockKey.publicKey(), sendAsset: Asset.native(), sendAmount: '900', destAsset: new Asset('USDC', other), destMin: '400' })).toXDR()],
  ['something the app cannot show', () => build(mockKey.publicKey(), Operation.accountMerge({ destination: other })).toXDR()],
  [
    'a transaction somebody else wraps',
    () => {
      const inner = build(mockKey.publicKey());
      inner.sign(mockKey);
      return TransactionBuilder.buildFeeBumpTransaction(mockKey, '200', inner, Networks.TESTNET).toXDR();
    },
  ],
])('asks for no passkey for %s', async (_what, xdr) => {
  expect(await approve(ticket, xdr(), told)).toMatchObject({ is: 'refused', message: expect.stringContaining('Nothing was sent.') });
  expect(mockSign).not.toHaveBeenCalled();
  expect(mockSubmit).not.toHaveBeenCalled();
});

it('is not known when nobody answered, with the transaction to look up', async () => {
  mockSubmit.mockRejectedValue(new UnconfirmedTransactionError('x', HASH, 5));
  expect(await approve(ticket, build(mockKey.publicKey()).toXDR(), told)).toMatchObject({ is: 'unknown', hash: HASH, link: expect.stringContaining(HASH) });
});
