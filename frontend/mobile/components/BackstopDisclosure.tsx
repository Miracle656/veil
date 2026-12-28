import React, { useCallback, useEffect, useId, useRef, useState } from 'react';

/**
 * First-loss capital disclosure copy required by #1301.
 *
 * Backstop depositors are protocol first-loss capital, which is materially
 * different from lending or a savings account. These three sentences must be
 * plainly stated before the first deposit:
 *   1. You are insuring this pool, and you are paid for it.
 *   2. When the pool takes a loss, your share value falls, and you cannot leave for 17 days.
 *   3. This is not a savings account and not a deposit.
 */
export const BACKSTOP_DISCLOSURE_COPY = {
  INSURING_POOL: 'You are insuring this pool, and you are paid for it.',
  LOSS_AND_QUEUE:
    'When the pool takes a loss, your share value falls, and you cannot leave for 17 days.',
  NOT_SAVINGS_OR_DEPOSIT: 'This is not a savings account and not a deposit.',
  FIRST_LOSS_MECHANISM:
    "Backstop depositors are the protocol's first-loss capital. Deposits can be used to cover bad debt, reducing share value, and withdrawals are subject to a 17-day queue.",
  ACKNOWLEDGE_CHECKBOX:
    'I understand that I am providing first-loss insurance, my share value can fall, withdrawals take 17 days, and this is not a savings account or deposit.',
  TITLE: 'First-loss capital disclosure',
  BADGE: 'Higher risk',
} as const;

export interface BackstopAcknowledgement {
  poolId: string;
  timestamp: string;
}

/**
 * Theme token contract matching `ThemeColors` in `frontend/mobile/lib/theme.ts`.
 * Declared structurally here so web builds without mobile's `node_modules`
 * continue to typecheck cleanly.
 */
export interface BackstopThemeColors {
  surface: string;
  surfaceMd: string;
  border: string;
  borderStrong: string;
  textStrong: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  accent: string;
  accentText: string;
  onAccent: string;
  danger: string;
  dangerSurface: string;
}

export interface BackstopDisclosureProps {
  poolId: string;
  poolName?: string;
  /** Optional controlled acknowledgement state. */
  acknowledged?: boolean;
  onAcknowledge?: (ack: BackstopAcknowledgement) => void;
  onAcknowledgeChange?: (acknowledged: boolean, ack: BackstopAcknowledgement | null) => void;
  /** Optional theme token overrides (mobile reads `useTheme()` automatically). */
  colors?: Partial<BackstopThemeColors>;
  children?: React.ReactNode | ((props: { acknowledged: boolean }) => React.ReactNode);
  style?: React.CSSProperties | Record<string, unknown> | unknown[];
}

const FALLBACK_DARK_THEME: BackstopThemeColors = {
  surface: 'rgba(255,255,255,0.03)',
  surfaceMd: 'rgba(255,255,255,0.06)',
  border: 'rgba(255,255,255,0.08)',
  borderStrong: 'rgba(255,255,255,0.22)',
  textStrong: '#FFFFFF',
  textPrimary: '#F6F7F8',
  textSecondary: 'rgba(246,247,248,0.62)',
  textMuted: 'rgba(246,247,248,0.55)',
  accent: '#FDDA24',
  accentText: '#FDDA24',
  onAccent: '#0F0F0F',
  danger: '#E06A5B',
  dangerSurface: 'rgba(224,106,91,0.14)',
};

interface BackstopFontFamily {
  accent: string;
  body: string;
  bodyMedium: string;
  bodySemiBold: string;
}

const FALLBACK_FONT_FAMILY: BackstopFontFamily = {
  accent: 'Anton_400Regular',
  body: 'Inter_400Regular',
  bodyMedium: 'Inter_500Medium',
  bodySemiBold: 'Inter_600SemiBold',
};

