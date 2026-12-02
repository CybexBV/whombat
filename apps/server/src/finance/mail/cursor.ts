/**
 * Where Finance's mail intake stands in one folder (`finance_mail_sources.cursor`), and the small rules it reads mail
 * by. Pure: no I/O.
 *
 * - `feed` is the folder's change feed (new mail, and mail given the label later). It starts before the first look
 *   through the folder, so nothing that arrives during that look is missed.
 * - `scan` is a look through the folder's mail since a day, a page at a time, newest first: the first read from the
 *   source's start day, a backfill the owner asked for, or a new look after the provider forgot the feed. It stops
 *   after `SCAN_MAX_TAKEN` new messages or `SCAN_MAX_PAGES` pages, so one folder can't keep the box busy.
 */
import type { JsonObject } from '@whombat/core';
import { z } from 'zod';
import type { FolderFeedCursor, MailHeaderAttachment } from '../../connectors/types';

/** Messages per page of a look through a folder. */
export const SCAN_PAGE = 50;
/** New messages one look through a folder takes at most (a backfill, a first read, a new look after a reset). */
export const SCAN_MAX_TAKEN = 500;
/** Pages one look reads at most, counting pages of messages it had already. */
export const SCAN_MAX_PAGES = 40;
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

/** The look after a page: on to the next page, or done (null) at the last page or a limit. */
export function nextScan(scan: IntakeScan, nextPageToken: string | null, taken: number): IntakeScan | null {
  const next = { ...scan, pageToken: nextPageToken, taken: scan.taken + taken, pages: scan.pages + 1 };
  if (!nextPageToken || next.taken >= SCAN_MAX_TAKEN || next.pages >= SCAN_MAX_PAGES) return null;
  return next;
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
