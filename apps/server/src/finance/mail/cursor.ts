/**
 * Where Finance's mail intake stands in one folder (`finance_mail_sources.cursor`), and the small rules it reads mail
 * by. Pure: no I/O.
 *
 * - `feed` is the folder's change feed (new mail, and mail given the label later). It starts before the first look
 *   through the folder, so nothing that arrives during that look is missed.
 * - `scan` is a look through the folder's mail since a day, a page at a time, newest first: the first read from the
 *   source's start day, a backfill the owner asked for, or a new look after the provider forgot the feed. It goes on
 *   until it reaches that day, a few pages per run, so a year of invoices is read whole and the oldest aren't left out.
 */
import type { JsonObject } from '@whombat/core';
import { z } from 'zod';
import type { FolderFeedCursor, MailHeaderAttachment } from '../../connectors/types';

/** Messages per page of a look through a folder. */
export const SCAN_PAGE = 50;
/** The longest a failed message waits before it is tried again. */
export const RETRY_MAX_MS = 24 * 3_600_000;
const RETRY_FIRST_MS = 5 * 60_000;

export interface IntakeScan {
  /** Mail received at or after this time (ms). */
  sinceMs: number;
  /** The page to read next; null for the first. */
  pageToken: string | null;
  /** New messages taken so far. */
  taken: number;
  /** Pages read so far. */
  pages: number;
  /** The oldest message the look reached so far (ms), shown to the owner as how far it got. */
  reachedMs?: number;
}

export interface IntakeCursor {
  feed: FolderFeedCursor | null;
  scan: IntakeScan | null;
}

const FeedSchema: z.ZodType<FolderFeedCursor> = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('gmail'),
    historyId: z.string().min(1).max(128),
    pageToken: z.string().min(1).max(2048).optional(),
  }),
  z.object({
    kind: z.literal('imap'),
    mailbox: z.string().min(1).max(1000),
    uidValidity: z.string().min(1).max(64),
    lastUid: z.number().int().nonnegative(),
  }),
  z.object({ kind: z.literal('fake'), seq: z.number().int().nonnegative() }),
]);

const ScanSchema = z.object({
  sinceMs: z.number().int().nonnegative(),
  pageToken: z.string().min(1).max(2048).nullable(),
  taken: z.number().int().nonnegative(),
  pages: z.number().int().nonnegative(),
  reachedMs: z.number().int().nonnegative().optional(),
});

export const IntakeCursorSchema = z.object({ feed: FeedSchema.nullable(), scan: ScanSchema.nullable() });

/** A stored cursor, or a fresh start when it is missing or not one this release knows. */
export function readCursor(value: unknown): IntakeCursor {
  const parsed = IntakeCursorSchema.safeParse(value);
  return parsed.success ? parsed.data : { feed: null, scan: null };
}

export function cursorJson(cursor: IntakeCursor): JsonObject {
  return JSON.parse(JSON.stringify(cursor)) as JsonObject;
}

/** A new look through the folder from `sinceMs`, or the look already going when it reaches back as far. */
export function startScan(current: IntakeScan | null, sinceMs: number): IntakeScan {
  if (current && current.sinceMs <= sinceMs) return current;
  return { sinceMs: Math.max(0, sinceMs), pageToken: null, taken: 0, pages: 0 };
}

/**
 * The look after a page: on to the next page, or done (null) after the last one. `reachedMs` is the oldest message on
 * the page, when it had one.
 */
export function nextScan(
  scan: IntakeScan,
  nextPageToken: string | null,
  taken: number,
  reachedMs?: number | null,
): IntakeScan | null {
  if (!nextPageToken) return null;
  const reached =
    reachedMs == null ? scan.reachedMs : Math.min(scan.reachedMs ?? Number.POSITIVE_INFINITY, reachedMs);
  return {
    ...scan,
    pageToken: nextPageToken,
    taken: scan.taken + taken,
    pages: scan.pages + 1,
    ...(reached === undefined ? {} : { reachedMs: Math.max(0, Math.trunc(reached)) }),
  };
}

export function sameFeed(a: FolderFeedCursor | null, b: FolderFeedCursor | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** When a message that failed `attempts` times is tried again: 5 minutes, doubling, at most a day. */
export function retryDelayMs(attempts: number): number {
  const n = Math.max(1, Math.trunc(attempts));
  return Math.min(RETRY_MAX_MS, RETRY_FIRST_MS * 2 ** Math.min(n - 1, 20));
}

const DOCUMENT_TYPES = new Set(['application/pdf', 'application/xml', 'text/xml', 'application/x-pdf']);

/** An attachment Finance takes: a PDF or an XML file (an e-invoice), by its type or its name. */
export function isDocumentAttachment(a: Pick<MailHeaderAttachment, 'name' | 'mimeType'>): boolean {
  const type = a.mimeType.toLowerCase().split(';')[0]?.trim() ?? '';
  const name = a.name.toLowerCase();
  return DOCUMENT_TYPES.has(type) || name.endsWith('.pdf') || name.endsWith('.xml');
}
