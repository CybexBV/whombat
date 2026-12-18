/**
 * Home Assistant's configuration folder as a zip, chosen with the system's file chooser for Bring in. The file is not
 * copied first (one can be large): its size is checked before anything is read, and the read stops at the bound the
 * shared move code asks for (`homeMoveFileRead`).
 */
import type { HomeMoveFileSource } from '@whombat/client/home-box-app';
import * as DocumentPicker from 'expo-document-picker';
import { File, FileMode } from 'expo-file-system';

export async function pickHomeMoveZip(): Promise<HomeMoveFileSource | null> {
  const result = await DocumentPicker.getDocumentAsync({
    type: ['application/zip', 'application/x-zip-compressed'],
    copyToCacheDirectory: false,
    multiple: false,
  });
  const asset = result.canceled ? null : result.assets[0];
  if (!asset) return null;
  return {
    name: asset.name,
    size: typeof asset.size === 'number' ? asset.size : null,
    async read(limit) {
      const handle = new File(asset.uri).open(FileMode.ReadOnly);
      try {
        return handle.readBytes(limit);
      } finally {
        handle.close();
      }
    },
  };
}
