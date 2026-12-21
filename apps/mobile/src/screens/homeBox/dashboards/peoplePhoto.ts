import { uploadCopies } from '../../../data/uploadCopies';

/** Let the person frame their portrait, then re-encode the crop without EXIF. Never send the source. */
export async function pickPortrait(): Promise<string | null> {
  const picker = await import('expo-image-picker');
  const result = await picker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsEditing: true,
    aspect: [4, 5],
    quality: 1,
    exif: false,
  });
  if (result.canceled) return null;
  const asset = result.assets[0];
  if (!asset) return null;
  const { ImageManipulator, SaveFormat } = await import('expo-image-manipulator');
  for (const [width, compress] of [
    [384, 0.82],
    [320, 0.69],
    [256, 0.56],
    [192, 0.45],
  ] as const) {
    const context = ImageManipulator.manipulate(asset.uri).resize({ width });
    try {
      const image = await context.renderAsync();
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
