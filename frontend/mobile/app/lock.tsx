import { useCallback, useEffect } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';

import { useGround } from '../components/kit';
import { coverLocked, coverOff } from '../lib/cover';
import { noteUnlocked, takeLockReturn } from '../lib/lockReturn';
import { startVisit } from '../lib/whatsNew';

/**
 * The lock while the app is running, after an idle time or a long time in the
 * background (hooks/useInactivityLock.ts). This route only takes the place of the
 * screen that was open, so that nothing of it is left; what is seen is the cover
 * (components/StartGate.tsx), which lies over everything. A fresh start is locked
 * before any screen exists, by the same component.
 *
 * Unlocking goes back to the screen the lock covered, where somebody may be in the
 * middle of a swap or a cash-out. Never through the entry route, which reads as a
 * second loading screen, and to the dashboard only when no screen was noted.
 */
export default function LockScreen() {
  const router = useRouter();
  const { bg } = useGround();

  const leave = useCallback(() => {
    noteUnlocked();
    startVisit();
    router.replace((takeLockReturn() ?? '/dashboard') as never);
    coverOff();
  }, [router]);

  useEffect(() => coverLocked(leave), [leave]);

  return <View style={{ flex: 1, backgroundColor: bg }} testID="lock-route" />;
}
