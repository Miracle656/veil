/** The pages behind Settings in their states: passkeys, permissions, the address book, the recovery file, the network, voice, privacy. */
import { act, byId, draw, press, SMALL, wordsOf, type Tree } from '../components/kit/testing';

import type { ReactElement } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

import Contacts from '../app/contacts';
import Backup from '../app/settings/backup';
import Network from '../app/settings/network';
import Passkeys from '../app/settings/passkeys';
import Permissions from '../app/settings/permissions';
import Privacy from '../app/settings/privacy';
import Voice from '../app/settings/voice';
import { PasskeyCeremonyError } from '../lib/passkeyOutcome';

const WALLET = `C${'A'.repeat(55)}`;
const mockPush = jest.fn();
let mockAddress: string | null = WALLET;
let mockDeployed = true;
let mockSigners: () => Promise<{ index: number; publicKey: string }[]> = async () => [];
let mockSaved: { credentialId: string; publicKey: string; status: string }[] = [];
let mockGrants: unknown[] = [];
const mockRevoke = jest.fn();
const mockRevokeAll = jest.fn();
const mockAdd = jest.fn();
const mockExport = jest.fn(async (_passphrase: string) => ({ uri: 'file:///x', filename: 'veil-backup.json' }));
const mockShare = jest.fn(async () => true);
const mockFund = jest.fn(async (_address: string) => true);

jest.mock('expo-router', () => {
  const router = { push: (to: string) => mockPush(to), back: jest.fn(), canGoBack: () => true, replace: jest.fn() };
  return { useRouter: () => router, useFocusEffect: (effect: () => void) => jest.requireActual('react').useEffect(effect, [effect]) };
});
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));
jest.mock('../hooks/useOriginPermissions', () => ({ useOriginPermissions: () => ({ grants: mockGrants, isHydrated: true, revoke: (...a: unknown[]) => mockRevoke(...a), revokeAll: () => mockRevokeAll() }) }));
jest.mock('../lib/walletStore', () => ({ getWalletAddress: async () => mockAddress, getPasskeyPublicKey: async () => '04aabbccddee0011', getPasskeyId: async () => 'id', getSignerSecret: async () => null }));
jest.mock('../lib/contractSpend', () => ({ isWalletDeployed: async () => mockDeployed }));
jest.mock('../lib/signers', () => ({ readSigners: () => mockSigners() }));
jest.mock('../lib/additionalSigners', () => ({ listAdditionalSigners: async () => mockSaved, forgetPendingSigner: jest.fn(async () => undefined) }));
jest.mock('../lib/addPasskeySigner', () => ({ addPasskeySigner: () => mockAdd(), finishPendingSigner: jest.fn() }));
jest.mock('../lib/backupFile', () => ({ exportBackupToFile: (p: string) => mockExport(p), shareBackupFile: () => mockShare(), pickBackupFile: jest.fn(), restoreFromFile: jest.fn() }));
jest.mock('../lib/backupRestore', () => ({ restoreBackupWithSignerCheck: jest.fn() }));
jest.mock('../lib/activity', () => ({ getFeePayerAddress: async () => 'GSPENDING' }));
jest.mock('../lib/classicWallet', () => ({ fundWithFriendbot: (address: string) => mockFund(address) }));
jest.mock('../lib/passkey', () => ({ requirePasskey: jest.fn(async () => undefined) }));

const settle = () => act(async () => new Promise((ok) => setTimeout(ok, 10)));
const show = async (el: ReactElement, phone?: typeof SMALL) => {
  const tree = draw(el, phone);
  await settle();
  return tree;
};
const type = (tree: Tree, id: string, text: string) => {
  const field = tree.root.findAll((n) => n.props.testID === id && typeof n.props.onChange === 'function')[0];
  act(() => field.props.onChange(text));
};
const said = (tree: Tree) => wordsOf(tree).join(' ');

beforeEach(async () => {
  jest.clearAllMocks();
  mockAddress = WALLET;
  mockDeployed = true;
  mockSigners = async () => [
    { index: 0, publicKey: '04aabbccddee0011' },
    { index: 1, publicKey: '04ffeeddccbbaa99' },
  ];
  mockSaved = [];
  mockGrants = [];
  await AsyncStorage.clear();
});

