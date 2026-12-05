import { financeFilesCopy } from '@whombat/client/finance/files';
import type { ChunkSource } from '@whombat/client/session';
import type { FinanceArchiveEntry, FinanceArchiveTree } from '@whombat/core/contracts';
import { describe, expect, it, vi } from 'vitest';
import {
  addToFinance,
  chosenFileHead,
  financeAddFor,
  financeEntryPath,
  financeEntryRow,
  financeFilesRow,
  financeJpeg,
  financeShelfView,
  pickedFileKind,
  prepareChosenFiles,
} from './financeFiles';

const AT = '2026-12-01T10:00:00.000Z';
const counts = (count: number) => ({ count, bytes: count * 1000, lastAddedAt: AT });

const THIS_YEAR = 2026;

const tree: FinanceArchiveTree = {
  businesses: [
    {
      administrationId: null,
      name: null,
      ...counts(1),
      years: [{ year: 2026, ...counts(1), folders: [{ folder: 'receipts', ...counts(1) }] }],
    },
    {
      administrationId: 'fad_holding',
      name: 'Holding',
      ...counts(5),
      years: [
        { year: 2025, ...counts(1), folders: [{ folder: 'sales', ...counts(1) }] },
        {
          year: 2026,
          ...counts(4),
          folders: [
            { folder: 'imports', ...counts(1) },
            { folder: 'other', ...counts(1) },
            { folder: 'purchases', ...counts(2) },
          ],
        },
      ],
    },
    { administrationId: 'fad_new', name: 'New', count: 0, bytes: 0, lastAddedAt: null, years: [] },
  ],
};

const empty: FinanceArchiveTree = {
  businesses: [
    { administrationId: 'fad_new', name: 'New', count: 0, bytes: 0, lastAddedAt: null, years: [] },
  ],
};

const source: ChunkSource = {
  name: 'contract.pdf',
  type: 'application/pdf',
  size: 10,
  read: async () => new Uint8Array(),
};
const stored = { uploadId: 'upl_1', documentId: 'fdc_1', duplicate: false };

describe('the Finance row in Files', () => {
  it('shows only where Finance may show in Files and it has a business', () => {
    expect(financeFilesRow(false, tree, 'en')).toBeNull();
    expect(financeFilesRow(true, undefined, 'en')).toBeNull();
    expect(financeFilesRow(true, { businesses: [] }, 'en')).toBeNull();
    const row = financeFilesRow(true, tree, 'en');
    expect(row?.title).toBe('Finance');
    expect(row?.line).toContain('6');
    expect(financeFilesRow(true, tree, 'nl')?.title).toBe('Financiën');
  });

  it('shows for a business without documents, its line saying none', () => {
    const row = financeFilesRow(true, empty, 'en');
    expect(row?.line).toContain('0');
    expect(row?.line).not.toContain('·');
  });
});