interface ReactNativeRuntime {
  View: React.ComponentType<Record<string, unknown>>;
  Text: React.ComponentType<Record<string, unknown>>;
  Pressable?: React.ComponentType<Record<string, unknown>>;
  TouchableOpacity?: React.ComponentType<Record<string, unknown>>;
  StyleSheet: {
    create: <T extends Record<string, Record<string, unknown>>>(styles: T) => T;
  };
}

interface SecureStoreRuntime {
  getItemAsync?: (key: string) => Promise<string | null>;
  setItemAsync?: (key: string, value: string) => Promise<void>;
  deleteItemAsync?: (key: string) => Promise<void>;
}

// React Native detection: true when react-native is resolvable with View/Text components.
let RN: ReactNativeRuntime | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  RN = require('react-native') as ReactNativeRuntime;
} catch {
  RN = null;
}
const hasRN = Boolean(RN && RN.View && RN.Text);

let secureStore: SecureStoreRuntime | null = null;
if (hasRN) {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    secureStore = require('expo-secure-store') as SecureStoreRuntime;
  } catch {
    secureStore = null;
  }
}

const useFallbackTheme = (): { colors: BackstopThemeColors } => ({
  colors: FALLBACK_DARK_THEME,
});

let useMobileThemeHook: () => { colors: BackstopThemeColors } = useFallbackTheme;
let mobileFontFamily: BackstopFontFamily = FALLBACK_FONT_FAMILY;

if (hasRN) {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const themeMod = require('../hooks/useTheme') as {
      useTheme?: () => { colors: BackstopThemeColors };
    };
    if (typeof themeMod?.useTheme === 'function') {
      useMobileThemeHook = themeMod.useTheme;
    }
  } catch {
    useMobileThemeHook = useFallbackTheme;
  }

  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const typographyMod = require('../theme/typography') as {
      fontFamily?: Partial<BackstopFontFamily>;
    };
    if (typographyMod?.fontFamily) {
      mobileFontFamily = { ...FALLBACK_FONT_FAMILY, ...typographyMod.fontFamily };
    }
  } catch {
    mobileFontFamily = FALLBACK_FONT_FAMILY;
  }
}

// In-memory fallback for test and non-storage environments
const memoryStore = new Map<string, string>();

function getWebLocalStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

async function getStorageItem(key: string): Promise<string | null> {
  if (hasRN && secureStore && typeof secureStore.getItemAsync === 'function') {
    try {
      const val = await secureStore.getItemAsync(key);
      if (val !== null && val !== undefined) return val;
    } catch {
      // Secure store unavailable or failed
    }
  }

  const local = getWebLocalStorage();
  if (local) {
    try {
      const val = local.getItem(key);
      if (val !== null) return val;
    } catch {
      // Local storage unavailable or blocked
    }
  }

  return memoryStore.get(key) ?? null;
}

async function setStorageItem(key: string, value: string): Promise<void> {
  if (hasRN && secureStore && typeof secureStore.setItemAsync === 'function') {
    try {
      await secureStore.setItemAsync(key, value);
      return;
    } catch {
      // Secure store unavailable or failed
    }
  }

  const local = getWebLocalStorage();
  if (local) {
    try {
      local.setItem(key, value);
      return;
    } catch {
      // Local storage unavailable or blocked
    }
  }

  memoryStore.set(key, value);
}

async function deleteStorageItem(key: string): Promise<void> {
  memoryStore.delete(key);

  const local = getWebLocalStorage();
  if (local) {
    try {
      local.removeItem(key);
    } catch {
      // Local storage unavailable or blocked
    }
  }

  if (hasRN && secureStore && typeof secureStore.deleteItemAsync === 'function') {
    try {
      await secureStore.deleteItemAsync(key);
    } catch {
      // Secure store unavailable or failed
    }
  }
}

/** Canonical storage key for a pool's backstop acknowledgement. */
export function backstopAcknowledgementKey(poolId: string): string {
  return `veil_backstop_ack_${poolId.trim().toLowerCase()}`;
}

/**
 * Records a backstop acknowledgement locally with an ISO timestamp and the poolId covered.
 */
