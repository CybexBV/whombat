import { getDocumentAsync } from 'expo-document-picker';
import { Paths } from 'expo-file-system';
import { ImageManipulator, type ImageRef, SaveFormat } from 'expo-image-manipulator';
import { Platform } from 'react-native';
import { uploadCopies } from '../../../data/uploadCopies';

function localPath(uri: string) {
  return uri.replace('file:///private/var/', 'file:///var/');
}

/** Home ships the system file picker. Only the selected image is opened, without library access. */
export async function pickPortrait(): Promise<string | null> {
  const result = await getDocumentAsync({
    type: 'image/*',
    multiple: false,
    base64: false,
    copyToCacheDirectory: Platform.OS === 'android',
  });
  const asset = result.canceled ? null : result.assets[0];
  if (!asset) return null;
  // iOS imports into tmp even without a cache copy. Only remove the app's own imports.
  const root =
    Platform.OS === 'ios'
      ? localPath(Paths.document.uri).replace(/\/Documents\/?$/, '/tmp/')
      : localPath(Paths.cache.uri).replace(/\/?$/, '/DocumentPicker/');
  const temporary =
    (root.endsWith('/tmp/') || root.endsWith('/DocumentPicker/')) && localPath(asset.uri).startsWith(root);
  if (temporary) uploadCopies.note(asset.uri);
  try {
    const source = ImageManipulator.manipulate(asset.uri);
    try {
      const original = await source.renderAsync();
      try {
        return await encodePortrait(original);
      } finally {
        original.release();
      }
    } finally {
      source.release();
    }
  } finally {
    if (temporary) uploadCopies.release([asset]);
  }
}

/** Crop once around the centre and re-encode without EXIF. Never send the source. */
async function encodePortrait(original: ImageRef): Promise<string> {
  const unit = Math.floor(Math.min(original.width / 4, original.height / 5));
  if (!unit) throw new Error('portrait');
  const crop = {
    originX: Math.floor((original.width - 4 * unit) / 2),
    originY: Math.floor((original.height - 5 * unit) / 2),
    width: 4 * unit,
    height: 5 * unit,
  };
  for (const [width, compress] of [
    [384, 0.82],
    [320, 0.69],
    [256, 0.56],
    [192, 0.45],
  ] as const) {
    const context = ImageManipulator.manipulate(original);
    try {
      const image = await context
        .crop(crop)
        .resize({ width: Math.min(width, crop.width) })
        .renderAsync();
      try {
        const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress, base64: true });
        uploadCopies.note(saved.uri);
        uploadCopies.release([saved]);
        if (saved.base64 && saved.base64.length <= 48000) return saved.base64;
      } finally {
        image.release();
      }
    } finally {
      context.release();
    }
  }
  throw new Error('portrait');
}
