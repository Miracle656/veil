import { useCallback } from 'react';
import { BackHandler } from 'react-native';
import { useFocusEffect } from 'expo-router';

/** Android's back goes one step back inside a screen: to `step` when there is one, otherwise out of the screen as always. */
export function useBack(step: (() => void) | null): void {
  useFocusEffect(
    useCallback(() => {
      if (!step) return;
      const listening = BackHandler.addEventListener('hardwareBackPress', () => {
        step();
        return true;
      });
      return () => listening.remove();
    }, [step]),
  );
}
