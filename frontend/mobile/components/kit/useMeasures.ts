import { useMemo } from 'react';
import { useWindowDimensions } from 'react-native';
import { useSafeAreaFrame, useSafeAreaInsets } from 'react-native-safe-area-context';

export type Measures = {
  /** The whole screen, from edge to edge. */
  width: number;
  height: number;
  /** The status bar. */
  top: number;
  /** What Android keeps at the bottom: 24 for the line, 48 for three buttons. */
  bottom: number;
  /** Three buttons at the bottom: nothing may scroll under them. */
  threeButtons: boolean;
  /** Under 780 high. */
  small: boolean;
  /** Under 380 wide. */
  narrow: boolean;
  /** The phone's text size, up to 1.3: what Inter and Lora are multiplied with. */
  text: number;
  /** Text at 1.15 or more. */
  large: boolean;
  /** The height between the bars, less what larger text takes of it. */
  between: number;
  /** Room for number keys at their full height, and all that stands above them. A phone 800 high has it not. */
  roomy: boolean;
};

/** The sizes of this phone. It never measures: it is right in the first frame. */
export function useMeasures(): Measures {
  const { width, height } = useSafeAreaFrame();
  const { top, bottom } = useSafeAreaInsets();
  const { fontScale } = useWindowDimensions();
  return useMemo(() => {
    const text = Math.min(1.3, Math.max(0.85, fontScale || 1));
    const between = height - top - bottom - Math.round(Math.max(0, text - 1) * 50);
    return { width, height, top, bottom, threeButtons: bottom >= 40, small: height < 780, narrow: width < 380, text, large: text >= 1.15, between, roomy: between >= 830 };
  }, [width, height, top, bottom, fontScale]);
}
