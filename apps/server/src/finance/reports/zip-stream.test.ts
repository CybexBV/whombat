import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, openSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EOCD_SIG, readZipEntries } from '../../test/zip';
import {
  mayNeedZip64,
  streamZip,
  toDosDateTime,
  utf8Source,
  type ZipStreamEntry,
  type ZipWrittenStats,
  zipEndRecords,
} from './zip-stream';

async function collect(stream: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  for await (const chunk of stream) parts.push(chunk);
  return Buffer.concat(parts);
}

/** A program on the PATH, or null (the independent readers are checked where they are installed). */
function tool(name: string): string | null {
  const found = spawnSync('which', [name], { encoding: 'utf8' });
  return found.status === 0 ? found.stdout.trim() || null : null;
}

const python = tool('python3');
const unzip = tool('unzip');
const jar = tool('jar');

const ZIP64_EOCD_SIG = 0x06064b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const CENTRAL_SIG = 0x02014b50;

const PY_CHECK = [
  'import sys, zipfile',
  'z = zipfile.ZipFile(sys.argv[1])',
  'bad = z.testzip()',
  'assert bad is None, bad',
  'print(len(z.infolist()))',
].join('\n');

let dir = '';
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'whombat-zip-'));
});
afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

/**
 * Writes `zip` to disk and checks it with every independent reader installed; returns the entry count Python saw.
 * `streaming: false` leaves out Java's streaming reader, which picks a data descriptor's width by the bytes it read
 * rather than by the local header, so it reads a ZIP64 entry right only once that entry did pass 4 GiB.
 */
async function checkWithReaders(zip: Buffer, label: string, streaming = true): Promise<number | null> {
  const file = join(dir, `${label}.zip`);
  await writeFile(file, zip);
  let count: number | null = null;
  if (python) count = Number(execFileSync(python, ['-I', '-c', PY_CHECK, file], { encoding: 'utf8' }).trim());
  if (unzip) execFileSync(unzip, ['-tqq', file], { stdio: 'pipe' });
  // `jar t` reads standard input through `ZipInputStream`, which goes from local header to local header and checks
  // each entry's CRC and sizes against its data descriptor.
  if (jar && streaming) {
    const input = openSync(file, 'r');
    try {
      const listed = spawnSync(jar, ['t'], {
        stdio: [input, 'pipe', 'pipe'],
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      });
      expect(listed.status, `${label}: ${listed.stderr}`).toBe(0);
      const names = listed.stdout.trim().split('\n').filter(Boolean);
      if (count !== null) expect(names.length, `${label}: jar`).toBe(count);
    } finally {
      closeSync(input);
    }
  }
  return count;
}

