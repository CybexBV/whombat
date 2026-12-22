/** A calendar file from the phone, read here: only its times go on, and the picker's own copy goes at once. */
import { ICS_MAX_BYTES, type IcsTimes, icsTimes } from '@whombat/client/home-box-app';
import * as DocumentPicker from 'expo-document-picker';
import { File, FileMode, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

const localPath = (uri: string) => uri.replace('file:///private/var/', 'file:///var/');

/** `null`: nothing was chosen. `bad`: it isn't a calendar this can read. */
export async function chooseCalendarFile(timeZone: string): Promise<IcsTimes | 'bad' | null> {
  const result = await DocumentPicker.getDocumentAsync({
    type: ['text/calendar', '*/*'],
    multiple: false,
    copyToCacheDirectory: false,
  });
  const asset = result.canceled ? null : result.assets[0];
  if (!asset) return null;
  try {
    if ((asset.size ?? 0) > ICS_MAX_BYTES) return 'bad';
    const handle = new File(asset.uri).open(FileMode.ReadOnly);
    try {
      const bytes = handle.readBytes(ICS_MAX_BYTES + 1);
      if (bytes.length > ICS_MAX_BYTES) return 'bad';
      return icsTimes(new TextDecoder().decode(bytes), { timeZone }) ?? 'bad';
    } finally {
      handle.close();
    }
  } catch {
    return 'bad';
  } finally {
    // iOS imports the file into the app's temporary folder. Android gives the original, which is never touched.
    if (Platform.OS === 'ios') {
      const root = localPath(Paths.document.uri).replace(/\/Documents\/?$/, '/tmp/');
      if (root.endsWith('/tmp/') && localPath(asset.uri).startsWith(root)) {
        try {
          new File(asset.uri).delete();
        } catch {
          // The system removes it too.
        }
      }
    }
  }
}