describe('the Finance folder’s levels', () => {
  it('lists the businesses with staging last, years newest first and folders in their order', () => {
    const top = financeShelfView(tree, {}, THIS_YEAR, 'en');
    expect(top.kind === 'rows' && top.rows.map((r) => r.place)).toEqual([
      { business: 'fad_holding' },
      { business: 'fad_new' },
      { business: 'staging' },
    ]);
    const years = financeShelfView(tree, { business: 'fad_holding' }, THIS_YEAR, 'en');
    expect(years.kind === 'rows' && years.rows.map((r) => r.title)).toEqual(['2026', '2025']);
    const folders = financeShelfView(tree, { business: 'fad_holding', year: 2026 }, THIS_YEAR, 'en');
    expect(folders.kind === 'rows' && folders.rows.map((r) => r.place.folder)).toEqual([
      'purchases',
      'sales',
      'receipts',
      'other',
      'imports',
    ]);
  });

  it('opens a business without documents at this year, its empty Other documents folder included', () => {
    const years = financeShelfView(tree, { business: 'fad_new' }, THIS_YEAR, 'en');
    expect(years.kind === 'rows' && years.rows.map((r) => r.place)).toEqual([
      { business: 'fad_new', year: THIS_YEAR },
    ]);
    const folders = financeShelfView(tree, { business: 'fad_new', year: THIS_YEAR }, THIS_YEAR, 'en');
    expect(folders.kind === 'rows' && folders.rows.map((r) => r.place.folder)).toEqual([
      'purchases',
      'sales',
      'receipts',
      'other',
    ]);
    const other = financeShelfView(
      tree,
      { business: 'fad_new', year: THIS_YEAR, folder: 'other' },
      THIS_YEAR,
      'en',
    );
    expect(other.kind === 'documents' && other.at).toEqual({
      administrationId: 'fad_new',
      year: THIS_YEAR,
      folder: 'other',
    });
  });

  it('reads a folder of staging without a business, and says when a place is gone', () => {
    const staged = financeShelfView(
      tree,
      { business: 'staging', year: 2026, folder: 'receipts' },
      THIS_YEAR,
      'en',
    );
    expect(staged.kind === 'documents' && staged.at).toEqual({
      administrationId: null,
      year: 2026,
      folder: 'receipts',
    });
    expect(financeShelfView(tree, { business: 'fad_gone' }, THIS_YEAR, 'en').kind).toBe('missing');
    expect(financeShelfView(tree, { business: 'fad_holding', year: 2019 }, THIS_YEAR, 'en').kind).toBe(
      'missing',
    );
    // Staging has only the folders with documents; Imported files only where it holds some.
    expect(
      financeShelfView(tree, { business: 'staging', year: 2026, folder: 'other' }, THIS_YEAR, 'en').kind,
    ).toBe('missing');
    expect(
      financeShelfView(tree, { business: 'fad_holding', year: 2025, folder: 'imports' }, THIS_YEAR, 'en')
        .kind,
    ).toBe('missing');
  });
});

describe('adding to the Finance folder', () => {
  it('keeps a first document added in an empty Other documents folder, in its business', async () => {
    const upload = vi.fn(async () => stored);
    const place = { business: 'fad_new', year: THIS_YEAR, folder: 'other' as const };
    expect(financeShelfView(empty, place, THIS_YEAR, 'en').kind).toBe('documents');
    await addToFinance(upload, source, place);
    expect(upload).toHaveBeenCalledWith(source, { purpose: 'keep', administrationId: 'fad_new' });
  });

  it('keeps a file added in Other documents, in the business it was added in', async () => {
    const upload = vi.fn(async () => stored);
    const place = { business: 'fad_holding', year: 2026, folder: 'other' as const };
    expect(financeAddFor(place, 'en')?.purpose).toBe('keep');
    await addToFinance(upload, source, place);
    expect(upload).toHaveBeenCalledWith(source, { purpose: 'keep', administrationId: 'fad_holding' });
  });

  it('lets Finance read a file added anywhere else, with no business from staging', async () => {
    const upload = vi.fn(async () => stored);
    await addToFinance(upload, source, { business: 'staging', year: 2026, folder: 'receipts' });
    expect(upload).toHaveBeenCalledWith(source, { purpose: 'dossier', administrationId: undefined });
    expect(financeAddFor({}, 'en')?.purpose).toBe('dossier');
  });

  it('adds a photo outside a folder, and anything in Receipts, as a receipt once the box knows receipts', async () => {
    const upload = vi.fn(async () => stored);
    await addToFinance(upload, source, { business: 'fad_holding' }, undefined, {
      photo: true,
      receipts: true,
    });
    expect(upload).toHaveBeenCalledWith(source, { purpose: 'receipt', administrationId: 'fad_holding' });
    const inReceipts = { business: 'fad_holding', year: 2026, folder: 'receipts' as const };
    expect(financeAddFor(inReceipts, 'en', { receipts: true })?.purpose).toBe('receipt');
    // A photo in Purchases is a paper invoice; an older box gets today's purposes.
    expect(
      financeAddFor({ business: 'fad_holding', year: 2026, folder: 'purchases' }, 'en', {
        photo: true,
        receipts: true,
      })?.purpose,
    ).toBe('dossier');
    expect(financeAddFor({ business: 'fad_holding' }, 'en', { photo: true })?.purpose).toBe('dossier');
  });

  it('sends every photo as a JPEG, and none that couldn’t be converted', () => {
    expect(financeJpeg({ name: 'IMG_0001.HEIC' }, { uri: 'file:///c/x.jpg', size: 1200 })).toEqual({
      uri: 'file:///c/x.jpg',
      name: 'IMG_0001.jpg',
      type: 'image/jpeg',
      size: 1200,
    });
    expect(financeJpeg({ name: 'bon.png' }, { uri: 'file:///c/y.jpg', size: 0 })).toBeNull();
  });

  it('offers no add in Imported files', async () => {
    const place = { business: 'fad_holding', year: 2026, folder: 'imports' as const };
    expect(financeAddFor(place, 'en')).toBeNull();
    expect(financeShelfView(tree, place, THIS_YEAR, 'en').kind).toBe('documents');
    const upload = vi.fn(async () => stored);
    await expect(addToFinance(upload, source, place)).rejects.toThrow();
    expect(upload).not.toHaveBeenCalled();
  });
});

