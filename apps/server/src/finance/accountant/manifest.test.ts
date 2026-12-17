/**
 * A ZIP's review splits its files into folders by the files alone: a wrapping export folder's directory record or a
 * Mac's `__MACOSX/` copy must not make every business's files one folder.
 */
import { describe, expect, it } from 'vitest';
import { manifestOf } from './batches';
import { buildMinimalMsg } from './fixtures';
import { emptyRead } from './formats/common';
import { readAccountantMsg } from './formats/msg';

const file = (path: string, n: number) => ({
  path,
  size: 10,
  sha256: String(n).padStart(64, '0'),
  read: emptyRead(),
});

const review = (skipped: { path: string; at: string }[]) => ({
  ok: true as const,
  entries: [file('Export/Alpha BV/a.pdf', 1), file('Export/Beta BV/b.pdf', 2)],
  skipped: skipped.map((s) => ({ path: s.path, problem: { code: 'unreadable' as const, at: s.at } })),
});

const folders = (skipped: { path: string; at: string }[]) =>
  manifestOf(review(skipped), [], new Set(), { adminHint: null, zipName: 'export.zip' });

describe('a ZIP review’s folders', () => {
  it.each([
    [[]],
    [[{ path: 'Export/', at: 'directory' }]],
    [[{ path: '__MACOSX/Export/._a.pdf', at: 'junk' }]],
  ])('are the businesses’ folders below a wrapping one, whatever records the ZIP has: %#', (skipped) => {
    const m = folders(skipped);
    expect(m.folders.map((f) => f.key)).toEqual(['Export/Alpha BV/', 'Export/Beta BV/']);
    expect(m.entries.map((e) => e.path)).toEqual(['Export/Alpha BV/a.pdf', 'Export/Beta BV/b.pdf']);
  });

  it('keeps the portal’s index in the wrapper, beside the businesses’ folders', () => {
    const m = manifestOf(
      {
        ok: true,
        entries: [
          file('export/index.json', 1),
          file('export/Alpha BV/2026/a.xbrl', 2),
          file('export/Beta BV/2026/b.xbrl', 3),
          file('export/Prive/2025/c.pdf', 4),
        ],
        skipped: [],
      },
      [],
      new Set(),
      { adminHint: null, zipName: 'export.zip' },
    );
    expect(m.folders.map((f) => f.key).sort()).toEqual([
      'export/',
      'export/Alpha BV/',
      'export/Beta BV/',
      'export/Prive/',
    ]);
  });

  it.each([
    ['2024-2025', '2025-2026'],
    ['Boekjaar 2024', 'Boekjaar 2025'],
    ['FY2024', 'FY2025'],
  ])('keeps one business’s %s and %s folders together', (one, two) => {
    const m = manifestOf(
      {
        ok: true,
        entries: [file(`Alpha BV/${one}/a.pdf`, 1), file(`Alpha BV/${two}/b.pdf`, 2)],
        skipped: [],
      },
      [],
      new Set(),
      { adminHint: null, zipName: 'alpha.zip' },
    );
    expect(m.folders.map((f) => f.key)).toEqual(['Alpha BV/']);
  });

  it('keeps one business’s year folders together', () => {
    const m = manifestOf(
      {
        ok: true,
        entries: [file('Alpha BV/2025/a.xbrl', 1), file('Alpha BV/2026/Q1/b.xbrl', 2)],
        skipped: [],
      },
      [],
      new Set(),
      { adminHint: null, zipName: 'alpha.zip' },
    );
    expect(m.folders.map((f) => f.key)).toEqual(['Alpha BV/']);
  });
});

describe('a ZIP review’s own papers', () => {
  it('leaves out a mail about a person’s income tax, though it is read as a mail', () => {
    const mail = buildMinimalMsg({
      subject: 'Aangifte inkomstenbelasting 2025',
      body: 'Hoi Mara,\n\nHierbij je aangifte inkomstenbelasting 2025 om te bekijken.\n\naccountant@example.com',
    });
    const read = readAccountantMsg(mail, 'aangifte.msg');
    expect(read).toMatchObject({ kind: 'correspondence', identifiers: { privatePerson: false } });
    const m = manifestOf(
      {
        ok: true,
        entries: [{ path: 'Export/Prive/aangifte.msg', size: mail.length, sha256: '1'.repeat(64), read }],
        skipped: [],
      },
      [],
      new Set(),
      { adminHint: 'fad_holding', zipName: 'export.zip' },
    );
    expect(m.entries[0]?.include).toBe(false);
    expect(m.folders[0]).toMatchObject({ privatePerson: true, include: false, administrationId: null });
  });
});
