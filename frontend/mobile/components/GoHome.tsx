import { useEffect, useRef } from 'react';
import { View } from 'react-native';
import { useRouter, type Href } from 'expo-router';

import { useGround } from './kit';

/**
 * An old address of something that is on Home or beside it now. It goes back to the
 * places at the bottom instead of opening them a second time on top, so Android's
 * back still closes the app from Home.
 */
export function GoHome({ to }: { to: Href }) {
  const router = useRouter();
  const { bg } = useGround();
  const gone = useRef(false);
  useEffect(() => {
    if (gone.current) return;
    gone.current = true;
    router.dismissTo(to);
  }, [router, to]);
  return <View style={{ flex: 1, backgroundColor: bg }} />;
}
