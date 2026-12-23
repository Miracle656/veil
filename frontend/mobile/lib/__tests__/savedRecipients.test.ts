import AsyncStorage from '@react-native-async-storage/async-storage';

const mockNetwork = { current: 'testnet' as 'testnet' | 'mainnet' };
jest.mock('../network', () => ({ getNetworkName: () => mockNetwork.current }));

import {
  SAVED_RECIPIENTS_KEY,
  addRecipient,
  clearSavedRecipients,
  deleteRecipient,
  listRecipients,
  loadSavedRecipients,
  removeRecipient,
  saveRecipient,
  savedRecipientsKey,
  type SavedRecipient,
} from '../savedRecipients';

// Made-up placeholders, not real accounts or wallets.
const WALLET_A = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const WALLET_B = 'CBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';

const bank: SavedRecipient = {
  kind: 'bank',
  bankCode: '001',
  bankName: 'Example Bank',
  accountNumber: '0000000000',
  accountName: 'Sample Recipient',
};
const phone: SavedRecipient = {
  kind: 'phone',
  phoneNumber: '00000000000',
  network: 'Example Network',
};
const meter: SavedRecipient = {
  kind: 'meter',
  meterNumber: '000000000001',
  provider: 'EXAMPLE',
  meterType: 'prepaid',
};

beforeEach(async () => {
  mockNetwork.current = 'testnet';
  await AsyncStorage.clear();
});

it('adds, lists, updates and removes one kind without changing the others', () => {
  const list = addRecipient(addRecipient(addRecipient([], bank), phone), meter);
  expect(listRecipients(list, 'bank')).toEqual([bank]);
  const updated = { ...bank, accountName: 'Updated Sample' };
  const replaced = addRecipient(list, updated);
  expect(listRecipients(replaced, 'bank')).toEqual([updated]);
  expect(removeRecipient(replaced, updated)).toEqual([meter, phone]);
});

it('persists and clears recipients on this device', async () => {
  await saveRecipient(WALLET_A, bank);
  await saveRecipient(WALLET_A, phone);
  await saveRecipient(WALLET_A, meter);
  expect(await loadSavedRecipients(WALLET_A)).toEqual([meter, phone, bank]);
  await deleteRecipient(WALLET_A, phone);
  expect(listRecipients(await loadSavedRecipients(WALLET_A), 'phone')).toEqual([]);
  await clearSavedRecipients(WALLET_A);
  expect(await AsyncStorage.getItem(savedRecipientsKey(WALLET_A))).toBeNull();
});

it('ignores malformed local data', async () => {
  await AsyncStorage.setItem(savedRecipientsKey(WALLET_A), '{bad json');
  expect(await loadSavedRecipients(WALLET_A)).toEqual([]);
});

describe('per-wallet isolation', () => {
  it('keys the list by network and wallet address', () => {
    expect(savedRecipientsKey(WALLET_A)).toBe(`${SAVED_RECIPIENTS_KEY}:${WALLET_A}`);
    mockNetwork.current = 'mainnet';
    expect(savedRecipientsKey(WALLET_A)).toBe(`${SAVED_RECIPIENTS_KEY}_mainnet:${WALLET_A}`);
    expect(savedRecipientsKey(WALLET_A)).not.toBe(savedRecipientsKey(WALLET_B));
  });

  it('never shows one wallet the recipients another wallet saved', async () => {
    await saveRecipient(WALLET_A, bank);
    await saveRecipient(WALLET_A, phone);

    expect(await loadSavedRecipients(WALLET_B)).toEqual([]);

    await saveRecipient(WALLET_B, meter);
    expect(await loadSavedRecipients(WALLET_B)).toEqual([meter]);
    expect(await loadSavedRecipients(WALLET_A)).toEqual([phone, bank]);
  });

  it('keeps the same wallet apart on each network', async () => {
    await saveRecipient(WALLET_A, bank);
    mockNetwork.current = 'mainnet';
    expect(await loadSavedRecipients(WALLET_A)).toEqual([]);
  });

  it('deletes and clears only the given wallet', async () => {
    await saveRecipient(WALLET_A, bank);
    await saveRecipient(WALLET_B, bank);

    await deleteRecipient(WALLET_B, bank);
    expect(await loadSavedRecipients(WALLET_A)).toEqual([bank]);

    await saveRecipient(WALLET_B, phone);
    await clearSavedRecipients(WALLET_A);
    expect(await loadSavedRecipients(WALLET_A)).toEqual([]);
    expect(await loadSavedRecipients(WALLET_B)).toEqual([phone]);
  });

  it('does not read or write anything without a wallet address', async () => {
    expect(await saveRecipient('', bank)).toEqual([]);
    expect(await loadSavedRecipients('')).toEqual([]);
    await clearSavedRecipients(null);
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
  });

  it('does not use the old shared key', async () => {
    await saveRecipient(WALLET_A, bank);
    expect(await AsyncStorage.getItem(SAVED_RECIPIENTS_KEY)).toBeNull();
    expect(await AsyncStorage.getItem(`${SAVED_RECIPIENTS_KEY}_mainnet`)).toBeNull();
  });
});
