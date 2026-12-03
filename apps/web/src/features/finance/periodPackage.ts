/**
 * Period package helpers for Finance → Reports: resolving the Reports period picker into a quarter or year
 * (`PackagePeriodKey`), naming the ZIP file, and streaming incoming ZIP chunks to disk without buffering the
 * whole archive in browser memory (using File System Access API when available, OPFS otherwise, Blob fallback).
 */
import type { FinancePackageSink } from '@whombat/client/finance/react';
import type { FinanceAdministration, PackagePeriodKey } from '@whombat/core';
import { fiscalYearOf, periodKind, periodRange, vatPeriodOf } from '@whombat/core/finance';
import { saveBlob } from '../../lib/saveBlob';
import { periodsSince } from './model';
import type { FinanceReport } from './search';

const ZIP_CONTENT_TYPE = 'application/zip';
const PRIVATE_PREFIX = 'whombat-finance-package-';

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
    const dir = await (
      win.navigator.storage as unknown as { getDirectory(): Promise<Directory> }
    ).getDirectory();
    if (dir.keys)
      for await (const key of dir.keys())
        if (key.startsWith(PRIVATE_PREFIX)) await dir.removeEntry(key).catch(() => {});
    const entry = `${PRIVATE_PREFIX}${Date.now()}.zip`;
    const handle = await dir.getFileHandle(entry, { create: true });
    const out = await handle.createWritable();
    return {
      write: (chunk) => out.write(chunk),
      close: async () => {
        await out.close();
        saveBlob(await handle.getFile(), name, win.document);
      },
      abort: async () => {
        await out.abort().catch(() => {});
        await dir.removeEntry(entry).catch(() => {});
      },
    };
  }
  const parts: Uint8Array[] = [];
  return {
    write: (chunk) => {
      parts.push(chunk.slice());
    },
    close: () => saveBlob(new Blob(parts as BlobPart[], { type: ZIP_CONTENT_TYPE }), name, win.document),
    abort: () => {
      parts.length = 0;
    },
  };
}
