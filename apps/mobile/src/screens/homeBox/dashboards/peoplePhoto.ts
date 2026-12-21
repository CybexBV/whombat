import { getDocumentAsync } from 'expo-document-picker';
import { Paths } from 'expo-file-system';
import { ImageManipulator, type ImageRef, SaveFormat } from 'expo-image-manipulator';
import * as picker from 'expo-image-picker';
import { Platform } from 'react-native';
import { uploadCopies } from '../../../data/uploadCopies';
import { centred, cropRect, type Frame, type PhotoSize } from './portraitCrop';

export type PortraitSource = 'camera' | 'gallery' | 'files';
export type PortraitDraft = PhotoSize & {
  uri: string;
  release(): void;
  encode(frame: Frame): Promise<string>;
};

function localPath(uri: string) {
  return uri.replace('file:///private/var/', 'file:///var/');
}

/** Leave editing off in the picker so iOS uses the full Photos and Albums browser.
 * Both platforms hand us just the chosen image. Cropping happens in our own preview. */
export async function pickPortrait(
  source: PortraitSource,
  active: () => boolean,
): Promise<PortraitDraft | 'denied' | null> {
  const options = {
    mediaTypes: ['images'],
    allowsEditing: false,
    quality: 1,
    exif: false,
  } satisfies picker.ImagePickerOptions;
  if (source === 'camera') {
    const permission = await picker.requestCameraPermissionsAsync();
    if (!active()) return null;
    if (!permission.granted) return 'denied';
  }
  const result =
    source === 'files'
      ? await getDocumentAsync({
          type: 'image/*',
          multiple: false,
          base64: false,
          copyToCacheDirectory: Platform.OS === 'android',
        })
      : source === 'camera'
        ? await picker.launchCameraAsync({ ...options, cameraType: picker.CameraType.front })
        : await picker.launchImageLibraryAsync(options);
  const asset = result.canceled ? null : result.assets[0];
  if (!asset) return null;
  const cache = localPath(Paths.cache.uri).replace(/\/?$/, '/');
  const root =
    source === 'files' && Platform.OS === 'ios'
      ? localPath(Paths.document.uri).replace(/\/Documents\/?$/, '/tmp/')
      : cache + (source === 'files' ? 'DocumentPicker/' : 'ImagePicker/');
  const temporary =
    /\/(tmp|DocumentPicker|ImagePicker)\/$/.test(root) && localPath(asset.uri).startsWith(root);
  if (temporary) uploadCopies.note(asset.uri);
  try {
    if (!active()) return null;
    const context = ImageManipulator.manipulate(asset.uri);
    try {
      const original = await context.renderAsync();
      try {
        return await prepare(original);
      } finally {
        original.release();
      }
    } finally {
      context.release();
    }
  } finally {
    if (temporary) uploadCopies.release([asset]);
  }
}

/** An oriented, bounded working copy for the frame. It stays local and is deleted on close. */
async function prepare(original: ImageRef): Promise<PortraitDraft> {
  cropRect(original, centred);
  const context = ImageManipulator.manipulate(original);
  try {
    if (Math.max(original.width, original.height) > 1920)
      context.resize(original.width > original.height ? { width: 1920 } : { height: 1920 });
    const preview = await context.renderAsync();
    try {
      cropRect(preview, centred);
      const file = await preview.saveAsync({ format: SaveFormat.JPEG, compress: 0.95 });
      uploadCopies.note(file.uri);
      return {
        uri: file.uri,
        width: preview.width,
        height: preview.height,
        release: () => uploadCopies.release([file]),
        encode: (frame) => encodePortrait(file.uri, cropRect(file, frame)),
      };
    } finally {
      preview.release();
    }
  } finally {
    context.release();
  }
}

async function encodePortrait(uri: string, crop: ReturnType<typeof cropRect>): Promise<string> {
  for (const [width, compress] of [
    [384, 0.82],
    [320, 0.69],
    [256, 0.56],
    [192, 0.45],
  ] as const) {
    const context = ImageManipulator.manipulate(uri);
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
