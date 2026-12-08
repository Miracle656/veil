/**
 * The preview's steps with the passkey and the network replaced: what is
 * checked here is the wiring. That one prompt carries the right challenge and
 * the right PRF salt, that the keys of a private account come from its own
 * salt, and that a passkey without PRF stops with words a person can act on.
 * The cryptography and the contracts are covered by the SDK and contract tests
 * and by the live testnet run (sdk/scripts/v2-testnet-e2e.ts).
 */
import { Keypair, StrKey, hash, rpc, xdr } from '@stellar/stellar-sdk';
import { QUANTUM_PRF_SALT, privateAccountPrfSalt, type MlDsa65 } from '@veil/v2';

import { getV2Deployment } from '../config';
import { V2PreviewError, checkPasskey, createMainAccount, createPrivateAccount, shareNothing, type Session } from '../preview';

const mockAssert = jest.fn();
jest.mock('../../passkey', () => ({ assertWithPrf: (...args: unknown[]) => mockAssert(...args) }));
jest.mock('../../walletStore', () => ({ getPasskeyId: jest.fn(), getPasskeyPublicKey: jest.fn() }));
const mockSubmit = jest.fn();
jest.mock('../submit', () => ({ submitThrough: (...args: unknown[]) => mockSubmit(...args) }));

const text = (b: Uint8Array) => Buffer.from(b).toString('utf8');
const prfFor = (salt: Uint8Array) => new Uint8Array(hash(Buffer.from(salt)));

/** Right sizes, keys that depend on the whole seed. */
const fakeMlDsa: MlDsa65 = {
  keygen: (seed) => {
    const publicKey = new Uint8Array(1952);
    for (let i = 0; i < publicKey.length; i += 32) publicKey.set(hash(Buffer.from([...seed, i & 0xff, i >> 8])), i);
    return { publicKey, secretKey: new Uint8Array(4032) };
  },
  sign: () => new Uint8Array(3309),
};

function session(): Session {
  const p256 = new Uint8Array(65).fill(9);
  p256[0] = 0x04;
  return {
    deployment: getV2Deployment('testnet')!,
    server: {} as rpc.Server,
    submitter: Keypair.random(),
    credentialId: 'cred',
    passkeyPublicKey: p256,
    mlDsa: fakeMlDsa,
    privates: {},
  };
}

beforeEach(() => {
  mockAssert.mockReset();
  mockSubmit.mockReset();
  mockAssert.mockImplementation(async (_id: string, _challenge: Uint8Array, salts: { first: Uint8Array; second?: Uint8Array }) => ({
    authenticatorData: new Uint8Array(37),
    clientDataJSON: new Uint8Array(1),
    signature: new Uint8Array(64),
    prfFirst: prfFor(salts.first),
    prfSecond: salts.second ? prfFor(salts.second) : null,
  }));
  // The factory returns the address it deployed to; echo what was predicted.
  mockSubmit.mockImplementation(async (_s, _p, _k, call: { fn: string; args: xdr.ScVal[] }) => ({
    hash: 'h', feeXlm: 0.03, instructions: 1, txBytes: 100,
    returnValue: call.fn === 'deploy' ? undefined : xdr.ScVal.scvVoid(),
  }));
});

describe('v2 preview steps', () => {
  it('asks the passkey for both salts in one prompt', async () => {
    const result = await checkPasskey(session());
    expect(result).toMatchObject({ prf: true, twoOutputs: true });
    expect(mockAssert).toHaveBeenCalledTimes(1);
    const salts = mockAssert.mock.calls[0]![2] as { first: Uint8Array; second: Uint8Array };
    expect(text(salts.first)).toBe(text(QUANTUM_PRF_SALT));
    expect(text(salts.second)).toBe(text(privateAccountPrfSalt(0)));
  });

  it('reports a passkey manager that returns only one output', async () => {
    mockAssert.mockResolvedValueOnce({ prfFirst: new Uint8Array(32), prfSecond: null });
    expect(await checkPasskey(session())).toMatchObject({ prf: true, twoOutputs: false });
  });

  it('stops with plain words when the passkey has no PRF', async () => {
    mockAssert.mockResolvedValueOnce({ prfFirst: null, prfSecond: null });
    await expect(createMainAccount(session())).rejects.toBeInstanceOf(V2PreviewError);
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it('refuses an address the factory did not deploy to', async () => {
    await expect(createMainAccount(session())).rejects.toThrow('did not expect');
  });

  it('creates the two kinds of account with different salts and no shared key', async () => {
    const { Address } = jest.requireActual('@stellar/stellar-sdk') as typeof import('@stellar/stellar-sdk');
    const { predictAccountAddress } = jest.requireActual('@veil/v2') as typeof import('@veil/v2');
    // Echo the predicted address as the factory's return value.
    mockSubmit.mockImplementation(async (_s, passphrase: string, _k, call: { contract: string; fn: string; args: xdr.ScVal[] }) => {
      if (call.fn !== 'deploy') return { hash: 'h', feeXlm: 0.01, instructions: 1, txBytes: 100 };
      const signers = call.args[0]!.vec()!.map((v) => {
        const [, verifier, keyData] = v.vec()!;
        return { verifier: Address.fromScVal(verifier!).toString(), keyData: new Uint8Array(keyData!.bytes()) };
      });
      const address = predictAccountAddress({ networkPassphrase: passphrase, factory: call.contract, signers });
      return { hash: 'h', feeXlm: 0.03, instructions: 1, txBytes: 100, returnValue: Address.fromString(address).toScVal() };
    });

    const s = session();
    const main = await createMainAccount(s);
    const priv = await createPrivateAccount(s, 0);
    expect(StrKey.isValidContract(main.address)).toBe(true);
    expect(StrKey.isValidContract(priv.address)).toBe(true);
    expect(main.address).not.toBe(priv.address);
    expect(shareNothing(s, 0)).toBe(true);

    const salts = mockAssert.mock.calls.map((c) => text((c[2] as { first: Uint8Array }).first));
    expect(salts).toEqual([text(QUANTUM_PRF_SALT), text(privateAccountPrfSalt(0))]);

    // The deploy calls always use factory salt 0, and fund after deploying.
    const deploys = mockSubmit.mock.calls.filter((c) => (c[3] as { fn: string }).fn === 'deploy');
    expect(deploys).toHaveLength(2);
    for (const d of deploys) expect((d[3] as { args: xdr.ScVal[] }).args[2]!.u32()).toBe(0);
  });
});