export async function recordBackstopAcknowledgement(
  poolId: string,
  timestampOverride?: string
): Promise<BackstopAcknowledgement> {
  const normalizedPoolId = poolId.trim();
  const record: BackstopAcknowledgement = {
    poolId: normalizedPoolId,
    timestamp: timestampOverride || new Date().toISOString(),
  };
  await setStorageItem(backstopAcknowledgementKey(normalizedPoolId), JSON.stringify(record));
  return record;
}

/**
 * Retrieves the stored acknowledgement for a given backstop pool.
 */
export async function getBackstopAcknowledgement(
  poolId: string
): Promise<BackstopAcknowledgement | null> {
  const normalizedPoolId = poolId.trim();
  if (!normalizedPoolId) return null;

  const raw = await getStorageItem(backstopAcknowledgementKey(normalizedPoolId));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<BackstopAcknowledgement> | null;
    if (
      parsed &&
      typeof parsed.poolId === 'string' &&
      typeof parsed.timestamp === 'string' &&
      parsed.poolId.trim().toLowerCase() === normalizedPoolId.toLowerCase() &&
      !Number.isNaN(Date.parse(parsed.timestamp))
    ) {
      return {
        poolId: parsed.poolId,
        timestamp: parsed.timestamp,
      };
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Checks whether an acknowledgement has already been recorded for the given backstop pool.
 */
export async function hasAcknowledgedBackstop(poolId: string): Promise<boolean> {
  const ack = await getBackstopAcknowledgement(poolId);
  return ack !== null;
}

/**
 * Clears any locally stored acknowledgement for the given backstop pool.
 */
export async function clearBackstopAcknowledgement(poolId: string): Promise<void> {
  const normalizedPoolId = poolId.trim();
  if (!normalizedPoolId) return;
  await deleteStorageItem(backstopAcknowledgementKey(normalizedPoolId));
}

/**
 * Unified cross-platform disclosure component for backstop deposits (#1301).
 *
 * Implements the required 3 sentences, states first-loss mechanism and the 17-day queue,
 * requires local acknowledgement with timestamp before first deposit, clears the saved
 * acknowledgement when unticked, styles from theme tokens on both web and mobile, and
 * gates any wrapped deposit action until acknowledged.
 */
export function BackstopDisclosure({
  poolId,
  poolName,
  acknowledged: controlledAcknowledged,
  onAcknowledge,
  onAcknowledgeChange,
  colors: colorsOverride,
  children,
  style,
}: BackstopDisclosureProps) {
  const instanceId = useId();
  const [uncontrolledAcknowledged, setUncontrolledAcknowledged] = useState(false);
  const isAcknowledged =
    controlledAcknowledged !== undefined ? controlledAcknowledged : uncontrolledAcknowledged;

  const { colors: hookThemeColors } = useMobileThemeHook();
  const themeColors: BackstopThemeColors = {
    ...hookThemeColors,
    ...colorsOverride,
  };

  const onAcknowledgeRef = useRef(onAcknowledge);
  onAcknowledgeRef.current = onAcknowledge;
  const onAcknowledgeChangeRef = useRef(onAcknowledgeChange);
  onAcknowledgeChangeRef.current = onAcknowledgeChange;

  // Prevents stale mount reads from overwriting a user toggle that happened in flight.
  const interactionEpochRef = useRef(0);
  const gatedContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    const epochAtStart = interactionEpochRef.current;

    if (controlledAcknowledged === undefined) {
      setUncontrolledAcknowledged(false);
    }

    getBackstopAcknowledgement(poolId).then((ack) => {
      if (cancelled || interactionEpochRef.current !== epochAtStart) return;
      const hasAck = ack !== null;
      if (controlledAcknowledged === undefined) {
        setUncontrolledAcknowledged(hasAck);
      }
      if (hasAck && ack) {
        onAcknowledgeRef.current?.(ack);
        onAcknowledgeChangeRef.current?.(true, ack);
      } else {
        onAcknowledgeChangeRef.current?.(false, null);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [poolId, controlledAcknowledged]);

  useEffect(() => {
    if (hasRN) return;
    const el = gatedContainerRef.current;
    if (!el) return;
    if (isAcknowledged) {
      el.removeAttribute('inert');
    } else {
      el.setAttribute('inert', '');
    }
  }, [isAcknowledged]);

  const handleToggle = useCallback(async () => {
    interactionEpochRef.current += 1;
    const nextState = !isAcknowledged;
    if (controlledAcknowledged === undefined) {
      setUncontrolledAcknowledged(nextState);
    }

    if (nextState) {
      const ack = await recordBackstopAcknowledgement(poolId);
      onAcknowledgeRef.current?.(ack);
      onAcknowledgeChangeRef.current?.(true, ack);
    } else {
      await clearBackstopAcknowledgement(poolId);
      onAcknowledgeChangeRef.current?.(false, null);
    }
  }, [isAcknowledged, controlledAcknowledged, poolId]);

  const titleText = poolName
    ? `${poolName} · ${BACKSTOP_DISCLOSURE_COPY.TITLE}`
    : BACKSTOP_DISCLOSURE_COPY.TITLE;

  const renderedChildren =
    typeof children === 'function' ? children({ acknowledged: isAcknowledged }) : children;

  // React Native rendering (styled entirely from theme tokens)
  if (hasRN && RN) {
    const rnStyles = RN.StyleSheet.create({
      card: {
        borderWidth: 1,
        borderColor: themeColors.danger,
        backgroundColor: themeColors.surface,
        borderRadius: 14,
        padding: 16,
        marginBottom: 16,
        gap: 8,
      },
      headerRow: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: 8,
        marginBottom: 2,
      },
      title: {
        flex: 1,
        fontSize: 12,
        fontFamily: mobileFontFamily.accent,
        color: themeColors.danger,
        textTransform: 'uppercase',
        letterSpacing: 0.8,
      },
      badge: {
        fontSize: 11,
        fontFamily: mobileFontFamily.accent,
        color: themeColors.danger,
        backgroundColor: themeColors.dangerSurface,
        borderWidth: 1,
        borderColor: themeColors.danger,
        paddingHorizontal: 6,
        paddingVertical: 2,
        borderRadius: 4,
        overflow: 'hidden',
      },
      sentence1: {
        fontSize: 14,
        fontFamily: mobileFontFamily.bodySemiBold,
        color: themeColors.textStrong,
        lineHeight: 20,
      },
      sentence2: {
        fontSize: 13,
        fontFamily: mobileFontFamily.body,
        color: themeColors.textPrimary,
        lineHeight: 19,
      },
      sentence3: {
        fontSize: 13,
        fontFamily: mobileFontFamily.bodySemiBold,
        color: themeColors.danger,
        lineHeight: 19,
      },
      mechanism: {
        fontSize: 12,
        fontFamily: mobileFontFamily.body,
        color: themeColors.textSecondary,
        lineHeight: 18,
        marginBottom: 4,
      },
      ackRow: {
        flexDirection: 'row',
        alignItems: 'center',
        minHeight: 44,
        paddingTop: 10,
        borderTopWidth: 1,
        borderTopColor: themeColors.border,
      },
      checkbox: {
        width: 22,
        height: 22,
        borderRadius: 4,
        borderWidth: 1.5,
        borderColor: themeColors.borderStrong,
        alignItems: 'center',
        justifyContent: 'center',
        marginRight: 10,
        backgroundColor: 'transparent',
      },
      checkboxOn: {
        borderColor: themeColors.accent,
        backgroundColor: themeColors.accent,
      },
      checkMark: {
        color: themeColors.onAccent,
        fontFamily: mobileFontFamily.bodySemiBold,
        fontSize: 13,
      },
      ackText: {
        flex: 1,
        fontSize: 12,
        fontFamily: mobileFontFamily.body,
        color: themeColors.textPrimary,
        lineHeight: 17,
      },
      gatedContainer: {
        marginTop: 8,
      },
    });

    const PressableComponent = RN.Pressable || RN.TouchableOpacity;

    return React.createElement(
      RN.View,
      { testID: 'backstop-disclosure', style: [rnStyles.card, style] },
      React.createElement(
        RN.View,
        { style: rnStyles.headerRow },
        React.createElement(
          RN.Text,
          { testID: 'backstop-title', style: rnStyles.title },
          titleText
        ),
        React.createElement(
          RN.Text,
          { testID: 'backstop-badge', style: rnStyles.badge },
          BACKSTOP_DISCLOSURE_COPY.BADGE
        )
      ),
      React.createElement(
        RN.Text,
        { testID: 'backstop-sentence-insuring', style: rnStyles.sentence1 },
        BACKSTOP_DISCLOSURE_COPY.INSURING_POOL
      ),
      React.createElement(
        RN.Text,
        { testID: 'backstop-sentence-loss', style: rnStyles.sentence2 },
        BACKSTOP_DISCLOSURE_COPY.LOSS_AND_QUEUE
      ),
      React.createElement(
        RN.Text,
        { testID: 'backstop-sentence-not-savings', style: rnStyles.sentence3 },
        BACKSTOP_DISCLOSURE_COPY.NOT_SAVINGS_OR_DEPOSIT
      ),
      React.createElement(
        RN.Text,
        { testID: 'backstop-mechanism', style: rnStyles.mechanism },
        BACKSTOP_DISCLOSURE_COPY.FIRST_LOSS_MECHANISM
      ),
      PressableComponent
        ? React.createElement(
            PressableComponent,
            {
              accessibilityRole: 'checkbox',
              accessibilityState: { checked: isAcknowledged },
              accessibilityLabel: BACKSTOP_DISCLOSURE_COPY.ACKNOWLEDGE_CHECKBOX,
              testID: 'backstop-acknowledge-checkbox',
              hitSlop: 8,
              style: rnStyles.ackRow,
              onPress: () => void handleToggle(),
            },
            React.createElement(
              RN.View,
              {
                testID: 'backstop-checkbox-indicator',
                style: [rnStyles.checkbox, isAcknowledged && rnStyles.checkboxOn],
              },
              isAcknowledged
                ? React.createElement(
                    RN.Text,
                    { testID: 'backstop-checkbox-mark', style: rnStyles.checkMark },
                    '✓'
                  )
                : null
            ),
            React.createElement(
              RN.Text,
              { testID: 'backstop-acknowledge-label', style: rnStyles.ackText },
              BACKSTOP_DISCLOSURE_COPY.ACKNOWLEDGE_CHECKBOX
            )
          )
        : null,
      children
        ? React.createElement(
            RN.View,
            {
              testID: 'backstop-gated-content',
              pointerEvents: isAcknowledged ? 'auto' : 'none',
              accessibilityElementsHidden: !isAcknowledged,
              importantForAccessibility: isAcknowledged ? 'auto' : 'no-hide-descendants',
              style: [rnStyles.gatedContainer, { opacity: isAcknowledged ? 1 : 0.5 }],
            },
            renderedChildren
          )
        : null
    );
  }

  // Web DOM rendering (uses globals.css theme variables for light and dark mode)
  const titleId = `backstop-title-${instanceId}`;
  const mechanismId = `backstop-mechanism-${instanceId}`;
  const checkboxId = `backstop-ack-${poolId}-${instanceId}`;
  const webStyle =
    style && !Array.isArray(style) ? (style as React.CSSProperties) : undefined;

  return React.createElement(
    'section',
    {
      'data-testid': 'backstop-disclosure',
      'aria-labelledby': titleId,
      className: 'vw-panel vw-earn-card backstop-disclosure',
      style: {
        border: '1.5px solid var(--down)',
        background: 'var(--card)',
        gap: '0.625rem',
        ...webStyle,
      },
    },
    React.createElement(
      'div',
      {
        style: {
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '0.75rem',
        },
      },
      React.createElement(
        'span',
        {
          id: titleId,
          'data-testid': 'backstop-title',
          style: {
            fontSize: '0.8125rem',
            fontFamily: 'var(--font-anton), Anton, Impact, sans-serif',
            letterSpacing: '0.06em',
            color: 'var(--down)',
            textTransform: 'uppercase',
          },
        },
        titleText
      ),
      React.createElement(
        'span',
        {
          'data-testid': 'backstop-badge',
          style: {
            fontSize: '0.75rem',
            fontWeight: 600,
            border: '1px solid var(--down)',
            color: 'var(--down)',
            padding: '0.15rem 0.5rem',
            borderRadius: '999px',
            whiteSpace: 'nowrap',
          },
        },
        BACKSTOP_DISCLOSURE_COPY.BADGE
      )
    ),
    React.createElement(
      'p',
      {
        'data-testid': 'backstop-sentence-insuring',
        style: {
          fontSize: '0.9375rem',
          fontWeight: 600,
          color: 'var(--fg)',
          lineHeight: 1.45,
        },
      },
      BACKSTOP_DISCLOSURE_COPY.INSURING_POOL
    ),
    React.createElement(
      'p',
      {
        'data-testid': 'backstop-sentence-loss',
        style: {
          fontSize: '0.875rem',
          color: 'var(--fg)',
          lineHeight: 1.5,
        },
      },
      BACKSTOP_DISCLOSURE_COPY.LOSS_AND_QUEUE
    ),
    React.createElement(
      'p',
      {
        'data-testid': 'backstop-sentence-not-savings',
        style: {
          fontSize: '0.875rem',
          fontWeight: 600,
          color: 'var(--down)',
          lineHeight: 1.45,
        },
      },
      BACKSTOP_DISCLOSURE_COPY.NOT_SAVINGS_OR_DEPOSIT
    ),
    React.createElement(
      'p',
      {
        id: mechanismId,
        'data-testid': 'backstop-mechanism',
        style: {
          fontSize: '0.8125rem',
          color: 'var(--muted)',
          lineHeight: 1.5,
          marginBottom: '0.25rem',
        },
      },
      BACKSTOP_DISCLOSURE_COPY.FIRST_LOSS_MECHANISM
    ),
    React.createElement(
      'label',
      {
        htmlFor: checkboxId,
        'data-testid': 'backstop-acknowledge-container',
        style: {
          display: 'flex',
          alignItems: 'flex-start',
          gap: '0.75rem',
          minHeight: '44px',
          paddingTop: '0.75rem',
          borderTop: '1px solid var(--line)',
          cursor: 'pointer',
        },
      },
      React.createElement('input', {
        type: 'checkbox',
        id: checkboxId,
        'data-testid': 'backstop-acknowledge-checkbox',
        'aria-describedby': mechanismId,
        checked: isAcknowledged,
        onChange: () => void handleToggle(),
        style: {
          marginTop: '0.15rem',
          accentColor: 'var(--accent)',
          cursor: 'pointer',
        },
      }),
      React.createElement(
        'span',
        {
          'data-testid': 'backstop-acknowledge-label',
          style: {
            fontSize: '0.8125rem',
            color: 'var(--fg)',
            lineHeight: 1.45,
          },
        },
        BACKSTOP_DISCLOSURE_COPY.ACKNOWLEDGE_CHECKBOX
      )
    ),
    children
      ? React.createElement(
          'div',
          {
            ref: gatedContainerRef,
            'data-testid': 'backstop-gated-content',
            'data-acknowledged': isAcknowledged ? 'true' : 'false',
            style: {
              marginTop: '0.5rem',
              opacity: isAcknowledged ? 1 : 0.5,
              pointerEvents: isAcknowledged ? 'auto' : 'none',
            },
          },
          renderedChildren
        )
      : null
  );
}