describe('passkeys', () => {
  it('names the one of this phone and the other', async () => {
    const tree = await show(<Passkeys />, SMALL);
    expect(wordsOf(tree)).toEqual(expect.arrayContaining(['This phone', 'Passkey number 1', 'Add a passkey']));
  });

  it('says what adding does before it happens', async () => {
    mockAdd.mockResolvedValue({ signer: { status: 'active', signerIndex: 2 } });
    const tree = await show(<Passkeys />);
    press(tree, 'passkeys-add');
    expect(said(tree)).toContain('The passkey of this phone and the address of this wallet stay as they are.');
    expect(mockAdd).not.toHaveBeenCalled();
    press(tree, 'passkeys-add-yes');
    await settle();
    expect(said(tree)).toContain('The new passkey opens this wallet now.');
  });

  it('has no list before the first payment, and no button that could not work', async () => {
    mockDeployed = false;
    const tree = await show(<Passkeys />);
    expect(said(tree)).toContain('The wallet goes on the ledger with its first payment.');
    expect(byId(tree, 'passkeys-add')).toBeUndefined();
  });

  it('says in a sentence that it could not be read, without the words of a library', async () => {
    mockSigners = async () => {
      throw new Error('HostError: Error(Storage, MissingValue)');
    };
    const tree = await show(<Passkeys />);
    expect(said(tree)).not.toContain('HostError');
    expect(wordsOf(tree)).toContain('Try again');
  });

  it('says that nothing was sent only of a passkey that failed, not of a network that did not answer', async () => {
    const tree = await show(<Passkeys />);
    const add = async (error: Error) => {
      mockAdd.mockRejectedValueOnce(error);
      press(tree, 'passkeys-add');
      await settle();
      press(tree, 'passkeys-add-yes');
      await settle();
      return said(tree);
    };
    expect(await add(new PasskeyCeremonyError('failed', 'The passkey did not work. Nothing was sent.'))).toContain('The passkey did not work. Nothing was sent.');
    const words = await add(new Error('Network Error'));
    expect(words).toContain('Stellar did not answer just now.');
    expect(words).not.toContain('Nothing was sent');
  });

  it('offers a bare key no passkeys', async () => {
    mockAddress = 'GAFCHAJFVI75AIM4DLVI3IRHRXSI7Y2S2KHQCSTX2LEDELAYHE5LK6HI';
    const tree = await show(<Passkeys />);
    expect(said(tree)).toContain('This wallet is a bare key and has no passkey.');
    expect(byId(tree, 'passkeys-add')).toBeUndefined();
  });

  it('lets one that was not finished be finished or forgotten', async () => {
    mockSaved = [{ credentialId: 'c', publicKey: '04deadbeef001122', status: 'pending' }];
    expect(wordsOf(await show(<Passkeys />))).toEqual(expect.arrayContaining(['Not finished', 'Forget', 'Finish']));
  });
});

describe('permissions', () => {
  it('says that there are none', async () => {
    expect(said(await show(<Permissions />))).toContain('No site has a permission.');
  });

  it('takes one back after a question, and all of them after another', async () => {
    const site = (origin: string) => ({ origin, grants: [{ scope: 'address_disclosure', grantedAt: 0 }] });
    mockGrants = [site('https://one.example'), site('https://two.example')];
    const tree = await show(<Permissions />);
    press(tree, 'Take back: It sees your address, https://one.example');
    expect(mockRevoke).not.toHaveBeenCalled();
    press(tree, 'permissions-take');
    expect(mockRevoke).toHaveBeenCalledWith('https://one.example', 'address_disclosure');
    press(tree, 'permissions-all');
    press(tree, 'permissions-take');
    expect(mockRevokeAll).toHaveBeenCalledTimes(1);
  });
});

describe('the address book', () => {
  it('is empty, takes somebody in, refuses what is no address, and sends to them', async () => {
    const tree = await show(<Contacts />);
    expect(wordsOf(tree)).toContain('Nobody yet');
    press(tree, 'contacts-add');
    press(tree, 'contact-keep');
    expect(said(tree)).toContain('Give them a name.');
    type(tree, 'contact-name', 'Ada');
    type(tree, 'contact-address', 'GABC');
    press(tree, 'contact-keep');
    expect(said(tree)).toContain('This is not a Stellar address.');
    type(tree, 'contact-address', 'GAFCHAJFVI75AIM4DLVI3IRHRXSI7Y2S2KHQCSTX2LEDELAYHE5LK6HI');
    press(tree, 'contact-keep');
    await settle();
    expect(wordsOf(tree)).toContain('Ada');
    press(tree, 'Ada. GAFC…K6HI');
    press(tree, 'contact-send');
    expect(mockPush).toHaveBeenCalledWith('/send?to=GAFCHAJFVI75AIM4DLVI3IRHRXSI7Y2S2KHQCSTX2LEDELAYHE5LK6HI');
  });
});

describe('the recovery file', () => {
  it('is made only with a passphrase that is long enough and typed twice', async () => {
    const tree = await show(<Backup />, SMALL);
    type(tree, 'backup-passphrase', 'short');
    expect(said(tree)).toContain('Use 12 characters or more.');
    type(tree, 'backup-passphrase', 'long enough by far');
    type(tree, 'backup-passphrase-again', 'long enough by fa');
    expect(said(tree)).toContain('These two are not the same.');
    press(tree, 'backup-make');
    expect(mockExport).not.toHaveBeenCalled();
    type(tree, 'backup-passphrase-again', 'long enough by far');
    press(tree, 'backup-make');
    await settle();
    expect(mockExport).toHaveBeenCalledWith('long enough by far');
    expect(mockShare).toHaveBeenCalledTimes(1);
    expect(wordsOf(tree)).toContain('The file is made');
  });
});

it('gives test money to both accounts, and says so', async () => {
  const tree = await show(<Network />);
  press(tree, 'network-fund');
  await settle();
  expect(mockFund.mock.calls.map(([address]) => address)).toEqual(['GSPENDING', WALLET]);
  expect(said(tree)).toContain('Test money is on its way. It has no value.');
});

it('promises nothing that this version cannot do', async () => {
  const privacy = said(await show(<Privacy />));
  expect(privacy).toContain('This version sends no reports.');
  expect(privacy).not.toMatch(/shield|soon|not yet/i);
  expect(said(await show(<Voice />))).toContain('Voice never signs anything');
});