describe('zip-stream', () => {
  it('streams compressed and already-compressed entries with UTF-8 names and accurate onWritten stats', async () => {
    const written: ZipWrittenStats[] = [];
    const csvText = 'account,amount\r\n4000,125.50\r\n'.repeat(200);
    const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');

    async function* entries(): AsyncGenerator<ZipStreamEntry> {
      yield {
        name: 'reports/winst-en-verlies-é.csv',
        data: utf8Source(csvText),
        onWritten: (s) => written.push(s),
      };
      yield {
        name: 'originals/purchases/2027-01-10_factuur.pdf',
        data: [pdfBytes.subarray(0, 10), pdfBytes.subarray(10)],
        compress: false,
        onWritten: (s) => written.push(s),
      };
      // Manifest written last using stats collected from earlier entries.
      yield {
        name: 'manifest.json',
        data: utf8Source(JSON.stringify({ count: written.length, files: written.map((w) => w.name) })),
      };
    }

    const zip = await collect(streamZip(entries(), { now: new Date('2027-04-01T10:20:30Z') }));
    const parsed = readZipEntries(zip);

    expect([...parsed.keys()]).toEqual([
      'reports/winst-en-verlies-é.csv',
      'originals/purchases/2027-01-10_factuur.pdf',
      'manifest.json',
    ]);
    // Every entry is DEFLATE so streaming readers find where it ends; an original is uncompressed blocks.
    for (const e of parsed.values()) expect(e.method).toBe(8);
    expect(parsed.get('reports/winst-en-verlies-é.csv')?.bytes.toString('utf8')).toBe(csvText);
    expect(parsed.get('originals/purchases/2027-01-10_factuur.pdf')?.bytes).toEqual(pdfBytes);
    expect(JSON.parse(parsed.get('manifest.json')?.bytes.toString('utf8') ?? '')).toEqual({
      count: 2,
      files: ['reports/winst-en-verlies-é.csv', 'originals/purchases/2027-01-10_factuur.pdf'],
    });

    expect(written[0]?.size).toBe(Buffer.byteLength(csvText, 'utf8'));
    expect(written[0]?.sha256).toBe(createHash('sha256').update(csvText).digest('hex'));
    expect(written[0]?.compressedSize).toBeLessThan(written[0]?.size ?? 0);
    expect(written[1]?.size).toBe(pdfBytes.length);
    expect(written[1]?.compressedSize).toBeGreaterThanOrEqual(pdfBytes.length);
    expect(written[1]?.crc32).toBe(crc32(pdfBytes) >>> 0);
    expect(written[1]?.sha256).toBe(createHash('sha256').update(pdfBytes).digest('hex'));
  });

  it('writes archives that independent readers, streaming ones included, accept', async () => {
    const random = randomBytes(300_000);
    const zip = await collect(
      streamZip([
        { name: 'reports/journal.csv', data: utf8Source('number,date\r\n1,2027-01-02\r\n'.repeat(500)) },
        {
          name: 'originals/purchases/factuur.pdf',
          data: [random.subarray(0, 1), random.subarray(1)],
          compress: false,
        },
        { name: 'originals/other/leeg.txt', data: [] },
        { name: 'originals/other/café ünïcode.pdf', data: [Buffer.from('%PDF-1.4\n')], compress: false },
        { name: 'manifest.json', data: utf8Source('{}\n') },
      ]),
    );
    const parsed = readZipEntries(zip);
    expect(parsed.get('originals/purchases/factuur.pdf')?.bytes).toEqual(random);
    expect(parsed.get('originals/other/leeg.txt')?.bytes.length).toBe(0);
    const count = await checkWithReaders(zip, 'mixed');
    if (count !== null) expect(count).toBe(5);
  });

  it('switches to ZIP64 at the reserved entry count and keeps counts wider than 16 bits', async () => {
    // Check both sides of each real boundary without compressing 65,536 files or allocating 4 GiB.
    const classic = Buffer.concat([...zipEndRecords(65_534, 0xffff_fffen, 0xffff_fffen)]);
    expect(classic).toHaveLength(22);
    expect(classic.readUInt16LE(10)).toBe(65_534);
    for (const [entries, size, offset] of [
      [65_535, 42n, 123n],
      [65_536, 42n, 123n],
      [1, 0xffff_ffffn, 123n],
      [1, 0x1_0000_0000n, 123n],
      [1, 42n, 0xffff_ffffn],
      [1, 42n, 0x1_0000_0000n],
    ] as const) {
      const end = Buffer.concat([...zipEndRecords(entries, size, offset)]);
      expect(end.readUInt32LE(0)).toBe(ZIP64_EOCD_SIG);
      expect(end.readBigUInt64LE(24)).toBe(BigInt(entries));
      expect(end.readBigUInt64LE(32)).toBe(BigInt(entries));
      expect(end.readBigUInt64LE(40)).toBe(size);
      expect(end.readBigUInt64LE(48)).toBe(offset);
      expect(end.readBigUInt64LE(64)).toBe(size + offset);
      expect(end.readUInt16LE(end.length - 12)).toBe(Math.min(entries, 0xffff));
      expect(end.readUInt32LE(end.length - 10)).toBe(Number(size > 0xffffffffn ? 0xffffffffn : size));
      expect(end.readUInt32LE(end.length - 6)).toBe(Number(offset > 0xffffffffn ? 0xffffffffn : offset));
    }

    const entries = ['a', 'b', 'c'].map((name) => ({ name, data: utf8Source(name) }));
    const zip = await collect(streamZip(entries, { zip64At: entries.length }));
    const eocd = zip.length - 22;
    expect(zip.readUInt32LE(eocd)).toBe(EOCD_SIG);
    expect(zip.readUInt16LE(eocd + 10)).toBe(0xffff);
    const locator = eocd - 20;
    expect(zip.readUInt32LE(locator)).toBe(ZIP64_LOCATOR_SIG);
    const z64 = Number(zip.readBigUInt64LE(locator + 8));
    expect(zip.readUInt32LE(z64)).toBe(ZIP64_EOCD_SIG);
    expect(zip.readBigUInt64LE(z64 + 32)).toBe(BigInt(entries.length));
    const names: string[] = [];
    for (let at = Number(zip.readBigUInt64LE(z64 + 48)); at < z64; ) {
      if (zip.readUInt32LE(at) !== CENTRAL_SIG) throw new Error(`no central header at ${at}`);
      const nameLen = zip.readUInt16LE(at + 28);
      names.push(zip.toString('utf8', at + 46, at + 46 + nameLen));
      at += 46 + nameLen + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    }
    expect(names).toEqual(entries.map((e) => e.name));
    // Java's streaming reader goes entry by entry, which the mixed archive above already checks.
    const count = await checkWithReaders(zip, 'zip64-count', false);
    if (count !== null) expect(count).toBe(entries.length);
  });

  it('declares ZIP64 in the local header of an entry that may pass 4 GiB', async () => {
    const big = randomBytes(70_000);
    const zip = await collect(
      streamZip([
        { name: 'small.csv', data: utf8Source('a,b\r\n') },
        { name: 'originals/huge-scan.pdf', data: [big], compress: false, zip64: true },
        { name: 'manifest.json', data: utf8Source('{}') },
      ]),
    );
    const parsed = readZipEntries(zip);
    expect(parsed.get('originals/huge-scan.pdf')?.zip64Local).toBe(true);
    expect(parsed.get('originals/huge-scan.pdf')?.bytes).toEqual(big);
    expect(parsed.get('small.csv')?.zip64Local).toBe(false);
    await checkWithReaders(zip, 'zip64-entry', false);

    expect(mayNeedZip64(4_000_000_000)).toBe(false);
    expect(mayNeedZip64(4_290_000_000)).toBe(true);
  });

  it('sends its output in full pieces rather than many small writes', async () => {
    const parts: Buffer[] = [];
    for (let i = 0; i < 400; i++) parts.push(randomBytes(500));
    const pieces: Uint8Array[] = [];
    for await (const p of streamZip([{ name: 'photo.jpg', data: parts, compress: false }], {
      pieceBytes: 16_376,
    }))
      pieces.push(p);
    // About 200 kB in pieces of 16,376 bytes: every piece but the last is full.
    expect(pieces.length).toBeLessThan(16);
    for (const p of pieces.slice(0, -1)) expect(p.byteLength).toBe(16_376);
    const parsed = readZipEntries(Buffer.concat(pieces));
    expect(parsed.get('photo.jpg')?.bytes).toEqual(Buffer.concat(parts));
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

  it('packs MS-DOS dates, in the box’s time zone when given', () => {
    const at = new Date('2027-03-31T14:30:20Z');
    const utc = toDosDateTime(at);
    expect(utc.dosDate).toBe(((2027 - 1980) << 9) | (3 << 5) | 31);
    expect(utc.dosTime).toBe((14 << 11) | (30 << 5) | 10);
    // Summer time in Amsterdam: two hours ahead of UTC.
    const local = toDosDateTime(at, 'Europe/Amsterdam');
    expect(local.dosTime).toBe((16 << 11) | (30 << 5) | 10);
    // Late in the evening UTC is the next day there.
    const nextDay = toDosDateTime(new Date('2027-12-31T23:30:00Z'), 'Europe/Amsterdam');
    expect(nextDay.dosDate).toBe(((2028 - 1980) << 9) | (1 << 5) | 1);
  });

  it('aborts mid-entry without calling onWritten and refuses to finalize a 0-entry aborted archive', async () => {
    // 1. Abort right as an entry finishes feeding input: must throw and never call onWritten.
    const ac1 = new AbortController();
    let wrote = false;
    const entry: ZipStreamEntry = {
      name: 'reports/journal.csv',
      data: (async function* () {
        yield Buffer.from('a,b\r\n');
        ac1.abort();
        yield Buffer.from('1,2\r\n');
      })(),
      onWritten: () => {
        wrote = true;
      },
    };
    await expect(collect(streamZip([entry], { signal: ac1.signal }))).rejects.toThrow(/aborted/i);
    expect(wrote).toBe(false);

    // 2. Abort before or during a 0-entry archive: must throw before writing EOCD.
    const ac2 = new AbortController();
    ac2.abort();
    await expect(collect(streamZip([], { signal: ac2.signal }))).rejects.toThrow(/aborted/i);
  });
});
