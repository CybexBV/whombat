/**
 * Files → Finance on the phone (Whombat docs/decisions/finance.md, “Documents in Files”): the Finance row at the top of
 * Files, what each level of the Finance folder shows (businesses, years, folders, then one folder's documents), a
 * document's row and what adding a file at a place does. The archive stays Finance's: Files only shows it, and adds to
 * it. Pure: no React Native imports, unit-tested.
 */
import {
  type FinanceShelfPlace,
  financeDocumentsCount,
  financeFilesCopy,
  financeFolderName,
  type ShelfUploadKind,
  shelfBusiness,
  shelfBusinessKey,
  shelfBusinessName,
  shelfEntryLine,
  shelfFolders,
  shelfHasRow,
  shelfTotals,
  shelfUploadBusiness,
  shelfUploadPurpose,
  shelfYears,
} from '@whombat/client/finance/files';
import { sniffPhoto } from '@whombat/client/finance/photo';
import type { FinanceUploaded, FinanceUploadOptions } from '@whombat/client/finance/react';
import type { ChunkSource, UploadProgress } from '@whombat/client/session';
import type {
  FinanceArchiveEntry,
  FinanceArchiveFolder,
  FinanceArchiveTree,
  FinanceUploadPurpose,
} from '@whombat/core/contracts';
import { formatLocaleBytes } from '@whombat/core/i18n';
import { formatDate } from '@whombat/core/text';
import type { FileApi } from '../managed/files';

/** “12 documents · 3.4 MB”; “0 documents” for an empty place (no size to speak of). */
function countLine(count: number, bytes: number, locale?: string | null): string {
  const documents = financeDocumentsCount(count, locale);
  return count > 0 ? `${documents} · ${formatLocaleBytes(bytes, locale)}` : documents;
}

/**
 * The Finance row at the top of Files: only where Files may show the Finance folder (`useFinanceStatus().files`) and
 * Finance has a business (`shelfHasRow`), so a first document can be added from Files too.
 */
export function financeFilesRow(
  shown: boolean,
  tree: FinanceArchiveTree | undefined,
  locale?: string | null,
): { title: string; line: string; label: string } | null {
  if (!shown || !shelfHasRow(tree)) return null;
  const totals = shelfTotals(tree);
  const title = financeFilesCopy(locale).title;
  const line = countLine(totals.count, totals.bytes, locale);
  return { title, line, label: `${title}, ${line}` };
}

/** A row that opens a place further down: a business, a year or a folder. */
export interface FinanceShelfRow {
  key: string;
  title: string;
  line: string;
  label: string;
  place: FinanceShelfPlace;
  /** A folder's row (the folder icon) rather than a business's or a year's. */
  folder: boolean;
}

/** What one place of the Finance folder shows. */
export type FinanceShelfView =
  | { kind: 'missing' }
  | { kind: 'rows'; title: string; kicker: string | null; back: string; rows: FinanceShelfRow[] }
  | {
      kind: 'documents';
      title: string;
      kicker: string;
      back: string;
      at: { administrationId: string | null; year: number; folder: FinanceArchiveFolder };
    };

/**
 * The place's level: the businesses (staging, “Waiting for a business”, last), a business's years (newest first, this
 * year always: `shelfYears`), a year's folders (the four a document can be added to always, Imported files when it
 * holds some: `shelfFolders`), or one folder (its documents are read a page at a time). `missing` when the tree doesn't
 * hold the place (any more). `thisYear`: the phone's year now.
 */
