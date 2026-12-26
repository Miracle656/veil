import { useCallback, useState } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';

import { phoneLetsNotify } from '../lib/notifications';

/**
 * Whether the phone refuses Veil's notifications, whatever is switched on in the app. Read
 * when the page comes to the front and when somebody comes back from the phone's settings.
 */
export function usePhoneNotices(): { refused: boolean; look: () => Promise<void> } {
  const [refused, setRefused] = useState(false);
  const look = useCallback(async () => {
    const lets = await phoneLetsNotify();
    if (lets !== null) setRefused(!lets);
  }, []);
  useFocusEffect(
    useCallback(() => {
      void look();
      const heard = AppState.addEventListener('change', (to) => to === 'active' && void look());
      return () => heard.remove();
    }, [look]),
  );
  return { refused, look };
}
