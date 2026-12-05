import { FINANCE_ADDRESS_MINOR, FINANCE_FILES_MINOR } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import {
  financeFilesPath,
  financeFilesShown,
  financeFolderName,
  parseFinanceFilesPath,
  shelfBusiness,
  shelfBusinessName,
  shelfEntryLine,
  shelfFolders,
  shelfHasRow,
  shelfTotals,
  shelfUploadBusiness,
  shelfUploadPurpose,
  shelfYears,
} from './files';

const at = (minor: number) => ({ major: 5, minor });

const tree = {
  businesses: [
    {
      administrationId: 'fad_holding',
      name: 'Holding',
      count: 3,
      bytes: 300,
      lastAddedAt: '2026-12-01T10:00:00.000Z',
      years: [],
    },
    {
      administrationId: null,
      name: null,
      count: 1,
      bytes: 50,
      lastAddedAt: '2026-12-02T09:00:00.000Z',
      years: [],
    },
  ],
};

describe('Finance’s documents in Files', () => {
  it('shows the folder only to the owner, with Finance on, on a box that has it', () => {
    expect(financeFilesShown({ protocol: at(FINANCE_FILES_MINOR), owner: true, enabled: true })).toBe(true);
    expect(financeFilesShown({ protocol: at(FINANCE_ADDRESS_MINOR), owner: true, enabled: true })).toBe(
      false,
    );
    expect(financeFilesShown({ protocol: at(FINANCE_FILES_MINOR), owner: false, enabled: true })).toBe(false);
    expect(financeFilesShown({ protocol: at(FINANCE_FILES_MINOR), owner: true, enabled: false })).toBe(false);
  });

  it('writes and reads its addresses', () => {
    expect(financeFilesPath()).toBe('/files/finance');
    expect(financeFilesPath({ business: 'staging', year: 2026, folder: 'other' })).toBe(
      '/files/finance/staging/2026/other',
    );
    // A year without a business, or a folder without a year, names only what comes before it.
    expect(financeFilesPath({ year: 2026 })).toBe('/files/finance');
    expect(financeFilesPath({ business: 'fad_holding', folder: 'sales' })).toBe('/files/finance/fad_holding');
    expect(parseFinanceFilesPath([])).toEqual({});
    expect(parseFinanceFilesPath(['fad_holding', '2026', 'purchases'])).toEqual({
      business: 'fad_holding',
      year: 2026,
      folder: 'purchases',
    });
    expect(parseFinanceFilesPath(['fad_holding', 'last-year'])).toBeNull();
    expect(parseFinanceFilesPath(['fad_holding', '2026', 'drawings'])).toBeNull();
    expect(parseFinanceFilesPath(['fad_holding', '2026', 'other', 'more'])).toBeNull();
  });

  it('keeps what is added to other documents, reads the rest, and takes nothing into imported files', () => {
    expect(shelfUploadPurpose({ business: 'fad_holding', year: 2026, folder: 'other' })).toBe('keep');
    expect(shelfUploadPurpose({ business: 'fad_holding', year: 2026, folder: 'receipts' })).toBe('dossier');
    expect(shelfUploadPurpose({ business: 'fad_holding' })).toBe('dossier');
    expect(shelfUploadPurpose({ business: 'fad_holding', year: 2026, folder: 'imports' })).toBeNull();
    expect(shelfUploadBusiness({ business: 'fad_holding', year: 2026 })).toBe('fad_holding');
    expect(shelfUploadBusiness({ business: 'staging' })).toBeUndefined();
  });

  it('adds a photo outside a folder, and anything in Receipts, as a receipt once the box knows receipts', () => {
    const on = { receipts: true };
    expect(shelfUploadPurpose({ business: 'fad_holding' }, { ...on, photo: true })).toBe('receipt');
    expect(shelfUploadPurpose({}, { ...on, photo: true })).toBe('receipt');
    expect(shelfUploadPurpose({ business: 'staging' }, { ...on, photo: true })).toBe('receipt');
    expect(shelfUploadPurpose({ business: 'fad_holding', year: 2026 }, { ...on, photo: true })).toBe(
      'receipt',
    );
    expect(shelfUploadPurpose({ business: 'fad_holding', year: 2026, folder: 'receipts' }, on)).toBe(
      'receipt',
    );
    // A photo in Purchases is a paper invoice; one in Other documents is kept.
    expect(
      shelfUploadPurpose(
        { business: 'fad_holding', year: 2026, folder: 'purchases' },
        { ...on, photo: true },
      ),
    ).toBe('dossier');
    expect(
      shelfUploadPurpose({ business: 'fad_holding', year: 2026, folder: 'other' }, { ...on, photo: true }),
    ).toBe('keep');
    expect(shelfUploadPurpose({ business: 'fad_holding' }, on)).toBe('dossier');
    // An older box: today's purposes.
    expect(shelfUploadPurpose({ business: 'fad_holding' }, { photo: true })).toBe('dossier');
  });

  it('names businesses and folders, and adds up the whole folder', () => {
    expect(shelfBusiness(tree, 'staging')?.count).toBe(1);
    expect(shelfBusiness(tree, 'fad_other')).toBeUndefined();
    expect(shelfBusinessName(tree.businesses[0] as never, 'en')).toBe('Holding');
    expect(shelfBusinessName(tree.businesses[1] as never, 'nl')).toBe('Wacht op een bedrijf');
    expect(financeFolderName('purchases', 'nl')).toBe('Inkoopfacturen');
    expect(shelfTotals(tree)).toEqual({ count: 4, bytes: 350, lastAddedAt: '2026-12-02T09:00:00.000Z' });
    expect(shelfTotals(undefined)).toEqual({ count: 0, bytes: 0, lastAddedAt: null });
  });
});

