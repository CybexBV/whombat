import { FINANCE_ADDRESS_MINOR, FINANCE_FILES_MINOR } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import {
  financeFilesPath,
  financeFilesShown,
  financeFolderName,
  parseFinanceFilesPath,
  shelfBusiness,
  shelfBusinessName,
  shelfTotals,
  shelfUploadBusiness,
  shelfUploadPurpose,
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
