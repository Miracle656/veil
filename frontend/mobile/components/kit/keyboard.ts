import { useEffect, useState } from 'react';
import { KeyboardEvents } from 'react-native-keyboard-controller';

import { useMeasures } from './useMeasures';

/**
 * How far the keyboard reaches above what Android keeps for itself: where it will stand,
 * from the moment it begins to come, and 0 from the moment it begins to go. For room
 * that has to be laid out: it is laid out once each way, by React itself, and the
 * keyboard slides over it. What follows the keyboard frame by frame only moves and is
 * never laid out, so that all layout comes from one thread.
 */
export function useKeyboardRoom(): number {
  const { bottom } = useMeasures();
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const up = ({ height }: { height: number }) => setHeight(height);
    const down = () => setHeight(0);
    const heard = [KeyboardEvents.addListener('keyboardWillShow', up), KeyboardEvents.addListener('keyboardDidShow', up), KeyboardEvents.addListener('keyboardWillHide', down), KeyboardEvents.addListener('keyboardDidHide', down)];
    return () => heard.forEach((one) => one.remove());
  }, []);
  return Math.max(0, height - bottom);
}