describe('a document’s row', () => {
  const entry = {
    document: {
      id: 'fdc_AbCdEfGhIjKlMnOp',
      sha256: 'a'.repeat(64),
      size: 2048,
      mediaType: 'application/pdf',
      name: 'invoice-104.pdf',
      source: 'upload',
      receivedAt: AT,
      pageCount: 1,
    },
    day: '2026-12-01',
    dossierId: 'fds_AbCdEfGhIjKlMnOp',
    importId: null,
    counterpartyName: 'Acme B.V.',
    invoiceNumber: '2026-104',
  } as FinanceArchiveEntry;

  it('names who it is from, its number and its day', () => {
    const row = financeEntryRow(entry, 'en');
    expect(row.name).toBe('invoice-104.pdf');
    expect(row.line).toContain('Acme B.V.');
    expect(row.line).toContain('2026-104');
    expect(row.line).toContain('2026');
    expect(row.picture).toBe(false);
  });

  it('says in the person’s language that it is from before the books', () => {
    const before = { ...entry, beforeStart: true } as FinanceArchiveEntry;
    const english = financeEntryRow(before, 'en').line;
    const dutch = financeEntryRow(before, 'nl').line;
    expect(english.split(' · ')).toContain(financeFilesCopy('en').beforeStart);
    expect(dutch.split(' · ')).toContain(financeFilesCopy('nl').beforeStart);
    expect(financeFilesCopy('nl').beforeStart).not.toBe(financeFilesCopy('en').beforeStart);
    expect(financeEntryRow(entry, 'nl').line.split(' · ')).toHaveLength(3);
  });

  it('opens in Finance at its dossier, Import for an import’s file', () => {
    expect(financeEntryPath(entry)).toBe('/finance/documents/fds_AbCdEfGhIjKlMnOp');
    expect(financeEntryPath({ dossierId: null, importId: 'fim_1' })).toBe('/finance/import');
  });
});

