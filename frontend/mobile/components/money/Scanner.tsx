import { useCallback, useEffect, useRef, useState } from 'react';
import { Linking, Modal, StyleSheet, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';

import { whilePhoneAsks } from '../../lib/cover';
import { gold } from '../../theme/grounds';
import { Bars, Button, HEAD, IconButton, Note, On, Words, useMeasures } from '../kit';
import { NO_IMAGE, usePhotoCode } from './photo';

/**
 * The camera, to read a code: ink, a top that is solid from the clock down, and the
 * picture under it. It only reads, and gives what the code says to `onCode`.
 */
export function Scanner({ visible, onClose, onCode, title = 'Scan a code', hint }: { visible: boolean; onClose: () => void; onCode: (text: string) => void; title?: string; hint?: string }) {
  return (
    <Modal visible={visible} animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      {visible ? <Inside onClose={onClose} onCode={onCode} title={title} hint={hint} /> : null}
    </Modal>
  );
}

function Inside({ onClose, onCode, title, hint }: { onClose: () => void; onCode: (text: string) => void; title: string; hint?: string }) {
  const { top, bottom, width } = useMeasures();
  const [may, ask] = useCameraPermissions();
  const [trouble, setTrouble] = useState<string | null>(null);
  const { reader, can, read } = usePhotoCode();
  const done = useRef(false);
  const give = useCallback(
    (text: string) => {
      // The camera says the same code many times a second.
      if (done.current || !text.trim()) return;
      done.current = true;
      onCode(text.trim());
    },
    [onCode],
  );
  const asked = useRef(false);
  useEffect(() => {
    if (may && !may.granted && may.canAskAgain && !asked.current) {
      asked.current = true;
      void whilePhoneAsks(ask);
    }
  }, [may, ask]);
  const photo = async () => {
    setTrouble(null);
    try {
      const text = await read();
      if (text) give(text);
    } catch (error) {
      setTrouble(error instanceof Error ? error.message : NO_IMAGE);
    }
  };
  const side = Math.min(260, width * 0.66);
  return (
    <On on="ink">
      <View style={styles.all} testID="scanner">
        <Bars on="ink" />
        <View style={[styles.head, { marginTop: top }]}>
          <IconButton icon="back" label="Back" onPress={onClose} testID="scanner-back" />
          <Words as="title" lines={1}>
            {title}
          </Words>
        </View>
        <View style={styles.picture}>
          {may?.granted ? (
            <>
              <CameraView style={StyleSheet.absoluteFill} facing="back" barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onBarcodeScanned={({ data }) => give(data)} />
              <View pointerEvents="none" style={{ width: side, height: side }}>
                {CORNERS.map((corner, i) => (
                  <View key={i} style={[styles.corner, corner]} />
                ))}
              </View>
            </>
          ) : may ? (
            <View style={styles.ask}>
              <Words align="center">{may.canAskAgain ? 'Veil needs the camera to read a code. It keeps no picture.' : 'The camera is off for Veil. You can turn it on in Android’s settings.'}</Words>
              <Button label={may.canAskAgain ? 'Use the camera' : 'Open Android’s settings'} onPress={() => (may.canAskAgain ? void whilePhoneAsks(ask) : void Linking.openSettings())} testID="scanner-allow" />
            </View>
          ) : null}
        </View>
        <View style={[styles.foot, { paddingBottom: bottom + 16 }]}>
          {trouble ? <Note tone="bad">{trouble}</Note> : <Words as="detail" muted align="center">{hint ?? 'An address, a pay link or a payment request.'}</Words>}
          {can ? <Button label="Code from a photo" outline onPress={() => void photo()} testID="scanner-photo" /> : null}
          {reader}
        </View>
      </View>
    </On>
  );
}

const EDGE = 4;
const CORNERS = [
  { left: 0, top: 0, borderLeftWidth: EDGE, borderTopWidth: EDGE, borderTopLeftRadius: 28 },
  { right: 0, top: 0, borderRightWidth: EDGE, borderTopWidth: EDGE, borderTopRightRadius: 28 },
  { left: 0, bottom: 0, borderLeftWidth: EDGE, borderBottomWidth: EDGE, borderBottomLeftRadius: 28 },
  { right: 0, bottom: 0, borderRightWidth: EDGE, borderBottomWidth: EDGE, borderBottomRightRadius: 28 },
] as const;

const styles = StyleSheet.create({
  all: { flex: 1, backgroundColor: '#0F0F0F' },
  head: { height: HEAD, flexDirection: 'row', alignItems: 'center', paddingLeft: 4, paddingRight: 16 },
  picture: { flex: 1, alignItems: 'center', justifyContent: 'center', overflow: 'hidden', borderTopLeftRadius: 32, borderTopRightRadius: 32 },
  corner: { position: 'absolute', width: 56, height: 56, borderColor: gold },
  ask: { padding: 24, gap: 18, alignSelf: 'stretch' },
  foot: { paddingHorizontal: 20, paddingTop: 16, gap: 14 },
});
