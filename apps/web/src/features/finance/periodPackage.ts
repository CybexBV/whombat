/**
 * Period package helpers for Finance → Reports: resolving the Reports period picker into a quarter or year
 * (`PackagePeriodKey`), naming the ZIP file, and streaming incoming ZIP chunks to disk without buffering the
 * whole archive in browser memory (using File System Access API when available, OPFS otherwise, and in memory up to
 * `MEMORY_PACKAGE_MAX_BYTES` where neither is there).
 *
 * The OPFS copy is the whole package unencrypted, so it doesn't stay: it is removed a minute after the browser was
 * handed it to save (as `saveBlob` keeps its link), when the download fails, and, for a copy a closed tab left, when
 * Reports next opens after an hour.
 */
import type { FinancePackageSink } from '@whombat/client/finance/react';
import type { FinanceAdministration, PackagePeriodKey } from '@whombat/core';
import { fiscalYearOf, fiscalYearRange, periodKind, periodRange, vatPeriodOf } from '@whombat/core/finance';
import { saveBlob } from '../../lib/saveBlob';
import { periodsSince } from './model';
import type { FinanceReport } from './search';

const ZIP_CONTENT_TYPE = 'application/zip';
const PRIVATE_PREFIX = 'whombat-finance-package-';
/** How long the browser has to read a saved OPFS copy before it is removed (as `saveBlob` keeps its link). */
const PRIVATE_KEEP_MS = 60_000;
/** A copy older than this is one no download in another tab still writes. */
const PRIVATE_STALE_MS = 60 * 60_000;
/** The most a browser without a disk to write to keeps in memory for one package. */
export const MEMORY_PACKAGE_MAX_BYTES = 256 * 1024 * 1024;

/** A package larger than this browser can hold in memory (`MEMORY_PACKAGE_MAX_BYTES`). */
export class PackageTooLargeForBrowser extends Error {
  constructor() {
    super('The period package is too large to save in this browser.');
    this.name = 'PackageTooLargeForBrowser';
  }
}

export type PackageSaveMethod = 'picker' | 'private' | 'memory';

