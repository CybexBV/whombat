import { ATTACHMENT_LIMITS } from '@whombat/agent-runtime';
import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';
import { afterAll, describe, expect, it } from 'vitest';
import { ImagePool } from '../../feedback/image-pool';
import { jpegOrientation, modelCopy } from '../../feedback/image-worker';
import { photoForModel } from './photo-copy';

const pool = new ImagePool();
afterAll(() => pool.close());

/** RGBA pixels: `paint(x, y)` gives each pixel's colour as 0xRRGGBBAA. */
function pixels(width: number, height: number, paint: (x: number, y: number) => number): Uint8Array {
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) data.writeUInt32BE(paint(x, y), (y * width + x) * 4);
  return data;
}

/** The colour of one pixel of a JPEG, as [r, g, b]. */
function colourAt(bytes: Uint8Array, x: number, y: number): number[] {
  const img = jpeg.decode(bytes, { useTArray: true });
  const at = (y * img.width + x) * 4;
  return [img.data[at] ?? 0, img.data[at + 1] ?? 0, img.data[at + 2] ?? 0];
}

const near = (got: number[], want: number[]) => got.every((v, i) => Math.abs(v - (want[i] ?? 0)) < 40);

/** A JPEG with an Exif segment holding only its orientation, as a phone stores a portrait photo sideways. */
function withOrientation(bytes: Uint8Array, orientation: number): Buffer {
  const tiff = [
    0x4d,
    0x4d,
    0,
    0x2a,
    0,
    0,
    0,
    8,
    0,
    1,
    0x01,
    0x12,
    0,
    3,
    0,
    0,
    0,
    1,
    0,
    orientation,
    0,
    0,
    0,
    0,
    0,
    0,
  ];
  const payload = [...Buffer.from('Exif\0\0', 'latin1'), ...tiff];
  const app1 = [0xff, 0xe1, (payload.length + 2) >> 8, (payload.length + 2) & 0xff, ...payload];
  return Buffer.concat([
    Buffer.from(bytes.subarray(0, 2)),
    Buffer.from(app1),
    Buffer.from(bytes.subarray(2)),
  ]);
}

describe('a photo for a model', () => {
  it('sends a photo a model takes as it is, and nothing for one the box can’t make a copy of', async () => {
    const small = Buffer.from(
      jpeg.encode({ width: 8, height: 8, data: pixels(8, 8, () => 0xffffffff) }, 90).data,
    );
    expect(await photoForModel(pool, small)).toMatchObject({ images: [], sendOriginal: true });
    // A WebP taller than a model is given: the box doesn't decode WebP.
    const webp = Buffer.alloc(64);
    webp.write('RIFF', 0, 'latin1');
    webp.write('WEBPVP8X', 8, 'latin1');
    webp.writeUIntLE(599, 24, 3);
    webp.writeUIntLE(ATTACHMENT_LIMITS.imageSide + 999, 27, 3);
    expect(await photoForModel(pool, webp)).toMatchObject({ images: [], sendOriginal: false });
  });

  it('makes a tall screenshot’s copy within what a model is given, on white', async () => {
    const height = ATTACHMENT_LIMITS.imageSide + 1000;
    const tall = new PNG({ width: 600, height });
    tall.data = Buffer.from(pixels(600, height, (_x, y) => (y < 400 ? 0x202020ff : 0)));
    const made = await photoForModel(pool, PNG.sync.write(tall));
    const copy = made.images[0];
    expect(made.sendOriginal).toBe(false);
    expect(copy?.mediaType).toBe('image/jpeg');
    expect(Math.max(copy?.width ?? 0, copy?.height ?? 0)).toBeLessThanOrEqual(ATTACHMENT_LIMITS.imageSide);
    expect(copy?.bytes.byteLength).toBeLessThanOrEqual(ATTACHMENT_LIMITS.imageBytes);
    // The shape stays: only scaled, never cropped.
    expect(Math.abs((copy?.width ?? 0) / (copy?.height ?? 1) - 600 / height)).toBeLessThan(0.01);
    const bytes = copy?.bytes ?? new Uint8Array();
    expect(near(colourAt(bytes, 10, 10), [0x20, 0x20, 0x20])).toBe(true);
    expect(near(colourAt(bytes, 10, (copy?.height ?? 1) - 10), [255, 255, 255])).toBe(true);
  });

  it('scales a copy down further until its bytes fit', () => {
    let seed = 7;
    const noise = pixels(400, 300, () => {
      seed = (seed * 1103515245 + 12345) >>> 0;
      return ((seed & 0xffffff00) | 0xff) >>> 0;
    });
    const fit = { maxSide: ATTACHMENT_LIMITS.imageSide, maxPixels: 400 * 300, maxBytes: 20_000 };
    const out = modelCopy(noise, 400, 300, fit);
    expect(out.bytes.length).toBeLessThanOrEqual(fit.maxBytes);
    expect(out.width).toBeLessThan(400);
  });

  it('turns a sideways phone photo upright', () => {
    // Stored sideways: red on the left, blue on the right; the Exif says to turn it 90° clockwise.
    const sideways = jpeg.encode(
      { width: 64, height: 32, data: pixels(64, 32, (x) => (x < 32 ? 0xff0000ff : 0x0000ffff)) },
      95,
    ).data;
    const stored = withOrientation(sideways, 6);
    expect(jpegOrientation(stored)).toBe(6);
    expect(jpegOrientation(sideways)).toBe(1);
    const raw = jpeg.decode(stored, { useTArray: true, formatAsRGBA: true });
    const fit = { maxSide: 8000, maxPixels: 1_000_000, maxBytes: 1_000_000 };
    const out = modelCopy(raw.data, raw.width, raw.height, fit, jpegOrientation(stored));
    expect([out.width, out.height]).toEqual([32, 64]);
    expect(near(colourAt(out.bytes, 16, 8), [255, 0, 0])).toBe(true);
    expect(near(colourAt(out.bytes, 16, 56), [0, 0, 255])).toBe(true);
  });
});
