/**
 * The rules Finance's mail intake reads a folder by: a look through the folder goes back as far as asked, however
 * much mail that is, and remembers how far it got; failed messages wait longer each time (at most a day), and only PDF and XML attachments count.
 */
import { describe, expect, it } from 'vitest';
import { isDocumentAttachment, nextScan, RETRY_MAX_MS, readCursor, retryDelayMs, startScan } from './cursor';
import { takenByFinance } from './exclusion';

describe('a look through a folder', () => {
  it('keeps the look going when it reaches back far enough, else starts one further back', () => {
    const going = { sinceMs: 1000, pageToken: 'p3', taken: 20, pages: 3 };
    expect(startScan(going, 5000)).toBe(going);
    expect(startScan(going, 100)).toEqual({ sinceMs: 100, pageToken: null, taken: 0, pages: 0 });
    expect(startScan(null, 100)).toEqual({ sinceMs: 100, pageToken: null, taken: 0, pages: 0 });
  });

  it('goes on until the last page, however many messages it took, and keeps the oldest it reached', () => {
    const scan = { sinceMs: 0, pageToken: null, taken: 0, pages: 0 };
    expect(nextScan(scan, null, 5, 7000)).toBeNull();
    expect(nextScan(scan, 'p2', 5, 9000)).toEqual({
      sinceMs: 0,
      pageToken: 'p2',
      taken: 5,
      pages: 1,
      reachedMs: 9000,
    });
    // Far past a year of invoices, it still goes on.
    const deep = nextScan({ ...scan, taken: 5000, pages: 400, reachedMs: 3000 }, 'p402', 50, 4000);
    expect(deep).toMatchObject({ pageToken: 'p402', taken: 5050, pages: 401, reachedMs: 3000 });
    // A page with no dates keeps what it had.
    expect(nextScan({ ...scan, reachedMs: 3000 }, 'p2', 0, null)).toMatchObject({ reachedMs: 3000 });
    expect(nextScan(scan, 'p2', 0, null)).not.toHaveProperty('reachedMs');
  });

  it('reads a look saved before it kept how far it got', () => {
    const saved = {
      feed: { kind: 'gmail', historyId: '12' },
      scan: { sinceMs: 1, pageToken: 'p', taken: 500, pages: 10 },
    };
    expect(readCursor(saved)).toEqual(saved);
  });

  it('reads a cursor it doesn’t know as a fresh start', () => {
    expect(readCursor(null)).toEqual({ feed: null, scan: null });
    expect(readCursor({ feed: { kind: 'other' } })).toEqual({ feed: null, scan: null });
    const known = { feed: { kind: 'gmail', historyId: '12' }, scan: null };
    expect(readCursor(known)).toEqual(known);
  });
});

describe('retries', () => {
  it('wait longer each time, at most a day', () => {
    expect(retryDelayMs(1)).toBe(5 * 60_000);
    expect(retryDelayMs(2)).toBe(10 * 60_000);
    expect(retryDelayMs(3)).toBeGreaterThan(retryDelayMs(2));
    expect(retryDelayMs(40)).toBe(RETRY_MAX_MS);
  });
});

describe('what Finance takes from mail', () => {
  it('takes PDF and XML attachments by type or name', () => {
    expect(isDocumentAttachment({ name: 'factuur.pdf', mimeType: 'application/octet-stream' })).toBe(true);
    expect(isDocumentAttachment({ name: 'invoice', mimeType: 'application/pdf' })).toBe(true);
    expect(isDocumentAttachment({ name: 'ubl.XML', mimeType: 'text/plain' })).toBe(true);
    expect(isDocumentAttachment({ name: 'e-invoice', mimeType: 'text/xml; charset=utf-8' })).toBe(true);
    expect(isDocumentAttachment({ name: 'logo.png', mimeType: 'image/png' })).toBe(false);
  });

  it('knows a message in a Finance label or folder', () => {
    const folders = new Map([['con_1', new Set(['label_2', 'invoices'])]]);
    expect(takenByFinance(folders, 'con_1', { labels: ['INBOX', 'Invoices'] })).toBe(true);
    expect(takenByFinance(folders, 'con_1', { labels: ['INBOX'] })).toBe(false);
    expect(takenByFinance(folders, 'con_2', { labels: ['Invoices'] })).toBe(false);
  });
});
