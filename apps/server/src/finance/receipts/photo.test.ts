import { describe, expect, it } from 'vitest';
import { isHeifPhoto } from './photo';

const ftyp = (major: string, ...compatible: string[]): Uint8Array => {
  const brands = [major, '\0\0\0\0', ...compatible].join('');
  const size = 8 + brands.length;
  const bytes = [0, 0, 0, size, ...'ftyp'.split('').map((c) => c.charCodeAt(0))];
  for (const c of brands) bytes.push(c.charCodeAt(0));
  return Uint8Array.from(bytes);
};

describe('isHeifPhoto', () => {
  it('knows HEIC and HEIF by their brands', () => {
    expect(isHeifPhoto(ftyp('heic', 'mif1', 'heic'))).toBe(true);
    expect(isHeifPhoto(ftyp('mif1', 'heif'))).toBe(true);
    expect(isHeifPhoto(ftyp('isom', 'msf1'))).toBe(true);
  });

  it('takes AVIF, which shares HEIF’s container brands, for what it is', () => {
    expect(isHeifPhoto(ftyp('avif', 'mif1', 'miaf', 'MA1B'))).toBe(false);
    expect(isHeifPhoto(ftyp('avis', 'msf1', 'avif'))).toBe(false);
  });

  it('reads a box size with its top bit set as unsigned', () => {
    const big = ftyp('heic', 'mif1');
    big[0] = 0x80;
    expect(isHeifPhoto(big)).toBe(true);
  });

  it('lets other files through', () => {
    expect(isHeifPhoto(ftyp('isom', 'mp41'))).toBe(false);
    expect(isHeifPhoto(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1]))).toBe(false);
    expect(isHeifPhoto(new TextEncoder().encode('%PDF-1.7'))).toBe(false);
  });
});
