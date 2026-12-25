import { useCallback, useRef, useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';

export const NO_CODE = 'No QR code found in the image. Try a clearer photo.';
export const NO_IMAGE = 'Could not read the image. Please try a different file.';
const WAIT_MS = 12_000;

/*
 * The camera's own reader can only read pictures through a part that this app does
 * not carry. Android's web view has one too, so a small page of our own, which loads
 * nothing from anywhere, is given the picture and gives back what the code says.
 */
const PAGE = `<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'"><script>
const say = (it) => window.ReactNativeWebView.postMessage(JSON.stringify(it));
async function read(id, kind, data) {
  try {
    // Not an <img>: a page that nobody sees never draws one.
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    const picture = await createImageBitmap(new Blob([bytes], { type: kind }));
    const codes = await new BarcodeDetector({ formats: ['qr_code'] }).detect(picture);
    say({ id, text: codes.length ? codes[0].rawValue : '' });
  } catch { say({ id, failed: true }); }
}
// Some phones have the name of it and never answer. So it first reads a small code drawn here, which says "veil", and only the right answer counts.
(async () => {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 29 * 8;
  const pen = canvas.getContext('2d');
  pen.fillStyle = '#fff';
  pen.fillRect(0, 0, 232, 232);
  pen.fillStyle = '#000';
  [2081663,1069633,1526109,1525597,1531741,1068609,2086271,1024,1392914,1681059,905967,1647539,720611,6221,2083103,1066050,1531219,1527462,1529573,1066938,2085607].forEach((row, y) => {
    for (let x = 0; x < 21; x++) if ((row >> (20 - x)) & 1) pen.fillRect((x + 4) * 8, (y + 4) * 8, 8, 8);
  });
  const [code] = await new BarcodeDetector({ formats: ['qr_code'] }).detect(canvas);
  say({ can: code?.rawValue === 'veil' });
})().catch(() => say({ can: false }));
</script>`;

/**
 * Reads the code in a picture that the person picks. Draw `reader` somewhere; `can` is
 * true once this phone is known to have it, and only then is there something to offer.
 * `read` gives null when none was picked, and throws a sentence.
 */
export function usePhotoCode(): { reader: ReactNode; can: boolean; read: () => Promise<string | null> } {
  const view = useRef<WebView>(null);
  const [can, setCan] = useState(false);
  const asked = useRef<{ id: number; heard: (it: { text?: string; failed?: boolean }) => void } | null>(null);
  const ids = useRef(0);
  const onMessage = useCallback((event: WebViewMessageEvent) => {
    let it: { can?: boolean; id?: number; text?: string; failed?: boolean };
    try {
      it = JSON.parse(event.nativeEvent.data);
    } catch {
      return;
    }
    if (typeof it.can === 'boolean') setCan(it.can);
    else if (it.id === asked.current?.id) asked.current?.heard(it);
  }, []);

  const read = useCallback(async (): Promise<string | null> => {
    const picked = await DocumentPicker.getDocumentAsync({ type: 'image/*', copyToCacheDirectory: true, multiple: false });
    const asset = picked.canceled ? null : picked.assets?.[0];
    if (!asset?.uri) return null;
    let data: string;
    try {
      data = await FileSystem.readAsStringAsync(asset.uri, { encoding: FileSystem.EncodingType.Base64 });
    } catch {
      throw new Error(NO_IMAGE);
    } finally {
      // The copy of the picture is not kept.
      void FileSystem.deleteAsync(asset.uri, { idempotent: true }).catch(() => undefined);
    }
    const kind = /^image\/[a-z0-9.+-]+$/i.test(asset.mimeType ?? '') ? asset.mimeType : 'image/jpeg';
    const id = (ids.current += 1);
    const said = await new Promise<{ text?: string; failed?: boolean }>((heard) => {
      const timer = setTimeout(() => heard({ failed: true }), WAIT_MS);
      asked.current = {
        id,
        heard: (it) => {
          clearTimeout(timer);
          heard(it);
        },
      };
      view.current?.injectJavaScript(`read(${id}, ${JSON.stringify(kind)}, ${JSON.stringify(data)}); true;`);
    });
    if (said.failed) throw new Error(NO_IMAGE);
    if (!said.text?.trim()) throw new Error(NO_CODE);
    return said.text.trim();
  }, []);

  const reader = (
    <View style={styles.away} pointerEvents="none" importantForAccessibility="no-hide-descendants">
      <WebView ref={view} source={{ html: PAGE, baseUrl: 'https://localhost/' }} originWhitelist={['*']} onMessage={onMessage} onRenderProcessGone={() => setCan(false)} incognito cacheEnabled={false} domStorageEnabled={false} testID="photo-reader" />
    </View>
  );
  return { reader, can, read };
}

const styles = StyleSheet.create({ away: { position: 'absolute', width: 1, height: 1, opacity: 0, overflow: 'hidden' } });
