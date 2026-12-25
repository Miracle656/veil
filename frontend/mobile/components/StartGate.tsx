import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { AppState, StyleSheet, View } from 'react-native';

import { coverOff, getCover, isCoverArmed, subscribeToCover } from '../lib/cover';
import { noteLockShown, noteUnlocked } from '../lib/lockReturn';
import { HeldCover } from '../lib/nativeCover';
import { noteToldNoPhoneLock, startAnswer, type StartAnswer } from '../lib/startLock';
import { noteOpening } from '../lib/whatsNew';
import { ScreenDrawn } from './start/clocks';
import { CoverPicture } from './start/CoverPicture';
import { LockView, NoPhoneLockView } from './LockView';
import { OpeningGround } from './OpeningGround';

/**
 * Stands before the whole app when it starts. While a wallet is on the phone
 * and the phone's lock has not been answered, nothing behind this exists: no
 * screen, no provider, and no request but the one that reads the balance. So nothing can show for a moment, and a link
 * or a notification cannot get to work early.
 *
 * Later it also draws the cover over the app: when the app is left, and when the
 * lock is due again (lib/cover.ts). One cover for all three, so it never blinks
 * between them, and it lifts off whatever is below.
 *
 * What opened the app is not lost. The router keeps the link the app was opened
 * with and shows that screen first; a notification is read once the app is there
 * (hooks/useNotifications.ts); a link that arrives while the lock is up waits in
 * lib/pendingRoute.ts (app/+native-intent.ts).
 *
 * The answer lives in this component and not in a module, so each opening of the
 * app's window asks anew.
 */
export function StartGate({ children, whileLocked }: { children: ReactNode; /** What may be read while the lock is being answered. It shows nothing. */ whileLocked?: () => void }) {
  const [step, setStep] = useState<'looking' | StartAnswer['first']>('looking');
  const cover = useSyncExternalStore(subscribeToCover, getCover, getCover);
  const armed = useSyncExternalStore(subscribeToCover, isCoverArmed, isCoverArmed);

  const open = useCallback(() => {
    noteUnlocked();
    setStep('open');
  }, []);

  const ahead = useRef(whileLocked);
  useEffect(() => {
    let cancelled = false;
    // The cover belongs to one window, so a new one begins with none to lift.
    coverOff();
    // Until the answer is known, a link has to wait as well.
    noteLockShown();
    noteOpening();
    void startAnswer().then(({ first }) => {
      if (cancelled) return;
      if (first === 'open') open();
      else setStep(first);
      if (first === 'lock') ahead.current?.();
    });
    return () => {
      cancelled = true;
    };
  }, [open]);

  // Somebody went to set a lock, and comes back with one: from now on it is asked for.
  useEffect(() => {
    if (step !== 'tell') return;
    const heard = AppState.addEventListener('change', (to) => {
      if (to === 'active') void startAnswer().then(({ first }) => first === 'lock' && setStep((now) => (now === 'tell' ? 'lock' : now)));
    });
    return () => heard.remove();
  }, [step]);

  const covered = step === 'lock' ? 'locked' : step === 'open' && cover.is !== 'off' ? cover.is : null;
  // The cover stays drawn until it has lifted.
  const [there, setThere] = useState(false);
  if (covered && !there) setThere(true);
  const lifted = useCallback(() => setThere(false), []);
  const unlocked = cover.is === 'locked' ? cover.unlocked : open;

  return (
    <>
      {step === 'open' ? (
        <>
          {children}
          <ScreenDrawn />
        </>
      ) : null}
      {step === 'looking' ? <OpeningGround /> : null}
      {step === 'tell' ? (
        <NoPhoneLockView
          onContinue={() => {
            void noteToldNoPhoneLock();
            open();
          }}
        />
      ) : null}
      {/* Beside the screen, until Android shows it by itself in the moment the app is left. */}
      {HeldCover && step === 'open' && armed ? (
        // A native view does not know `pointerEvents`: the one around it lets every finger through.
        <View style={[StyleSheet.absoluteFill, HELD]} pointerEvents="none" importantForAccessibility="no-hide-descendants">
          <HeldCover style={styles.held}>
            <CoverPicture />
          </HeldCover>
        </View>
      ) : null}
      {there ? <LockView is={covered ?? 'open'} onUnlocked={unlocked} onNoPhoneLock={unlocked} onGone={lifted} /> : null}
    </>
  );
}

/** Above the app and What's new, under the cover that moves. */
const HELD = { zIndex: 998, elevation: 998 };
const styles = StyleSheet.create({ held: { flex: 1 } });
