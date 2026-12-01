import AsyncStorage from '@react-native-async-storage/async-storage';

import { getNetworkName } from './network';

export type BankRecipient = {
  kind: 'bank';
  bankCode: string;
  bankName: string;
  accountNumber: string;
  accountName: string;
};

export type PhoneRecipient = {
  kind: 'phone';
  phoneNumber: string;
  network: string;
};

export type MeterRecipient = {
  kind: 'meter';
  meterNumber: string;
  provider: string;
  meterType: 'prepaid' | 'postpaid';
};

export type SavedRecipient = BankRecipient | PhoneRecipient | MeterRecipient;
export type RecipientKind = SavedRecipient['kind'];

export const SAVED_RECIPIENTS_KEY = 'veil_saved_recipients';

/**
 * Storage key for one wallet's list on the active network.
 *
 * Keyed by wallet address as well as network, so a second wallet on the same
 * phone (or the next wallet after a reset) never sees the bank accounts, phone
 * numbers and meters someone else saved. Kept in AsyncStorage on this device
 * only; nothing here is sent to a server or logged.
 */
export function savedRecipientsKey(walletAddress: string): string {
  const suffix = getNetworkName() === 'mainnet' ? '_mainnet' : '';
  return `${SAVED_RECIPIENTS_KEY}${suffix}:${walletAddress}`;
}

function identity(recipient: SavedRecipient): string {
  switch (recipient.kind) {
    case 'bank':
      return `${recipient.kind}:${recipient.bankCode}:${recipient.accountNumber}`;
    case 'phone':
      return `${recipient.kind}:${recipient.phoneNumber}`;
    case 'meter':
      return `${recipient.kind}:${recipient.provider}:${recipient.meterType}:${recipient.meterNumber}`;
  }
}

export function addRecipient(list: SavedRecipient[], recipient: SavedRecipient): SavedRecipient[] {
  return [recipient, ...list.filter((item) => identity(item) !== identity(recipient))];
}

export function removeRecipient(
  list: SavedRecipient[],
  recipient: SavedRecipient
): SavedRecipient[] {
  return list.filter((item) => identity(item) !== identity(recipient));
}

export function listRecipients<K extends RecipientKind>(
  list: SavedRecipient[],
  kind: K
): Extract<SavedRecipient, { kind: K }>[] {
  return list.filter((item): item is Extract<SavedRecipient, { kind: K }> => item.kind === kind);
}

function isRecipient(value: unknown): value is SavedRecipient {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  if (item.kind === 'bank')
    return ['bankCode', 'bankName', 'accountNumber', 'accountName'].every(
      (key) => typeof item[key] === 'string'
    );
  if (item.kind === 'phone')
    return typeof item.phoneNumber === 'string' && typeof item.network === 'string';
  if (item.kind === 'meter')
    return (
      typeof item.meterNumber === 'string' &&
      typeof item.provider === 'string' &&
      (item.meterType === 'prepaid' || item.meterType === 'postpaid')
    );
  return false;
}

async function loadFromKey(key: string): Promise<SavedRecipient[]> {
  const raw = await AsyncStorage.getItem(key);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isRecipient) : [];
  } catch {
    return [];
  }
}

/** The saved list for one wallet. An empty address has no list. */
export function loadSavedRecipients(walletAddress: string): Promise<SavedRecipient[]> {
  if (!walletAddress) return Promise.resolve([]);
  return loadFromKey(savedRecipientsKey(walletAddress));
}

// Serialize writes so a quick save followed by a delete cannot restore stale data.
let pending: Promise<unknown> = Promise.resolve();

function update(
  walletAddress: string,
  change: (list: SavedRecipient[]) => SavedRecipient[]
): Promise<SavedRecipient[]> {
  // Without a wallet there is nobody to save for, so nothing is written.
  if (!walletAddress) return Promise.resolve([]);
  const key = savedRecipientsKey(walletAddress);
  const next = pending
    .catch(() => undefined)
    .then(async () => {
      const list = change(await loadFromKey(key));
      await AsyncStorage.setItem(key, JSON.stringify(list));
      return list;
    });
  pending = next;
  return next;
}

export function saveRecipient(
  walletAddress: string,
  recipient: SavedRecipient
): Promise<SavedRecipient[]> {
  return update(walletAddress, (list) => addRecipient(list, recipient));
}

export function deleteRecipient(
  walletAddress: string,
  recipient: SavedRecipient
): Promise<SavedRecipient[]> {
  return update(walletAddress, (list) => removeRecipient(list, recipient));
}

/** Remove one wallet's saved list on the active network. Other wallets keep theirs. */
export async function clearSavedRecipients(walletAddress: string | null): Promise<void> {
  await pending.catch(() => undefined);
  if (!walletAddress) return;
  await AsyncStorage.removeItem(savedRecipientsKey(walletAddress));
}