export function financeShelfView(
  tree: FinanceArchiveTree,
  place: FinanceShelfPlace,
  thisYear: number,
  locale?: string | null,
): FinanceShelfView {
  const top = financeFilesCopy(locale).title;
  if (!place.business) {
    const businesses = [...tree.businesses].sort(
      (a, b) => Number(a.administrationId === null) - Number(b.administrationId === null),
    );
    return {
      kind: 'rows',
      title: top,
      kicker: null,
      back: top,
      rows: businesses.map((b) => {
        const title = shelfBusinessName(b, locale);
        const line = countLine(b.count, b.bytes, locale);
        const business = shelfBusinessKey(b);
        return { key: business, title, line, label: `${title}, ${line}`, place: { business }, folder: false };
      }),
    };
  }
  const business = shelfBusiness(tree, place.business);
  if (!business) return { kind: 'missing' };
  const businessName = shelfBusinessName(business, locale);
  if (place.year === undefined) {
    const years = shelfYears(business, thisYear);
    return {
      kind: 'rows',
      title: businessName,
      kicker: top,
      back: top,
      rows: years.map((y) => {
        const title = String(y.year);
        const line = countLine(y.count, y.bytes, locale);
        return {
          key: title,
          title,
          line,
          label: `${title}, ${line}`,
          place: { business: place.business, year: y.year },
          folder: false,
        };
      }),
    };
  }
  const year = place.year;
  if (!shelfYears(business, thisYear).some((y) => y.year === year)) return { kind: 'missing' };
  const yearName = String(year);
  const kicker = `${top} › ${businessName}`;
  const folders = shelfFolders(business, year);
  if (place.folder === undefined) {
    return {
      kind: 'rows',
      title: yearName,
      kicker,
      back: businessName,
      rows: folders.map((f) => {
        const title = financeFolderName(f.folder, locale);
        const line = countLine(f.count, f.bytes, locale);
        return {
          key: f.folder,
          title,
          line,
          label: `${title}, ${line}`,
          place: { business: place.business, year, folder: f.folder },
          folder: true,
        };
      }),
    };
  }
  if (!folders.some((f) => f.folder === place.folder)) return { kind: 'missing' };
  return {
    kind: 'documents',
    title: financeFolderName(place.folder, locale),
    kicker: `${kicker} › ${yearName}`,
    back: yearName,
    at: { administrationId: business.administrationId, year, folder: place.folder },
  };
}

/** A document's row: its name, who it is from or to, its number and day, and its size. */
export function financeEntryRow(
  entry: FinanceArchiveEntry,
  locale?: string | null,
): { key: string; name: string; line: string; size: string; label: string; picture: boolean } {
  // The day is a calendar day (`YYYY-MM-DD`): read at noon UTC, it is that day everywhere.
  const day = formatDate(`${entry.day}T12:00:00Z`, 'UTC', { year: 'always' }, locale);
  const line = shelfEntryLine(entry, day, locale);
  const size = formatLocaleBytes(entry.document.size, locale);
  return {
    key: entry.document.id,
    name: entry.document.name,
    line,
    size,
    label: [entry.document.name, line, size].filter(Boolean).join(', '),
    picture: entry.document.mediaType.startsWith('image/'),
  };
}

/** Where “Open in Finance” goes for a document: its dossier's page, Import for an import's file, else Finance. */
export function financeEntryPath(entry: Pick<FinanceArchiveEntry, 'dossierId' | 'importId'>): string {
  if (entry.dossierId) return `/finance/documents/${encodeURIComponent(entry.dossierId)}`;
  if (entry.importId) return '/finance/import';
  return '/finance';
}

/** What adding at a place does: null in Imported files (files for an import come through Finance's Import). */
export interface FinanceAdd {
  purpose: FinanceUploadPurpose;
  administrationId: string | undefined;
  /** The button's words: “Add a document” in Other documents, else “Add documents”. */
  label: string;
  /** Under the button in Other documents: what belongs there. */
  hint: string | null;
  /** The short note once a file is in. */
  done: string;
}

/**
 * What adding at a place does for one file. `kind` says whether it is a photo and whether the box knows receipts
 * (session minor 62): a photo added outside a folder, and anything added in Receipts, then goes up as a receipt.
 */
export function financeAddFor(
  place: FinanceShelfPlace,
  locale?: string | null,
  kind: ShelfUploadKind = {},
): FinanceAdd | null {
  const purpose = shelfUploadPurpose(place, kind);
  if (!purpose) return null;
  const copy = financeFilesCopy(locale);
  const kept = purpose === 'keep';
  return {
    purpose,
    administrationId: shelfUploadBusiness(place),
    label: kept ? copy.addOther : copy.add,
    hint: kept ? copy.otherHint : null,
    done: kept ? copy.addedKept : copy.addedRead,
  };
}

