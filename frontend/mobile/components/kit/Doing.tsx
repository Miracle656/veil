import { useEffect, type ReactNode } from 'react';
import { AccessibilityInfo, Linking, StyleSheet, View, type DimensionValue } from 'react-native';

import { useStay } from './deck/card';
import { Button, SmallButton, TextLink } from './Button';
import { useGround } from './ground';
import { Note } from './Note';
import { Words } from './Words';

/**
 * How an action is said, the same on every screen. `doing` is what `useDoing` of
 * services/ gives; the ends of agent.ts and crossChain.ts are known too.
 */
export type Told = { is: string; message?: string; link?: string | null } | null;

/** What the button says while something is under way. */
const UNDER_WAY: Record<string, string> = {
  checking: 'Checking',
  passkey: 'Waiting for your passkey',
  sending: 'Sending',
  asking: 'Looking for it',
  waiting: 'Waiting for it',
};
export const isUnderWay = (doing: Told): boolean => !!doing && doing.is in UNDER_WAY;

const openLink = (link: string) => void Linking.openURL(link).catch(() => undefined);

/** "See it on Stellar's ledger", when there is something to see. */
export function LedgerLink({ link }: { link?: string | null }) {
  return link ? <TextLink label="See it on Stellar’s ledger" icon="out" hint="Opens your browser" onPress={() => openLink(link)} testID="ledger-link" /> : null;
}

/**
 * The end of an action in words, or nothing. Refused: the sentence, nothing moved.
 * Not known: it may still go through, and the link. Cancelled: nothing, because the
 * person closed the prompt themselves. Sent: nothing here, the screen shows it.
 */
export function Answer({ doing, testID = 'answer' }: { doing: Told; testID?: string }) {
  if (doing?.is === 'unknown') {
    return (
      <Note testID={testID} below={<LedgerLink link={doing.link} />}>
        {doing.message ?? 'It may still go through.'}
      </Note>
    );
  }
  if ((doing?.is === 'refused' || doing?.is === 'wallet-refused' || doing?.is === 'left') && doing.message) {
    return (
      <Note testID={testID} tone={doing.is === 'left' ? 'quiet' : 'bad'}>
        {doing.message}
      </Note>
    );
  }
  return null;
}

/**
 * The button of anything that moves money, with its whole life: Checking, Waiting
 * for your passkey, Sending, and then the answer above it. While it is not known
 * whether it went through, it cannot be pressed again; `clear` (or a settled answer)
 * gives it back.
 */
export function ActionButton({
  label,
  onPress,
  doing,
  why,
  closed,
  disabled,
  outline,
  sent,
  words,
  quiet,
  testID,
}: {
  label: string;
  onPress: () => void;
  doing: Told;
  /** Why it cannot be done now, from the service: the button is grey and the sentence stands above it. */
  why?: string | null;
  /** Closed on this network: the sentence instead of the button. */
  closed?: string | null;
  /** Grey without a sentence, when the label says it: "Type an amount". */
  disabled?: boolean;
  outline?: boolean;
  /** The button once it is sent. Left out: it goes back to `label`. */
  sent?: { label: string; onPress: () => void };
  /** Other words while it is under way: { sending: 'Moving it' }. */
  words?: Partial<Record<string, string>>;
  /** The answer is shown somewhere else, with `Answer`. */
  quiet?: boolean;
  testID?: string;
}) {
  const is = doing?.is;
  const busy = isUnderWay(doing);
  useStay(busy);
  const now = busy && is ? (words?.[is] ?? UNDER_WAY[is]) : null;
  useEffect(() => {
    if (now) AccessibilityInfo.announceForAccessibility?.(now);
  }, [now]);

  if (closed) {
    return (
      <Words muted align="center" testID={testID && `${testID}-closed`}>
        {closed}
      </Words>
    );
  }
  return (
    <View style={styles.action}>
      {quiet ? null : <Answer doing={doing} />}
      {why && !busy && is !== 'unknown' ? (
        <Words as="detail" muted align="center" live>
          {why}
        </Words>
      ) : null}
      {is === 'unknown' ? (
        <Button label="Not known yet" disabled outline={outline} testID={testID} />
      ) : is === 'sent' && sent ? (
        <Button label={sent.label} onPress={sent.onPress} outline={outline} testID={testID} />
      ) : (
        <Button label={now ?? label} onPress={onPress} busy={busy} disabled={!busy && (disabled || !!why)} outline={outline} testID={testID} />
      )}
    </View>
  );
}

/** A reading that failed: the sentence of the service, and another try, unless the button of the page is that. */
export function Trouble({ children, again, testID }: { children: string; again?: () => void; testID?: string }) {
  return (
    <View style={styles.trouble} testID={testID}>
      <Words live>{children}</Words>
      {again ? <SmallButton label="Try again" outline onPress={again} style={styles.start} testID={testID && `${testID}-again`} /> : null}
    </View>
  );
}

/** While something is read: the shape of the words that come, at 9%. Give it the size of the figure or the line. */
export function Shape({ width = '100%', height = 17, round = 8 }: { width?: DimensionValue; height?: number; round?: number }) {
  const ground = useGround();
  return <View style={{ width, height, borderRadius: round, backgroundColor: ground.shape }} />;
}
/** Holds the shapes, and says "Loading" once for TalkBack. */
export const Reading = ({ children, testID }: { children?: ReactNode; testID?: string }) => (
  <View accessible accessibilityLabel="Loading" accessibilityState={{ busy: true }} style={styles.reading} testID={testID}>
    {children ?? (
      <>
        <Shape width="42%" />
        <Shape width="70%" height={64} />
        <Shape />
        <Shape width="86%" />
      </>
    )}
  </View>
);

const styles = StyleSheet.create({
  action: { gap: 12 },
  trouble: { gap: 12, paddingVertical: 12 },
  start: { alignSelf: 'flex-start' },
  reading: { gap: 14, paddingVertical: 8 },
});
