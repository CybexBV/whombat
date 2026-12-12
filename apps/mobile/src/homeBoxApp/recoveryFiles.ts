/** Only the encrypted kit goes through the system file picker. */
import { HOME_KIT_MAX_BYTES } from '@whombat/client/home-box-app';
import * as DocumentPicker from 'expo-document-picker';
import { File, FileMode } from 'expo-file-system';
import { chooseBackupSink } from '../managed/backupFileSave';

export async function saveHomeKit(name: string, text: string): Promise<boolean> {
  const sink = await chooseBackupSink(name);
  if (!sink) return false;
  try {
    await sink.write(new TextEncoder().encode(text));
    await sink.close();
    return true;
  } catch (error) {
    await sink.abort?.();
    throw error;
  }
}

export async function pickHomeKit(): Promise<string | null> {
  const result = await DocumentPicker.getDocumentAsync({
    type: '*/*',
    copyToCacheDirectory: false,
    multiple: false,
  });
  const asset = result.canceled ? null : result.assets[0];
  if (!asset) return null;
  if (asset.size && asset.size > HOME_KIT_MAX_BYTES) return '';
  // A document provider can omit the size. Bound the read itself too.
  const handle = new File(asset.uri).open(FileMode.ReadOnly);
  try {
    const bytes = handle.readBytes(HOME_KIT_MAX_BYTES + 1);
    return bytes.length > HOME_KIT_MAX_BYTES ? '' : new TextDecoder().decode(bytes);
  } finally {
    handle.close();
  }
}
