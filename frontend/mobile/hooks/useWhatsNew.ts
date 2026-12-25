import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { usePathname, useRouter } from 'expo-router';

import { endFirstTour, hasToured, noteToured } from '../lib/firstTour';
import {
  closeWhatsNew,
  getWhatsNew,
  HOME_PATH,
  noteBusy,
  openWhatsNew,
  subscribeToWhatsNew,
  whatsNewAnswer,
  type WhatsNewCard,
  type WhatsNewState,
} from '../lib/whatsNew';
import { setWalletMode } from '../lib/walletMode';
import { notificationQuestionSettled } from './usePushRegistration';

/** Screens somebody passes on the way to Home. Any other one is a purpose. */
const ON_THE_WAY = ['/', '/lock', '/offline', HOME_PATH];
/** To their first wallet, somebody new comes by these. Later on they are a purpose like any other. */
const TO_A_WALLET = ['/welcome', '/create-wallet', '/login', '/recover'];

export type UseWhatsNew = {
  /** The cards to draw and how they may move, or null for nothing. */
  open: WhatsNewState['open'];
  close: () => void;
  /** Close, and go where the card points. */
  tryIt: (card: WhatsNewCard) => void;
};

/**
 * Puts What's new up when the rules in lib/whatsNew.ts allow it. Mount it once,
 * beside the navigator, in the component that draws the cards: whatever is up
 * here counts as seen.
 */
export function useWhatsNew(): UseWhatsNew {
  const router = useRouter();
  const pathname = usePathname();
  const { open, turn } = useSyncExternalStore(subscribeToWhatsNew, getWhatsNew, getWhatsNew);

  const pathRef = useRef(pathname);
  useEffect(() => {
    pathRef.current = pathname;
    // They have found it, by its card or without.
    if (pathname === '/receive') void endFirstTour();
    // Settings is where it is asked for, so going there must not close it, and
    // by then nothing is up that came by itself.
    if (TO_A_WALLET.includes(pathname)) {
      void hasToured().then((toured) => {
        if (toured) noteBusy();
      });
    } else if (!ON_THE_WAY.includes(pathname)) noteBusy();
  }, [pathname]);

  useEffect(() => {
    if (pathname !== HOME_PATH) return;
    let cancelled = false;
    void whatsNewAnswer({
      path: () => pathRef.current,
      toured: hasToured,
      permissionSettled: notificationQuestionSettled,
    }).then((answer) => {
      if (cancelled) return;
      openWhatsNew(answer);
      // Nothing to go through: whatever waits for the end of it may begin.
      if (answer.reason === 'seen' || answer.reason === 'nothing-new') void noteToured();
    });
    return () => {
      cancelled = true;
    };
  }, [pathname, turn]);

  const close = useCallback(() => {
    closeWhatsNew();
    void noteToured();
  }, []);

  const tryIt = useCallback(
    (card: WhatsNewCard) => {
      close();
      if (card.id === 'mode-switch') {
        if (pathRef.current !== HOME_PATH) router.navigate(HOME_PATH);
        // Home is seen in Basic for a moment, and then it changes.
        setWalletMode('basic');
        setTimeout(() => setWalletMode('defi'), 420);
      } else router.navigate(card.route as never);
    },
    [close, router],
  );

  return { open, close, tryIt };
}
