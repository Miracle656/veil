import type { ComponentType, ReactNode } from 'react';
import type { ViewProps } from 'react-native';
import { requireNativeViewManager, requireOptionalNativeModule } from 'expo-modules-core';

/**
 * The part of the cover that Android shows by itself, in the moment the app is left
 * (modules/veil-cover). Null where the module is not there.
 */
/** `keepsHidden`: the module keeps its view out of sight until the app is left. Only such a one is used. */
type VeilCover = { keepsHidden?: boolean; phoneAsks: (asks: boolean) => void; release: () => void; barButtons?: (dark: boolean) => void };

const found = requireOptionalNativeModule<VeilCover>('VeilCover');
const native = found?.keepsHidden ? found : null;

export const HeldCover: ComponentType<ViewProps & { children?: ReactNode }> | null = native ? requireNativeViewManager('VeilCover') : null;

export const notePhoneAsks = (asks: boolean): void => native?.phoneAsks(asks);
export const releaseHeldCover = (): void => native?.release();
/** Android's three buttons: dark ones on a light colour. A build without this keeps Android's grey band. */
export const colourBarButtons = (dark: boolean): void => native?.barButtons?.(dark);
