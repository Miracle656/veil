/**
 * "Can this phone still reach an old spending address?"
 */
import { Keypair } from '@stellar/stellar-sdk';

import { deriveFeePayerKeypair } from '../deriveFeePayer';
import { checkOldAddress, type OldAddressDeps } from '../oldAddressCheck';

const PASSKEY_ID = 'AbCdEfGhIjKlMnOpQrStUvWxYz012345';
const current = Keypair.random();

function deps(over: Partial<OldAddressDeps> = {}): OldAddressDeps {
  return {
    currentSecret: async () => current.secret(),
    passkeyIds: async () => [PASSKEY_ID, null, PASSKEY_ID],
    retiredSecrets: async () => [],
    currentIsPasskeyBuilt: async () => true,
    passkeySecretSeed: jest.fn(async () => null),
    ...over,
  };
}

describe('checkOldAddress', () => {
  it('refuses something that is not an address', async () => {
    expect(await checkOldAddress('hello', deps())).toEqual({ result: 'invalid' });
    // A contract address is not a spending address.
    expect(
      await checkOldAddress('CBTDARNKDPU463YWF2PQEBC7CDLOBNPOQYAS5VVQDJ43CHA6QK7QHQRY', deps()),
    ).toEqual({ result: 'invalid' });
  });

  it('says so when it is the address already in use', async () => {
    expect(await checkOldAddress(` ${current.publicKey().toLowerCase()} `, deps())).toEqual({ result: 'current' });
  });

  it('finds the address built from the passkey id', async () => {
    const old = deriveFeePayerKeypair(PASSKEY_ID);
    const outcome = await checkOldAddress(old.publicKey(), deps());
    expect(outcome).toEqual({ result: 'found', address: old.publicKey(), secret: old.secret(), source: 'passkey-id' });
  });

  it('finds a key the phone kept when it switched', async () => {
    const old = Keypair.random();
    const outcome = await checkOldAddress(
      old.publicKey(),
      deps({ retiredSecrets: async () => [Keypair.random().secret(), old.secret()] }),
    );
    expect(outcome).toMatchObject({ result: 'found', secret: old.secret(), source: 'kept-on-phone' });
  });

  it('finds the address built from the passkey secret, when that is not the one in use', async () => {
    const seed = Keypair.random().rawSecretKey();
    const old = Keypair.fromRawEd25519Seed(seed);
    const outcome = await checkOldAddress(
      old.publicKey(),
      deps({ currentIsPasskeyBuilt: async () => false, passkeySecretSeed: async () => new Uint8Array(seed) }),
    );
    expect(outcome).toMatchObject({ result: 'found', secret: old.secret(), source: 'passkey-secret' });
  });

  it('does not ask for the passkey when the address in use is already the passkey-built one', async () => {
    const prompt = jest.fn(async () => null);
    await checkOldAddress(Keypair.random().publicKey(), deps({ passkeySecretSeed: prompt }));
    expect(prompt).not.toHaveBeenCalled();
  });

  it('says no for an address nothing on this phone opens, and never invents a key', async () => {
    const outcome = await checkOldAddress(
      Keypair.random().publicKey(),
      deps({ currentIsPasskeyBuilt: async () => false }),
    );
    expect(outcome).toEqual({ result: 'not-found' });
  });

  it('does not say no while a question about the passkey is without an answer', async () => {
    const passkeySecretSeed = jest.fn(async () => Promise.reject(new Error('closed')));
    const asked = checkOldAddress(Keypair.random().publicKey(), deps({ currentIsPasskeyBuilt: async () => false, passkeySecretSeed }));
    await expect(asked).rejects.toThrow('closed');
  });

  it('still asks the other passkey on record, which may be the one', async () => {
    const seed = Keypair.random().rawSecretKey();
    const outcome = await checkOldAddress(
      Keypair.fromRawEd25519Seed(seed).publicKey(),
      deps({
        currentIsPasskeyBuilt: async () => false,
        passkeyIds: async () => [PASSKEY_ID, 'another'],
        passkeySecretSeed: async (id) => (id === PASSKEY_ID ? Promise.reject(new Error('closed')) : new Uint8Array(seed)),
      }),
    );
    expect(outcome).toMatchObject({ result: 'found', source: 'passkey-secret' });
  });

  it('says there is no wallet when the phone holds none', async () => {
    expect(await checkOldAddress(Keypair.random().publicKey(), deps({ currentSecret: async () => null }))).toEqual({
      result: 'no-wallet',
    });
  });
});