/** Adds one picked file at a place, as `financeAddFor` says; refused where nothing can be added. */
export function addToFinance(
  upload: (source: ChunkSource, options: FinanceUploadOptions) => Promise<FinanceUploaded>,
  source: ChunkSource,
  place: FinanceShelfPlace,
  onProgress?: (p: UploadProgress) => void,
  kind: ShelfUploadKind = {},
): Promise<FinanceUploaded> {
  const add = financeAddFor(place, undefined, kind);
  if (!add) return Promise.reject(new Error('Nothing can be added here.'));
  return upload(source, {
    purpose: add.purpose,
    administrationId: add.administrationId,
    ...(onProgress ? { onProgress } : {}),
  });
}

/** A photo for Finance after converting: always a JPEG (`….jpg`, `image/jpeg`), whatever it was picked as. */
export function financeJpeg(
  file: { name: string },
  saved: { uri: string; size: number },
): { uri: string; name: string; type: string; size: number } | null {
  if (!(saved.size > 0)) return null;
  return {
    uri: saved.uri,
    name: `${file.name.replace(/\.[A-Za-z0-9]+$/, '')}.jpg`,
    type: 'image/jpeg',
    size: saved.size,
  };
}

const IMAGE_ENDING = /\.(jpe?g|png|webp|hei[cf]|avif|gif|bmp|tiff?|dng)$/i;

/**
 * What a file chosen with *Choose file* says it is by its type or name: a photo, a document, or neither. Its first
 * bytes decide in the end (`prepareChosenFiles`).
 */
export function pickedFileKind(asset: {
  name: string;
  mimeType?: string | null;
}): 'photo' | 'file' | 'unknown' {
  const type = (asset.mimeType ?? '').toLowerCase();
  if (type.startsWith('image/') || IMAGE_ENDING.test(asset.name)) return 'photo';
  if ((type && type !== 'application/octet-stream') || /\.[A-Za-z0-9]{1,5}$/.test(asset.name)) return 'file';
  return 'unknown';
}

/** A document picker's file, as it is picked. */
export interface ChosenFile {
  uri: string;
  name: string;
  mimeType?: string | null;
  size?: number | null;
}

/** The first bytes of a chosen file (enough to tell a picture), or null when they can't be read. */
export function chosenFileHead(api: Pick<FileApi, 'open'>, file: ChosenFile, length = 64): Uint8Array | null {
  let handle: ReturnType<FileApi['open']> | null = null;
  try {
    handle = api.open(file.uri, 'r');
    handle.offset = 0;
    return handle.readBytes(file.size && file.size > 0 ? Math.min(length, file.size) : length);
  } catch {
    return null;
  } finally {
    handle?.close();
  }
}

/**
 * The files of one *Choose file* for Finance, in the pick's order, told by their first bytes (`head`) whatever their
 * name or type says: a picture is converted by `convert` (one it can't convert isn't sent: its name is in `failed`), and
 * so is a file named or typed as one, or one whose bytes can't be read; only what the bytes show isn't a picture goes as
 * it is.
 */
export async function prepareChosenFiles<F extends { name: string }>(
  chosen: readonly ChosenFile[],
  convert: (file: ChosenFile, index: number) => Promise<F | null>,
  asIs: (file: ChosenFile) => F | null,
  head: (file: ChosenFile) => Uint8Array | null | Promise<Uint8Array | null>,
): Promise<{ photos: F[]; files: F[]; failed: string[] }> {
  const out: { photos: F[]; files: F[]; failed: string[] } = { photos: [], files: [], failed: [] };
  for (const [index, file] of chosen.entries()) {
    const bytes = await head(file);
    const photo = bytes === null || sniffPhoto(bytes) !== null || pickedFileKind(file) === 'photo';
    const converted = photo ? await convert(file, index) : null;
    if (converted) out.photos.push(converted);
    else if (photo) out.failed.push(file.name || 'photo');
    else {
      const sent = asIs(file);
      if (sent) out.files.push(sent);
    }
  }
  return out;
}
