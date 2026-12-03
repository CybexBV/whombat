import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  shouldStoreEntry,
  streamZip,
  toDosDateTime,
  utf8Source,
  type ZipStreamEntry,
  type ZipWrittenStats,
} from './zip-stream';

const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

/** Minimal strict ZIP reader (supports bit-3 data descriptors, STORE and DEFLATE, UTF-8 names). */
export function readZipEntries(zip: Buffer): Map<string, { bytes: Buffer; method: number; crc32: number }> {
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) {
    if (zip.readUInt32LE(i) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('EOCD not found');
  const totalEntries = zip.readUInt16LE(eocd + 10);
  const cdOffset = zip.readUInt32LE(eocd + 16);
  const out = new Map<string, { bytes: Buffer; method: number; crc32: number }>();
  let at = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    expect(zip.readUInt32LE(at)).toBe(CENTRAL_SIG);
    const method = zip.readUInt16LE(at + 10);
    const crc32 = zip.readUInt32LE(at + 16);
    const compSize = zip.readUInt32LE(at + 20);
    const uncompSize = zip.readUInt32LE(at + 24);
    const nameLen = zip.readUInt16LE(at + 28);
    const extraLen = zip.readUInt16LE(at + 30);
    const commentLen = zip.readUInt16LE(at + 32);
    const localOff = zip.readUInt32LE(at + 42);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLen);
    at += 46 + nameLen + extraLen + commentLen;

    expect(zip.readUInt32LE(localOff)).toBe(LOCAL_SIG);
    const localNameLen = zip.readUInt16LE(localOff + 26);
    const localExtraLen = zip.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + localNameLen + localExtraLen;
    const compressed = zip.subarray(dataStart, dataStart + compSize);
    const bytes = method === 0 ? Buffer.from(compressed) : inflateRawSync(compressed);
    expect(bytes.length).toBe(uncompSize);
    out.set(name, { bytes, method, crc32 });
  }
  return out;
}

async function collect(stream: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  for await (const chunk of stream) parts.push(chunk);
  return Buffer.concat(parts);
}

describe('zip-stream', () => {
  it('streams deflated and stored entries with UTF-8 names and accurate onWritten stats', async () => {
    const written: ZipWrittenStats[] = [];
    const csvText = 'account,amount\r\n4000,125.50\r\n'.repeat(200);
    const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');

    async function* entries(): AsyncGenerator<ZipStreamEntry> {
      yield {
        name: 'reports/winst-en-verlies-é.csv',
        data: utf8Source(csvText),
        method: 'deflate',
        onWritten: (s) => written.push(s),
      };
      yield {
        name: 'originals/purchases/2027-01-10_factuur.pdf',
        data: [pdfBytes.subarray(0, 10), pdfBytes.subarray(10)],
        method: 'store',
        onWritten: (s) => written.push(s),
      };
      // Manifest written last using stats collected from earlier entries.
      yield {
        name: 'manifest.json',
        data: utf8Source(JSON.stringify({ count: written.length, files: written.map((w) => w.name) })),
        method: 'deflate',
      };
    }

    const zip = await collect(streamZip(entries(), { now: new Date('2027-04-01T10:20:30Z') }));
    const parsed = readZipEntries(zip);

    expect([...parsed.keys()]).toEqual([
      'reports/winst-en-verlies-é.csv',
      'originals/purchases/2027-01-10_factuur.pdf',
      'manifest.json',
    ]);
    expect(parsed.get('reports/winst-en-verlies-é.csv')?.method).toBe(8);
    expect(parsed.get('reports/winst-en-verlies-é.csv')?.bytes.toString('utf8')).toBe(csvText);
    expect(parsed.get('originals/purchases/2027-01-10_factuur.pdf')?.method).toBe(0);
    expect(parsed.get('originals/purchases/2027-01-10_factuur.pdf')?.bytes).toEqual(pdfBytes);
    expect(JSON.parse(parsed.get('manifest.json')?.bytes.toString('utf8') ?? '')).toEqual({
      count: 2,
      files: ['reports/winst-en-verlies-é.csv', 'originals/purchases/2027-01-10_factuur.pdf'],
    });

    expect(written[0]?.size).toBe(Buffer.byteLength(csvText, 'utf8'));
    expect(written[0]?.sha256).toBe(createHash('sha256').update(csvText).digest('hex'));
    expect(written[0]?.compressedSize).toBeLessThan(written[0]?.size ?? 0);
    expect(written[1]?.size).toBe(pdfBytes.length);
    expect(written[1]?.sha256).toBe(createHash('sha256').update(pdfBytes).digest('hex'));
  });

  it('rejects duplicate or unsafe entry paths', async () => {
    await expect(collect(streamZip([{ name: '../evil.txt', data: utf8Source('x') }]))).rejects.toThrow(
      /Unsafe/,
    );
    await expect(
      collect(
        streamZip([
          { name: 'a.txt', data: utf8Source('1') },
          { name: 'a.txt', data: utf8Source('2') },
        ]),
      ),
    ).rejects.toThrow(/Duplicate/);
  });

  it('chooses store for already-compressed formats and deflate for text', () => {
    expect(shouldStoreEntry('application/pdf')).toBe(true);
    expect(shouldStoreEntry('image/jpeg')).toBe(true);
    expect(shouldStoreEntry('image/png')).toBe(true);
    expect(shouldStoreEntry('image/webp')).toBe(true);
    expect(shouldStoreEntry('text/csv; charset=utf-8')).toBe(false);
    expect(shouldStoreEntry('application/json')).toBe(false);
    expect(shouldStoreEntry('application/xml')).toBe(false);
  });

  it('clamps MS-DOS dates cleanly', () => {
    const dt = toDosDateTime(new Date('2027-03-31T14:30:20Z'));
    expect(dt.dosDate).toBe(((2027 - 1980) << 9) | (3 << 5) | 31);
    expect(dt.dosTime).toBe((14 << 11) | (30 << 5) | 10);
  });
});
