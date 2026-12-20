import type { HomeMoveFileSource } from '@whombat/client/home-box-app';
import type { KnxSetup } from '@whombat/client/home-box-app/react';
import * as DocumentPicker from 'expo-document-picker';
import { File, FileMode, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

// The same app container can be reported with or without the /private prefix on iOS.
function localPath(uri: string) {
  return uri.replace('file:///private/var/', 'file:///var/');
}

/** Keep the picker inside the hook's session check. A provider may know neither the MIME type nor the size. */
export async function chooseKnxProject(k: Pick<KnxSetup, 'pickProject'>) {
  let temporary: string | undefined;
  async function pick(): Promise<HomeMoveFileSource | null> {
    const result = await DocumentPicker.getDocumentAsync({
      type: '*/*',
      multiple: false,
      copyToCacheDirectory: false,
      base64: false,
    });
    const asset = result.canceled ? null : result.assets[0];
    if (!asset) return null;
    // Expo's iOS picker imports into the app's temporary directory even with the extra cache copy off.
    // Android supplies the original document. Never remove that or a file outside the temporary directory.
    if (Platform.OS === 'ios') {
      const root = localPath(Paths.document.uri).replace(/\/Documents\/?$/, '/tmp/');
      if (root.endsWith('/tmp/') && localPath(asset.uri).startsWith(root)) temporary = asset.uri;
    }
    return {
      name: asset.name,
      size: asset.size ?? null,
      // The shared reader checks the .knxproj extension and any known size before it asks for bytes.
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
  try {
    await k.pickProject(pick);
  } finally {
    // Includes a rejected extension, oversize file or a session closed while the picker was open.
    if (temporary) {
      try {
        new File(temporary).delete();
      } catch {
        // iOS also removes these short-lived imports. Never log a private path.
      }
    }
  }
}
