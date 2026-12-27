/**
 * What the app does before it shows anything of a wallet.
 *
 * A fresh start of the app asks for the phone's own lock when a wallet is on
 * the phone. components/StartGate.tsx acts on the answer given here.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import * as LocalAuthentication from 'expo-local-authentication';
import { Platform } from 'react-native';

import { hasStoredWallet } from './walletStore';

/** Set once somebody has been told that their phone has no lock of its own. */
export const TOLD_NO_PHONE_LOCK_KEY = 'veil_told_no_phone_lock';

export type StartAnswer = {
  /**
   * `open`: go on. `lock`: ask for the phone's lock first. `tell`: the phone has
   * no lock, and this person has not been told yet.
   */
  first: 'open' | 'lock' | 'tell';
  /** Whether a wallet was on the phone when the app started. */
  hadWallet: boolean;
};

/** True in Expo Go, where the lock is not armed: it has no passkeys. */
const IN_EXPO_GO = Constants.executionEnvironment === ExecutionEnvironment.StoreClient;

export async function startAnswer(): Promise<StartAnswer> {
  // A wallet that cannot be looked for may still be there. The owner of the
  // phone can always answer its lock, so asking costs them a touch.
  const hadWallet = await hasStoredWallet().catch(() => true);
  if (!hadWallet || IN_EXPO_GO || Platform.OS === 'web') return { first: 'open', hadWallet };

  return { first: (await phoneHasLock()) ? 'lock' : await tellOnce(), hadWallet };
}

/** Whether the phone has a lock. Not known counts as yes: the lock screen finds out. */
async function phoneHasLock(): Promise<boolean> {
  const level = await LocalAuthentication.getEnrolledLevelAsync().catch(() => null);
  if (level === LocalAuthentication.SecurityLevel.NONE) return false;
  // Should the lock be taken off again one day, that is worth a word again.
  void AsyncStorage.removeItem(TOLD_NO_PHONE_LOCK_KEY).catch(() => undefined);
  return true;
}

async function tellOnce(): Promise<'open' | 'tell'> {
  const told = await AsyncStorage.getItem(TOLD_NO_PHONE_LOCK_KEY).catch(() => null);
  return told ? 'open' : 'tell';
}

export async function noteToldNoPhoneLock(): Promise<void> {
  // A failed write only means the person reads it once more.
  await AsyncStorage.setItem(TOLD_NO_PHONE_LOCK_KEY, '1').catch(() => undefined);
}

type PhoneAnswer = { success: boolean; error?: string };

/**
 * Puts one question to the phone. When Android draws the app anew while a question is open (another text size, a phone
 * that is folded), the answer to it is lost, and expo-local-authentication lets no other one through ("app_cancel"). So
 * that one is taken back, and this one is asked once more.
 */
export async function askPhone(ask: () => Promise<PhoneAnswer>, takeBack: () => Promise<unknown> = dropPhoneLockQuestion): Promise<PhoneAnswer> {
  const answer = await ask();
  if (answer.success || answer.error !== 'app_cancel' || Platform.OS !== 'android') return answer;
  await takeBack();
  return ask();
}

/** `cancelled`: the person closed the question themselves, which needs no comment. */
export type UnlockResult = 'unlocked' | 'no-phone-lock' | 'cancelled' | 'failed';

/**
 * Ask for the phone's lock: a fingerprint, a face, or its PIN, pattern or
 * password.
 */
export async function askPhoneLock(): Promise<UnlockResult> {
  try {
    // `isEnrolledAsync` only reports a saved fingerprint or face. The enrolled
    // LEVEL counts a PIN or a pattern as the lock it is.
    const level = await LocalAuthentication.getEnrolledLevelAsync().catch(() => null);
    if (level === LocalAuthentication.SecurityLevel.NONE) return 'no-phone-lock';

    const result = await askPhone(() =>
      LocalAuthentication.authenticateAsync({
        promptMessage: 'Unlock Veil',
        cancelLabel: 'Cancel',
        disableDeviceFallback: false,
      }),
    );
    if (result.success) return 'unlocked';
    // The phone's own words for "there is nothing to ask for". On Android
    // `not_enrolled` is only given when no PIN, pattern or password is set.
    if (result.error === 'passcode_not_set') return 'no-phone-lock';
    if (result.error === 'not_enrolled' && Platform.OS === 'android') return 'no-phone-lock';
    return result.error === 'user_cancel' ? 'cancelled' : 'failed';
  } catch {
    return 'failed';
  }
}

/** Take back a question that is still open, so that a new one can be asked. */
export async function dropPhoneLockQuestion(): Promise<void> {
  if (Platform.OS !== 'android') return;
  await LocalAuthentication.cancelAuthenticate().catch(() => undefined);
}
