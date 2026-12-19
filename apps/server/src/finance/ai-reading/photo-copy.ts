/**
 * What a read's model is given of a photo. The archive keeps every photo as it came; a model is given it as it is when
 * it takes it so (within the bytes and the side a turn sends), else a smaller copy the box makes for the read alone: a
 * JPEG on white, upright, within those bounds, made by the image worker off the event loop and kept only while the read
 * runs (`scan-cache.ts`). A photo no copy can be made of (a kind the box can't decode, or one too large to decode)
 * gives the model nothing, and the read fails as a file AI can't read.
 */
import { ATTACHMENT_LIMITS } from '@whombat/agent-runtime/attachments';
import type { ImageRunner } from '../../feedback/image-pool';
import { sniffBuffer } from '../../files/sniff';
import type { ReadScan } from './scan-cache';

/** The most pixels a photo may have for the box to make a model's copy of it: a 24-megapixel phone photo fits. */
export const FINANCE_AI_PHOTO_MAX_PIXELS = 25_000_000;
/** What decoding a JPEG that large may allocate (the decoder's own count: about 21 bytes a pixel). */
const PHOTO_DECODE_MAX_MB = 640;
/** A model's copy has at most this many pixels: more than any model looks at in one picture. */
export const FINANCE_AI_PHOTO_COPY_PIXELS = 8_000_000;

const NOTHING: ReadScan = { images: [], sendOriginal: false, coverage: null, coverageUnknown: false };
const AS_IT_IS: ReadScan = { images: [], sendOriginal: true, coverage: null, coverageUnknown: false };

/** What a model is given of a photo's bytes: the photo itself, a smaller copy, or nothing. */
export async function photoForModel(images: ImageRunner, bytes: Buffer): Promise<ReadScan> {
  const sniffed = sniffBuffer(bytes, 'photo');
  const dims = sniffed.ok && sniffed.value.width && sniffed.value.height ? sniffed.value : null;
  const side = dims ? Math.max(dims.width ?? 0, dims.height ?? 0) : 0;
  // A photo whose size can't be told goes as it is when its bytes fit: the model says what it sees.
  if (bytes.length <= ATTACHMENT_LIMITS.imageBytes && side <= ATTACHMENT_LIMITS.imageSide) return AS_IT_IS;
  const type = dims?.contentType;
  if (!dims?.width || !dims.height || (type !== 'image/jpeg' && type !== 'image/png')) return NOTHING;
  if (dims.width * dims.height > FINANCE_AI_PHOTO_MAX_PIXELS) return NOTHING;
  try {
    const copy = await images.run({
      bytes,
      contentType: type,
      width: dims.width,
      height: dims.height,
      maxPixels: FINANCE_AI_PHOTO_MAX_PIXELS,
      maxMemoryMb: PHOTO_DECODE_MAX_MB,
      fit: {
        maxSide: ATTACHMENT_LIMITS.imageSide,
        maxPixels: FINANCE_AI_PHOTO_COPY_PIXELS,
        maxBytes: ATTACHMENT_LIMITS.imageBytes,
      },
    });
    const image = {
      page: 1,
      mediaType: 'image/jpeg' as const,
      ext: 'jpg' as const,
      bytes: new Uint8Array(copy.bytes),
      width: copy.width,
      height: copy.height,
    };
    return { ...NOTHING, images: [image] };
  } catch {
    return NOTHING;
  }
}
