/** The list of "Who paid?" as a file: the names are on this phone alone, and the network does not have them. */
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';

import { listFile, readListFile } from '../../services/deposits';

export const NO_SHARING = 'This phone could not open its share sheet, so nothing was saved.';

/** Hands the list to Android's share sheet, where it can be saved. Throws a sentence. */
export async function saveList(): Promise<void> {
  const { name, text } = await listFile();
  const folder = `${FileSystem.cacheDirectory}who-paid/`;
  // Only the last one is kept, and only while it is handed over.
  await FileSystem.deleteAsync(folder, { idempotent: true });
  await FileSystem.makeDirectoryAsync(folder, { intermediates: true });
  await FileSystem.writeAsStringAsync(folder + name, text);
  if (!(await Sharing.isAvailableAsync())) throw new Error(NO_SHARING);
  await Sharing.shareAsync(folder + name, { mimeType: 'application/json', dialogTitle: 'Save your list' });
}

const many = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`;

/** Lets the person pick a saved list and adds what is missing here. Null: they picked none. */
export async function readList(): Promise<{ ok: boolean; words: string } | null> {
  const picked = await DocumentPicker.getDocumentAsync({ type: ['application/json', 'text/plain', 'application/octet-stream'], copyToCacheDirectory: true, multiple: false });
  const uri = picked.canceled ? null : picked.assets?.[0]?.uri;
  if (!uri) return null;
  const text = await FileSystem.readAsStringAsync(uri).catch(() => '');
  void FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined);
  const read = await readListFile(text);
  if (!read.ok) return { ok: false, words: read.reason };
  return {
    ok: true,
    words: [
      read.added > 0 ? `Added ${many(read.added, 'address', 'addresses')}.` : 'Nothing to add.',
      read.already > 0 ? `${many(read.already, 'was', 'were')} here already.` : '',
      read.unreadable > 0 ? `${many(read.unreadable, 'entry', 'entries')} could not be read.` : '',
    ]
      .filter(Boolean)
      .join(' '),
  };
}