describe('the levels of the Finance folder', () => {
  const holding = {
    administrationId: 'fad_holding',
    name: 'Holding',
    count: 2,
    bytes: 200,
    lastAddedAt: '2025-03-01T10:00:00.000Z',
    years: [
      {
        year: 2025,
        count: 2,
        bytes: 200,
        lastAddedAt: '2025-03-01T10:00:00.000Z',
        folders: [
          { folder: 'imports' as const, count: 1, bytes: 100, lastAddedAt: '2025-03-01T10:00:00.000Z' },
          { folder: 'purchases' as const, count: 1, bytes: 100, lastAddedAt: '2025-02-01T10:00:00.000Z' },
        ],
      },
    ],
  };
  const staging = { ...holding, administrationId: null, name: null };

  it('shows this year in a business before it holds a document, newest first', () => {
    expect(shelfYears(holding, 2026).map((y) => [y.year, y.count])).toEqual([
      [2026, 0],
      [2025, 2],
    ]);
    expect(shelfYears(staging, 2026).map((y) => y.year)).toEqual([2025]);
  });

  it('offers the four folders a document goes into, and imported files only when it has some', () => {
    expect(shelfFolders(holding, 2025).map((f) => [f.folder, f.count])).toEqual([
      ['purchases', 1],
      ['sales', 0],
      ['receipts', 0],
      ['other', 0],
      ['imports', 1],
    ]);
    expect(shelfFolders(holding, 2026).map((f) => f.folder)).toEqual([
      'purchases',
      'sales',
      'receipts',
      'other',
    ]);
    expect(shelfFolders(staging, 2025).map((f) => f.folder)).toEqual(['purchases', 'imports']);
  });

  it('shows the Finance row once there is a business, with or without documents', () => {
    expect(shelfHasRow({ businesses: [] })).toBe(false);
    expect(shelfHasRow({ businesses: [{ ...holding, count: 0, years: [], lastAddedAt: null }] })).toBe(true);
  });

  it('marks archive entries dated before the books start in English and Dutch', () => {
    const entry = {
      document: {
        id: 'fdc_old',
        sha256: '0'.repeat(64),
        size: 1024,
        mediaType: 'application/pdf',
        name: 'old.pdf',
        source: 'mail' as const,
        receivedAt: '2026-01-10T10:00:00.000Z',
        pageCount: 1,
      },
      day: '2025-12-20',
      dossierId: 'fds_old',
      importId: null,
      counterpartyName: 'Old Supplier B.V.',
      invoiceNumber: 'INV-2025-99',
      beforeStart: true,
    };
    expect(shelfEntryLine(entry, '20 Dec 2025', 'en')).toContain('Before the books');
    expect(shelfEntryLine(entry, '20 dec 2025', 'nl')).toContain('Voor de boekhouding');
    expect(shelfEntryLine({ ...entry, beforeStart: false }, '20 Dec 2025', 'en')).not.toContain(
      'Before the books',
    );
  });
});