describe('Choose file on the phone', () => {
  it('tells a photo from a document by its type or name, and a file that says neither', () => {
    expect(pickedFileKind({ name: 'IMG_0001.HEIC', mimeType: null })).toBe('photo');
    expect(pickedFileKind({ name: 'scan', mimeType: 'image/webp' })).toBe('photo');
    expect(pickedFileKind({ name: 'invoice.pdf', mimeType: 'application/pdf' })).toBe('file');
    expect(pickedFileKind({ name: 'scan', mimeType: 'application/octet-stream' })).toBe('unknown');
  });

  it('converts every photo like the camera’s and sends only documents as they are', async () => {
    const chosen = [
      { uri: 'file:///c/a.heic', name: 'IMG_0001.HEIC', mimeType: 'image/heic', size: 900 },
      { uri: 'file:///c/b.pdf', name: 'invoice.pdf', mimeType: 'application/pdf', size: 800 },
      { uri: 'file:///c/c.jpg', name: 'broken.jpg', mimeType: 'image/jpeg', size: 700 },
      { uri: 'file:///c/d', name: 'scan', mimeType: null, size: 600 },
    ];
    const convert = vi.fn(async (file: { name: string }) =>
      file.name === 'broken.jpg' || file.name === 'scan' ? null : { name: `${file.name}.jpg` },
    );
    const picked = await prepareChosenFiles(chosen, convert, (file) => ({ name: file.name }), headOf);
    expect(picked.photos.map((f) => f.name)).toEqual(['IMG_0001.HEIC.jpg']);
    // A photo that can't be converted isn't sent; a file whose bytes aren't a picture goes as it is.
    expect(picked.failed).toEqual(['broken.jpg']);
    expect(picked.files.map((f) => f.name)).toEqual(['invoice.pdf', 'scan']);
    expect(convert).not.toHaveBeenCalledWith(
      expect.objectContaining({ name: 'invoice.pdf' }),
      expect.anything(),
    );
  });

  it('reads a photo by its bytes whatever its name and type say, and refuses it when it can’t be converted', async () => {
    const photo = {
      uri: 'file:///c/photo',
      name: 'scan.bin',
      mimeType: 'application/octet-stream',
      size: 900,
    };
    const asIs = vi.fn((file: { name: string }) => ({ name: file.name }));
    const converted = await prepareChosenFiles(
      [photo],
      async (file) => ({ name: `${file.name}.jpg` }),
      asIs,
      headOf,
    );
    expect(converted.photos.map((f) => f.name)).toEqual(['scan.bin.jpg']);
    const refused = await prepareChosenFiles([photo], async () => null, asIs, headOf);
    expect(refused).toEqual({ photos: [], files: [], failed: ['scan.bin'] });
    expect(asIs).not.toHaveBeenCalled();
    // A file whose bytes can't be read isn't sent as it is either.
    const unread = await prepareChosenFiles(
      [photo],
      async () => null,
      asIs,
      () => null,
    );
    expect(unread.failed).toEqual(['scan.bin']);
  });

  it('reads a chosen file’s first bytes through the file handle, and none when it can’t be opened', () => {
    const bytes = jpegWithGps();
    const read = chosenFileHead(
      {
        open: () => ({
          offset: 0,
          readBytes: (n: number) => bytes.subarray(0, n),
          writeBytes: () => {},
          close: () => {},
        }),
      },
      { uri: 'file:///c/photo', name: 'scan.bin', size: bytes.length },
    );
    expect(Array.from(read?.subarray(0, 3) ?? [])).toEqual([0xff, 0xd8, 0xff]);
    const failing = chosenFileHead(
      {
        open: () => {
          throw new Error('gone');
        },
      },
      { uri: 'file:///c/gone', name: 'gone' },
    );
    expect(failing).toBeNull();
  });
});

/** A JPEG's first bytes with an Exif block naming a GPS place, as a phone writes it. */
function jpegWithGps(): Uint8Array {
  const exif = [...'Exif\0\0GPS 52.37 4.89'].map((c) => c.charCodeAt(0));
  return Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0, exif.length + 2, ...exif, 0xff, 0xd9]);
}

/** The first bytes of the test files by name: pictures where they are, a PDF otherwise. */
function headOf(file: { name: string }): Uint8Array {
  if (file.name === 'scan.bin' || /\.(jpg|heic)$/i.test(file.name)) return jpegWithGps();
  return Uint8Array.from([...'%PDF-1.7'].map((c) => c.charCodeAt(0)));
}
