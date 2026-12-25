import { useRef, useState, type ReactNode, type Ref } from 'react';
import { Pressable, StyleSheet, TextInput, View, type StyleProp, type TextInputProps, type ViewStyle } from 'react-native';

import { FACE, MOST } from '../../theme/type';
import { useGround } from './ground';
import { Words } from './Words';

/**
 * Something to type into: 60 high, round, white with an edge. `trouble` says what is
 * wrong with what was typed, under it. In a `Sheet` it stays above the keyboard; in a
 * `Screen` say `keyboard`.
 */
export function Field({
  label,
  value,
  onChange,
  placeholder,
  before,
  after,
  trouble,
  mono,
  multiline,
  input,
  ref,
  style,
  testID,
}: {
  /** What it is for, for TalkBack. */
  label: string;
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  /** Words or an icon left: "To". */
  before?: ReactNode;
  /** Right: a unit, "Paste". */
  after?: ReactNode;
  trouble?: string | null;
  /** For an address or a transaction. */
  mono?: boolean;
  multiline?: boolean;
  /** Everything else a TextInput takes: keyboardType, autoFocus, onSubmitEditing. */
  input?: Omit<TextInputProps, 'value' | 'onChangeText' | 'style'>;
  ref?: Ref<TextInput>;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}) {
  const ground = useGround();
  const own = useRef<TextInput>(null);
  const [on, setOn] = useState(false);
  return (
    <View style={style}>
      <Pressable
        accessible={false}
        onPress={() => own.current?.focus()}
        style={[styles.box, { backgroundColor: ground.dark ? ground.field : '#FFFFFF', borderColor: trouble ? ground.down : on ? ground.text : ground.outline }]}
      >
        {before}
        <TextInput
          placeholderTextColor={ground.muted}
          autoCapitalize="none"
          autoCorrect={false}
          {...input}
          ref={(node) => {
            own.current = node;
            if (typeof ref === 'function') ref(node);
            else if (ref) ref.current = node;
          }}
          value={value}
          onChangeText={onChange}
          onFocus={(e) => {
            setOn(true);
            input?.onFocus?.(e);
          }}
          onBlur={(e) => {
            setOn(false);
            input?.onBlur?.(e);
          }}
          placeholder={placeholder}
          multiline={multiline}
          maxFontSizeMultiplier={MOST}
          accessibilityLabel={trouble ? `${label.replace(/[.?]?$/, (end) => end || '.')} ${trouble}` : label}
          selectionColor={ground.text}
          testID={testID}
          style={[styles.input, { color: ground.text, fontFamily: mono ? FACE.mono : FACE.inter }]}
        />
        {after}
      </Pressable>
      {trouble ? (
        <Words as="detail" color={ground.down} live style={styles.trouble}>
          {trouble}
        </Words>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { minHeight: 60, borderRadius: 30, borderWidth: 1.5, flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 20, paddingRight: 12 },
  input: { flex: 1, minHeight: 56, fontSize: 17, paddingVertical: 8, includeFontPadding: false },
  trouble: { paddingHorizontal: 20, paddingTop: 6 },
});
