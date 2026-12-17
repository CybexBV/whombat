/**
 * Readers for tests of the accountant's documents: a made-up file is JSON naming what reading it gives
 * (`{"fake": {...}}`), and a made-up ZIP is JSON listing its files by path. No real format is read, so the tests check
 * storing, grouping and comparing on their own.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { AccountantRead, AccountantZipReview } from '../formats/index';
import type { AccountantReaders } from '../readers';

/** What reading a made-up file gives: nothing known, unless it says. */
export function fakeRead(over: Partial<AccountantRead> = {}): AccountantRead {
  return {
    kind: 'other',
    topic: 'other',
    role: 'attachment',
    readSource: null,
    sure: false,
    period: null,
    fiscalYear: null,
    reference: null,
    stampedAt: null,
    identifiers: { vatNumbers: [], rsins: [], kvks: [], names: [], privatePerson: false },
    facts: [],
    problems: [],
    pages: null,
    submission: null,
    ...over,
  };
}

/** A made-up file's bytes; `tag` makes two files that read alike different bytes. */
export function fakeFile(read: Partial<AccountantRead>, tag = ''): Buffer {
  return Buffer.from(JSON.stringify({ fake: read, tag }));
}

/** A made-up ZIP's bytes: its files by path. */
export function fakeZip(files: Record<string, Buffer>): Buffer {
  return Buffer.from(
    JSON.stringify({
      zip: Object.entries(files).map(([path, bytes]) => ({ path, body: bytes.toString('utf8') })),
    }),
  );
}

export const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

function readOf(bytes: Buffer): AccountantRead {
  try {
    const parsed = JSON.parse(bytes.toString('utf8')) as { fake?: Partial<AccountantRead> };
    if (parsed.fake) return fakeRead(parsed.fake);
  } catch {
    // Not one of ours: nothing known of it.
  }
  return fakeRead();
}

async function zipOf(path: string): Promise<{ path: string; body: Buffer }[]> {
  const parsed = JSON.parse(await readFile(path, 'utf8')) as { zip: { path: string; body: string }[] };
  return parsed.zip.map((f) => ({ path: f.path, body: Buffer.from(f.body, 'utf8') }));
}

export const fakeReaders: AccountantReaders = {
  async readFile(input) {
    return readOf(input.bytes);
  },
  async reviewZip(path): Promise<AccountantZipReview> {
    const files = await zipOf(path).catch(() => null);
    if (!files) return { ok: false, problem: { code: 'not_zip', at: null } };
    return {
      ok: true,
      entries: files.map((f) => ({
        path: f.path,
        size: f.body.length,
        sha256: sha256(f.body),
        read: readOf(f.body),
      })),
      skipped: [],
    };
  },
  async *zipFiles(path, wanted) {
    for (const f of await zipOf(path)) if (wanted.has(f.path)) yield { path: f.path, bytes: f.body };
  },
};
