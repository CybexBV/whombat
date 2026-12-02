/**
 * Finance's documents in Files (Whombat docs/decisions/finance.md, “Documents in Files”): whether the Finance folder
 * shows, its addresses (`/files/finance/<business|staging>/<year>/<folder>`), its words and what an upload into a folder
 * is for. Pure, so web and phone read it the same way. The archive itself stays Finance's: Files only shows it.
 */
import type {
  FinanceArchiveBusiness,
  FinanceArchiveEntry,
  FinanceArchiveFolder,
  FinanceArchiveTree,
  FinanceUploadPurpose,
} from '@whombat/core/contracts';
import { interpolate } from '@whombat/core/i18n';
import { FINANCE_FILES_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import { clientTree } from '../i18n/catalog';
import { SETTINGS_AREA_WORDS } from '../i18n/messages/chatWork/settings';
import { type FinanceShownInput, financeShown } from './index';

const words = (locale?: string | null) => clientTree(locale, SETTINGS_AREA_WORDS).financeFiles;

/** The Finance folder's words, in a locale (English when none). */
export function financeFilesCopy(locale?: string | null) {
  const w = words(locale);
  return {
    title: w.title,
    intro: w.intro,
    staging: w.staging,
    add: w.add,
    addOther: w.addOther,
    addedRead: w.addedRead,
    addedKept: w.addedKept,
    addFailed: (name: string) => interpolate(w.addFailed, { name }),
    importsHint: w.importsHint,
    otherHint: w.otherHint,
    empty: w.empty,
    loading: w.loading,
    loadError: w.loadError,
    notHere: w.notHere,
    open: w.open,
    download: w.download,
    openInFinance: w.openInFinance,
    kept: w.kept,
  };
}

/** A folder's name: “Purchase invoices”, “Other documents”. */
export function financeFolderName(folder: FinanceArchiveFolder, locale?: string | null): string {
  return words(locale).folders[folder];
}

/** “1 document”, “12 documents”. */
export function financeDocumentsCount(count: number, locale?: string | null): string {
  return words(locale).count(count);
}

/**
 * Whether Files shows the Finance folder: for the owner, with Finance on, on a box that shows its documents in Files.
 * It shows once Finance holds a document, so a Finance with nothing in it doesn't add an empty folder.
 */
export function financeFilesShown(input: FinanceShownInput): boolean {
  return financeShown(input) && protocolAtLeast(input.protocol, FINANCE_FILES_MINOR);
}

/** A business in Files' addresses: its id, or `staging` for the documents waiting for theirs. */
export type FinanceShelfBusiness = string | 'staging';

/** Where in the Finance folder: its top, a business, a business's year or one folder of it. */
export interface FinanceShelfPlace {
  business?: FinanceShelfBusiness | undefined;
  year?: number | undefined;
  folder?: FinanceArchiveFolder | undefined;
}

export const FINANCE_FILES_PATH = '/files/finance';

const FOLDERS: readonly FinanceArchiveFolder[] = ['purchases', 'sales', 'receipts', 'other', 'imports'];

/** The place's address on the web: `/files/finance`, then the business, the year and the folder. */
export function financeFilesPath(place: FinanceShelfPlace = {}): string {
  const parts = [FINANCE_FILES_PATH];
  if (place.business) {
    parts.push(encodeURIComponent(place.business));
    if (place.year) {
      parts.push(String(place.year));
      if (place.folder) parts.push(place.folder);
    }
  }
  return parts.join('/');
}

/** The place an address's parts after `/files/finance` name; null when they name none. */
export function parseFinanceFilesPath(parts: readonly string[]): FinanceShelfPlace | null {
  const [business, year, folder, ...rest] = parts;
  if (rest.length) return null;
  if (!business) return {};
  const place: FinanceShelfPlace = { business: decodeURIComponent(business) };
  if (year === undefined) return place;
  if (!/^\d{4}$/.test(year)) return null;
  place.year = Number(year);
  if (folder === undefined) return place;
  if (!(FOLDERS as readonly string[]).includes(folder)) return null;
  place.folder = folder as FinanceArchiveFolder;
  return place;
}

/** The business a place names in the tree; undefined when the tree doesn't hold it (yet). */
export function shelfBusiness(
  tree: FinanceArchiveTree | undefined,
  business: FinanceShelfBusiness | undefined,
): FinanceArchiveBusiness | undefined {
  if (!tree || !business) return undefined;
  const id = business === 'staging' ? null : business;
  return tree.businesses.find((b) => b.administrationId === id);
}

/** A business's name as the folder shows it: its short name, or “Waiting for a business” for staging. */
export function shelfBusinessName(
  business: Pick<FinanceArchiveBusiness, 'administrationId' | 'name'>,
  locale?: string | null,
): string {
  return business.administrationId ? (business.name ?? '') : words(locale).staging;
}

/** A business's address part: its id, or `staging`. */
export function shelfBusinessKey(
  business: Pick<FinanceArchiveBusiness, 'administrationId'>,
): FinanceShelfBusiness {
  return business.administrationId ?? 'staging';
}

/** Totals of the whole Finance folder, for its row at the top of Files. */
export function shelfTotals(tree: FinanceArchiveTree | undefined): {
  count: number;
  bytes: number;
  lastAddedAt: string | null;
} {
  const all = tree?.businesses ?? [];
  return {
    count: all.reduce((n, b) => n + b.count, 0),
    bytes: all.reduce((n, b) => n + b.bytes, 0),
    lastAddedAt: all.reduce<string | null>(
      (at, b) => (at === null || b.lastAddedAt > at ? b.lastAddedAt : at),
      null,
    ),
  };
}

/**
 * What a file added at a place is for: in Other documents it is kept (no invoice, asking nothing); anywhere else Finance
 * reads it as an invoice or receipt and files it where it belongs. Imported files come only through Finance's Import
 * (null: no adding there).
 */
export function shelfUploadPurpose(place: FinanceShelfPlace): FinanceUploadPurpose | null {
  if (place.folder === 'imports') return null;
  return place.folder === 'other' ? 'keep' : 'dossier';
}

/** The business an upload at a place names: its own, none for staging or the top (Finance works it out). */
export function shelfUploadBusiness(place: FinanceShelfPlace): string | undefined {
  return place.business && place.business !== 'staging' ? place.business : undefined;
}

/** An entry's line under its name: who it is from or to, its number and its day (“Acme B.V. · 2026-104 · 1 Dec 2026”). */
export function shelfEntryLine(
  entry: Pick<FinanceArchiveEntry, 'counterpartyName' | 'invoiceNumber'>,
  day: string,
): string {
  return [entry.counterpartyName, entry.invoiceNumber, day].filter(Boolean).join(' · ');
}