interface Writable {
  write(data: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort(reason?: unknown): Promise<void>;
}

interface FileHandle {
  createWritable(): Promise<Writable>;
  getFile(): Promise<File>;
}

interface Directory {
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FileHandle>;
  removeEntry(name: string): Promise<void>;
  keys?(): AsyncIterable<string>;
}

type PickerWindow = Window & {
  showSaveFilePicker?: (options: {
    suggestedName?: string;
    types?: { description: string; accept: Record<string, string[]> }[];
  }) => Promise<FileHandle>;
};

/**
 * Resolves the Reports screen's current period picker selection into a valid quarter (`2027-Q1`) or year (`2027`)
 * package key: quarters and years pass through unchanged, a month maps to its containing quarter, and tabs without
 * a period picker (`open`, `bookings`) default to the latest completed quarter.
 */
export function packagePeriodFor(
  period: string,
  report: FinanceReport,
  day: string,
  admin: Pick<FinanceAdministration, 'startDate' | 'fiscalYearStartMonth'>,
): PackagePeriodKey {
  if (report !== 'open' && report !== 'bookings') {
    const kind = periodKind(period);
    if (kind === 'quarter' || kind === 'year') return period;
    if (kind === 'month') return vatPeriodOf(periodRange(period).from, 'quarter');
  }
  const quarters = periodsSince('quarter', day, admin.startDate);
  return quarters[1] ?? quarters[0] ?? String(fiscalYearOf(day, admin.fiscalYearStartMonth));
}

/**
 * The first and last day a package covers, as the box makes it: a quarter by the calendar, a year as the business's
 * fiscal year, which for a year starting in July isn't the calendar year of the same number, unless it is a yearly VAT
 * return's (`vatYear`), January to December.
 */
export function packageRange(
  period: PackagePeriodKey,
  fiscalYearStartMonth: number,
  vatYear = false,
): { from: string; to: string } {
  return periodKind(period) === 'year' && !vatYear
    ? fiscalYearRange(Number(period), fiscalYearStartMonth)
    : periodRange(period);
}

/** Suggested download filename matching the server's `packageFileName`. */
export function packageDownloadFileName(adminName: string, period: PackagePeriodKey): string {
  const slug =
    adminName
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'business';
  return `finance-package-${slug}-${period}.zip`;
}

/** How this browser saves a streamed period package ZIP. */
export function packageSaveMethod(win: Window = window): PackageSaveMethod {
  const pickerWin = win as PickerWindow;
  if (typeof pickerWin.showSaveFilePicker === 'function') return 'picker';
  const storage = win.navigator?.storage as (StorageManager & { getDirectory?: unknown }) | undefined;
  const handle = (win as unknown as { FileSystemFileHandle?: { prototype: object } }).FileSystemFileHandle;
  if (typeof storage?.getDirectory === 'function' && handle && 'createWritable' in handle.prototype)
    return 'private';
  return 'memory';
}

async function privateDirectory(win: Window): Promise<Directory | null> {
  const storage = win.navigator?.storage as unknown as
    | { getDirectory?: () => Promise<Directory> }
    | undefined;
  if (typeof storage?.getDirectory !== 'function') return null;
  return storage.getDirectory();
}

/** When a private copy was made, from its name; null for a name this file didn't make. */
function madeAt(key: string): number | null {
  const m = new RegExp(`^${PRIVATE_PREFIX}(\\d+)(?:-[a-z0-9]+)?\\.zip$`).exec(key);
  return m ? Number(m[1]) : null;
}

/** Removes private copies an earlier download left (older than an hour, so another tab's download stays). */
export async function sweepPackageCopies(win: Window = window, now = Date.now()): Promise<void> {
  try {
    const dir = await privateDirectory(win);
    if (!dir?.keys) return;
    const stale: string[] = [];
    for await (const key of dir.keys()) {
      const at = madeAt(key);
      if (at !== null && now - at > PRIVATE_STALE_MS) stale.push(key);
    }
    for (const key of stale) await dir.removeEntry(key).catch(() => {});
  } catch {
    // The browser's own storage isn't there (a private window): nothing was left in it.
  }
}

/**
 * Opens a streaming sink for one period package download. For `'picker'`, call straight from the click handler
 * before awaiting anything else so the browser accepts the user gesture; cancelling the picker throws `AbortError`.
 */
export async function openPackageSink(
  method: PackageSaveMethod,
  name: string,
  description: string,
  win: Window = window,
): Promise<FinancePackageSink> {
  if (method === 'picker') {
    const picker = (win as PickerWindow).showSaveFilePicker as NonNullable<
      PickerWindow['showSaveFilePicker']
    >;
    const handle = await picker({
      suggestedName: name,
      types: [{ description, accept: { [ZIP_CONTENT_TYPE]: ['.zip'] } }],
    });
    const out = await handle.createWritable();
    return {
      write: (chunk) => out.write(chunk),
      close: () => out.close(),
      abort: () => out.abort(),
    };
  }
  if (method === 'private') {
    const dir = await privateDirectory(win);
    if (!dir) throw new Error('This browser has no storage of its own.');
    await sweepPackageCopies(win);
    const entry = `${PRIVATE_PREFIX}${Date.now()}-${Math.random().toString(36).slice(2, 8)}.zip`;
    const handle = await dir.getFileHandle(entry, { create: true });
    const out = await handle.createWritable();
    const remove = () => dir.removeEntry(entry).catch(() => {});
    return {
      write: (chunk) => out.write(chunk),
      close: async () => {
        await out.close();
        saveBlob(await handle.getFile(), name, win.document);
        win.setTimeout(() => void remove(), PRIVATE_KEEP_MS);
      },
      abort: async () => {
        await out.abort().catch(() => {});
        await remove();
      },
    };
  }
  const parts: Uint8Array[] = [];
  let held = 0;
  return {
    write: (chunk) => {
      held += chunk.byteLength;
      if (held > MEMORY_PACKAGE_MAX_BYTES) {
        parts.length = 0;
        throw new PackageTooLargeForBrowser();
      }
      parts.push(chunk.slice());
    },
    close: () => saveBlob(new Blob(parts as BlobPart[], { type: ZIP_CONTENT_TYPE }), name, win.document),
    abort: () => {
      parts.length = 0;
    },
  };
}
