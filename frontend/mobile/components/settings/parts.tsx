import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { FACE } from '../../theme/type';
import { Head, Icon, Press, Screen, useGround, Words, type GroundName } from '../kit';

/*
 * What the pages of Settings share: a page with its title, a group of quiet rows, a
 * list of which one is chosen, a paragraph.
 */

/** A page behind Settings: the title, a way back, and rows on the ground of the page. */
export function Page({ title, children, foot, footOn, keyboard, testID }: { title: string; children: ReactNode; foot?: ReactNode; footOn?: GroundName; keyboard?: boolean; testID?: string }) {
  return (
    <Screen testID={testID} head={<Head title={title} right={null} />} foot={foot} footOn={footOn} keyboard={keyboard}>
      <View style={styles.page}>{children}</View>
    </Screen>
  );
}

export const Group = ({ children }: { children: string }) => (
  <Words as="heading" style={styles.group}>
    {children}
  </Words>
);

export const Text = ({ children, muted, style, testID }: { children: ReactNode; muted?: boolean; style?: object; testID?: string }) => (
  <Words muted={muted} style={[styles.text, style]} testID={testID}>
    {children}
  </Words>
);

/** One quiet row: a name, what holds now, an arrow. 52 high. What holds now goes under the name where both do not fit beside each other. The whole row is the button. */
export function Go({ name, value, detail, first, onPress, testID }: { name: string; value?: string | null; detail?: string; first?: boolean; onPress: () => void; testID?: string }) {
  const { line } = useGround();
  return (
    <Press onPress={onPress} label={[name, value, detail].filter(Boolean).join('. ')} style={[styles.row, !first && { borderTopWidth: 1, borderTopColor: line }]} testID={testID}>
      <View style={[styles.name, styles.wraps]}>
        <View style={styles.whole}>
          <Words style={styles.medium}>{name}</Words>
          {detail ? (
            <Words as="detail" muted>
              {detail}
            </Words>
          ) : null}
        </View>
        {value ? (
          <Words as="label" muted style={[styles.whole, styles.value]}>
            {value}
          </Words>
        ) : null}
      </View>
      <Icon name="go" size={18} weight={2} />
    </Press>
  );
}

/** One of a few. TalkBack hears which is chosen; the eye sees a tick. */
export function Choice<T extends string | number>({ options, value, onPick, label }: { options: readonly { value: T; name: string; detail?: string }[]; value: T; onPick: (next: T) => void; label?: string }) {
  const { line } = useGround();
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label}>
      {options.map((option, i) => (
        <Press
          key={String(option.value)}
          role="radio"
          label={[option.name, option.detail].filter(Boolean).join('. ')}
          state={{ selected: option.value === value, checked: option.value === value }}
          haptic={option.value !== value}
          onPress={() => onPick(option.value)}
          style={[styles.row, styles.choice, i > 0 && { borderTopWidth: 1, borderTopColor: line }]}
          testID={`choice-${option.value}`}
        >
          <View style={styles.name}>
            <Words style={styles.medium}>{option.name}</Words>
            {option.detail ? (
              <Words as="detail" muted>
                {option.detail}
              </Words>
            ) : null}
          </View>
          {option.value === value ? <Icon name="check" size={22} weight={2.4} /> : <View style={styles.none} />}
        </Press>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: 16, paddingTop: 2, flexGrow: 1 },
  group: { marginTop: 22, marginBottom: 2 },
  text: { marginTop: 4, marginBottom: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52, paddingVertical: 6 },
  choice: { minHeight: 60 },
  name: { flex: 1, minWidth: 0 },
  medium: { fontFamily: FACE.interMedium },
  wraps: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 12 },
  whole: { flexShrink: 1, maxWidth: '100%' },
  value: { fontFamily: FACE.inter },
  none: { width: 22 },
});
