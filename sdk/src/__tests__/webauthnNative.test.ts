/**
 * The passkeys of a phone (webauthn.native.ts), and making a wallet with them when
 * Android throws the question away.
 */

import { InvisibleWalletCore } from '../core';
import { webAuthnProvider } from '../webauthn';

// Metro takes the native file on a phone; Jest has to be told.
jest.mock('../webauthn', () => jest.requireActual('../webauthn.native'));

const mockHeard = new Set<(state: string) => void>();
jest.mock(
    'react-native',
    () => ({
        AppState: {
            currentState: 'active',
            addEventListener: (_type: string, hear: (state: string) => void) => {
                mockHeard.add(hear);
                return { remove: () => void mockHeard.delete(hear) };
            },
        },
    }),
    { virtual: true },
);
const mockCreate = jest.fn();
const mockGet = jest.fn();
jest.mock('react-native-passkeys', () => ({ create: () => mockCreate(), get: () => mockGet() }), { virtual: true });

const NO_ANSWER = 'The question about your passkey got no answer. Try again.';
const b64url = (bytes: number[]) => Buffer.from(bytes).toString('base64url');
/** What a phone gives back for a new passkey: a P-256 key in its usual wrapping. */
const made = (id: string) => ({
    id,
    response: {
        clientDataJSON: b64url([123, 125]),
        getPublicKey: () => b64url([...Array(26).fill(0x30), 0x04, ...Array(64).fill(id.length)]),
    },
});

function store() {
    const map = new Map<string, string>();
    return {
        map,
        getItem: async (key: string) => map.get(key) ?? null,
        setItem: async (key: string, value: string) => void map.set(key, value),
        removeItem: async (key: string) => void map.delete(key),
    };
}
const walletOn = (storage: ReturnType<typeof store>) =>
    new InvisibleWalletCore({
        factoryAddress: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM',
        rpcUrl: 'https://rpc.invalid',
        networkPassphrase: 'Test SDF Network ; September 2015',
        rpId: 'wallet.example',
        storage,
    });

/** The sheet opens over the app, the person presses Home, and comes back by the app's icon. */
async function homeAndBack() {
    await jest.advanceTimersByTimeAsync(1_000);
    for (const state of ['background', 'active']) {
        for (const hear of [...mockHeard]) hear(state);
        await jest.advanceTimersByTimeAsync(6_000);
    }
}
/** How `work` ended: 'open' until it has. */
function watch(work: Promise<unknown>) {
    const watched = { end: 'open' as unknown };
    void work.then((value) => { watched.end = value; }, (error: Error) => { watched.end = error.message; });
    return watched;
}

beforeEach(() => {
    jest.useFakeTimers();
    mockCreate.mockReset();
    mockGet.mockReset();
});
afterEach(() => jest.useRealTimers());

it('says that the phone gave no answer, and the wallet can be made again', async () => {
    const storage = store();
    const wallet = walletOn(storage);
    mockCreate.mockReturnValueOnce(new Promise(() => undefined));
    const first = watch(wallet.register());
    await homeAndBack();
    expect(first.end).toBe(NO_ANSWER);
    expect(wallet.getState().isPending).toBe(false);
    // Nothing of the first try is kept.
    expect([...storage.map]).toEqual([]);

    mockCreate.mockResolvedValueOnce(made('second'));
    const again = (await wallet.register()) as { walletAddress: string };
    expect(storage.map.get('invisible_wallet_key_id')).toBe('second');
    expect(storage.map.get('invisible_wallet_address')).toBe(again.walletAddress);
    expect(mockCreate).toHaveBeenCalledTimes(2);
});

it('keeps nothing of a passkey whose answer comes after the question was given up', async () => {
    const storage = store();
    const wallet = walletOn(storage);
    let answer: (value: unknown) => void = () => undefined;
    mockCreate.mockReturnValueOnce(new Promise((ok) => { answer = ok; }));
    const first = watch(wallet.register());
    await homeAndBack();
    expect(first.end).toBe(NO_ANSWER);
    answer(made('late'));
    await jest.advanceTimersByTimeAsync(1_000);
    expect([...storage.map]).toEqual([]);
    expect(wallet.getState().address).toBeNull();
});

it('gives up a lost question for a signature in the same way', async () => {
    mockGet.mockReturnValueOnce(new Promise(() => undefined));
    const asked = watch(webAuthnProvider.authenticate({ challenge: new ArrayBuffer(32), credentialId: 'AAAA' }));
    await homeAndBack();
    expect(asked.end).toBe(NO_ANSWER);
    expect(mockHeard.size).toBe(0);
});
